// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The original set's ship (Plan 36): each station's 640x480 picture as the game draws it, the viewscreen's window cut from it at 1x, the
 * callers' hail frames at their own pixels, and the bridge crew's animations at the sprite's own pixels.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { bridgeStrips, readScript, type BridgeStrip } from '../bridgeanim';
import type { ArtCache } from '../cache';
import { hailOriginal } from '../hail';
import { decodePng, type Rgba } from '../image';
import { crewStripEntry, windowCut } from '../publish';
import { parseRecipe, PLATE_STEMS, type PlateStation } from '../recipe';
import type { ShipYaml } from '../shiplayout';
import { shipOriginal } from '../shiporig';
import { bridgePalette } from '../shipsprite';
import { RECIPES } from './cards';
import { setOriginal, writeOriginal, type OriginalDeps } from './target';

/** A bridge crew member's strips, as `bridgeStrips` makes them. */
export interface CrewStrips {
  /** The bridge object (its card is `bridge.<object>`). */
  object: string;
  /** Its sprite file (brdgworf.spr). */
  file: string;
  strips: Map<number, BridgeStrip>;
}

export interface OriginalShipDeps extends OriginalDeps {
  /** The art cache: the decoded originals `art ship originals` wrote (originals/ship, originals/view). */
  cache: ArtCache;
  /** The bridge crew's strips at the sprite's own pixels (originalBridgeStrips); each one's card gets them. */
  crew: CrewStrips[];
  /** Default: the repo's art/recipes, where plate.viewscreen.yaml has the seed inside the window. */
  recipes?: string;
}

/** A station of presentation.yaml's `art.ship` (the keys this needs). */
interface StationEntry {
  plate?: string;
  window?: string;
  areas?: Record<string, number[]>;
  hails?: Record<string, { image: string; scale: number; at: [number, number] }>;
}
/** A card of presentation.yaml's `art.cards` (the keys this needs; the rest are copied as they are). */
interface CardEntry {
  anims?: Record<string, { image: string; frames: number; [key: string]: unknown }>;
  [key: string]: unknown;
}

const decode = async (path: string): Promise<Rgba> => decodePng(new Uint8Array(await readFile(path)));

/**
 * For each station of presentation.yaml's `art.ship` with a plate: the original (`shipOriginal`) at art/original/ship/<station>/plate.webp, and
 * for the viewscreen its window layer cut from it at 1x and not grown (`windowCut`, the window black on the plate, as the repainted one is) and each hail's
 * frame (`hailOriginal`) as `{ image, scale: 1, at }`, `at` the main entry's. presentation.original.yaml's `ship.<station>` gets only those
 * fields, which the engine sets over the main station's, so its areas and crew stay. Then each crew member's card, `cards.bridge.<object>`, is
 * the main card with `crew`'s strips as its animations (the still is already the sprite's own pixels). Returns what was written.
 */
export async function publishOriginalShip(gameDir: string, deps: OriginalShipDeps): Promise<{ stations: string[]; hails: string[]; crew: string[] }> {
  const main = parseYaml(await readFile(join(gameDir, 'presentation.yaml'), 'utf8')) as { art?: { ship?: Record<string, StationEntry>; cards?: Record<string, CardEntry> } } | null;
  const written = { stations: [] as string[], hails: [] as string[], crew: [] as string[] };
  for (const [station, entry] of Object.entries(main?.art?.ship ?? {})) {
    if (entry.plate === undefined) continue;
    if (!(station in PLATE_STEMS)) throw new Error(`ship.${station}: no original picture is known for that station`);
    const original = await decode(shipOriginal(deps.cache, PLATE_STEMS[station as PlateStation]));
    let plate = original;
    let window: string | undefined;
    if (entry.window !== undefined) {
      const file = join(deps.recipes ?? RECIPES, `plate.${station}.yaml`);
      const recipe = parseRecipe(await readFile(file, 'utf8'), file);
      if (recipe.kind !== 'repaint' || !recipe.window) throw new Error(`${file} has no window (window: { at: [x, y] })`);
      // (1x, not grown: the view covers the key colour exactly, and the frame around it stays the original's)
      const cut = windowCut(original, recipe.window.at, 1, 0);
      const box = entry.areas?.window;
      if (box?.join() !== cut.box.join()) throw new Error(`ship.${station}: the window is at ${cut.box.join(',')} in the original but ${box?.join(',') ?? 'nowhere'} in presentation.yaml (art ship publish ${station} again)`);
      plate = { width: original.width, height: original.height, data: new Uint8Array(original.data) };
      for (let i = 0; i < cut.mask.length; i++) if (cut.mask[i]) plate.data.set([0, 0, 0, 255], i * 4);
      window = await writeOriginal(gameDir, entry.window, cut.layer, deps);
    }
    const out: StationEntry = { plate: await writeOriginal(gameDir, entry.plate, plate, deps), ...(window !== undefined ? { window } : {}) };
    if (entry.hails) {
      out.hails = {};
      for (const [stem, hail] of Object.entries(entry.hails)) {
        out.hails[stem] = { image: await writeOriginal(gameDir, hail.image, await decode(hailOriginal(deps.cache, stem)), deps), scale: 1, at: [hail.at[0], hail.at[1]] };
        written.hails.push(stem);
      }
    }
    await setOriginal(gameDir, ['ship', station], out);
    written.stations.push(station);
  }
  for (const c of deps.crew) {
    const key = `bridge.${c.object}`;
    const card = main?.art?.cards?.[key];
    if (!card) throw new Error(`${key}: presentation.yaml has no such card (art ship publish bridge first)`);
    const want = Object.keys(card.anims ?? {}).sort().join();
    if ([...c.strips.keys()].map(String).sort().join() !== want) throw new Error(`${key}: ${c.file} plays animations ${[...c.strips.keys()].join(',')}, but presentation.yaml has ${want} (art ship publish bridge again)`);
    const anims: Record<string, unknown> = {};
    for (const [index, strip] of c.strips) {
      if (strip.scale !== 1) throw new Error(`${key}: animation ${index}'s strip is ${strip.scale}x, not the sprite's own pixels`);
      const a = card.anims![String(index)]!;
      if (strip.frames !== a.frames) throw new Error(`${key}: animation ${index} plays ${strip.frames} frames from ${c.file}, but ${a.frames} in presentation.yaml (art ship publish bridge again)`);
      anims[index] = crewStripEntry(await writeOriginal(gameDir, a.image, strip.strip, deps), strip);
    }
    await setOriginal(gameDir, ['cards', key], { ...card, anims });
    written.crew.push(key);
  }
  return written;
}

/**
 * The bridge crew's strips at the sprite's own pixels, as `art ship publish bridge` makes them but with no upscale: each sprite of `ship`'s
 * bridge.objects decoded again from the game's .spr (`readGame`) with the bridge's palette, played from where it stands (`spots`, else the
 * object's place), matted against `background` (the bridge's original).
 */
export async function originalBridgeStrips(ship: ShipYaml, readGame: (member: string) => Promise<Uint8Array>, spots: Record<string, [number, number]>, background: Rgba): Promise<CrewStrips[]> {
  const palette = bridgePalette(await readGame('bridge.rm'), await readGame('standard.pal'));
  const out: CrewStrips[] = [];
  for (const o of ship.bridge.objects) {
    const script = readScript(await readGame(o.file.toLowerCase()));
    out.push({ object: o.object, file: o.file, strips: await bridgeStrips(script, palette, [o.x, o.y], spots[o.file] ?? [o.x, o.y], background, undefined, undefined, o.file) });
  }
  return out;
}
