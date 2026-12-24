// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The original set's cards (Plan 36): the away team's animations and stills, and the props' layers, as the sprite's own pixels at 1x, packed as
 * the repainted ones are (the same cells, columns and frame order), so the engine plays them the same way. Built from the images export's
 * frames alone: nothing here goes near the upscaler.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { packAtlas } from '../atlas';
import { CARD_SCALE, MAX_STRIP_WIDTH } from '../card';
import { cells, loadSprite, spriteFrames, stripBody, stripOf } from '../cardrun';
import { areaResize, decodePng, type Rgba } from '../image';
import type { MaskRect } from '../masks';
import { nearestResize } from '../pixel';
import { parseRecipe, type CardRecipe } from '../recipe';
import { canonicalAnim, type FrameEntry, type SpriteJson } from '../sprites';
import { packAnim } from '../strips';
import { readWebp } from '../webp';
import { setOriginal, writeOriginal, type OriginalDeps } from './target';

/** The repo's art/recipes: the rooms' recipes (<screen>.yaml) and the cards' (card.<object>.yaml). */
export const RECIPES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'art', 'recipes');

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

/**
 * Animation `anim`'s frames (`spriteFrames`) packed at 1x as `makeStrips` packs `MadeAnim.original`: the cell and anchor are the repainted strip's
 * over 4, and the strip wraps at the same number of columns (MAX_STRIP_WIDTH / CARD_SCALE at 1x is MAX_STRIP_WIDTH at 4x).
 */
export function originalStrip(frames: Rgba[], sprite: SpriteJson, anim: number): ReturnType<typeof packAnim> {
  const body = stripBody(sprite, anim);
  if (frames.length !== body.frames.length) throw new Error(`animation ${anim} plays ${body.frames.length} frames, not ${frames.length}`);
  return packAnim(frames.map((png, i) => ({ png, dx: body.frames[i]!.dx, dy: body.frames[i]!.dy, wait: body.frames[i]!.wait })), 1, MAX_STRIP_WIDTH / CARD_SCALE);
}

/** Every card recipe in `dir` (card.*.yaml), in file order. */
export async function cardRecipes(dir = RECIPES): Promise<CardRecipe[]> {
  const out: CardRecipe[] = [];
  for (const file of (await readdir(dir)).filter(f => /^card\..*\.yaml$/.test(f)).sort()) {
    const recipe = parseRecipe(await readFile(join(dir, file), 'utf8'), join(dir, file));
    if (recipe.kind === 'card') out.push(recipe);
  }
  return out;
}

/** One animation of presentation.yaml's card (the keys this needs; the rest are copied as they are). */
interface AnimEntry {
  image: string;
  frames: number;
  columns?: number;
  cell: [number, number];
  [key: string]: unknown;
}
/** A card of presentation.yaml's `art.cards`. */
interface CardEntry {
  image: string;
  anims?: Record<string, AnimEntry>;
  [key: string]: unknown;
}

export interface OriginalCardDeps extends OriginalDeps {
  /** The images export (e.g. ~/pcode/unity-raw/runs/images/media): the sprites' frames. */
  imagesDir: string;
  /** One card (riker), not every one. */
  only?: string;
  /** Default: the repo's art/recipes. */
  recipes?: string;
}

/**
 * The sprite file of an away team card no card recipe makes, as `art strips <object> [--sprite <file>] --upscale-only` published it: the object's
 * id without its underscores (picard.spr), except where the export names it otherwise.
 */
export const CARD_SPRITES: Readonly<Record<string, string>> = {
  // (the transporter's effects: docs/unity-sprite-placement.md, the Mertens play)
  beam_effect: 'teffect.spr',
  beam_chodak: 'chodbeam.spr',
  // (the two Mertens officers wear the generic Starfleet sprites, which `art strips --sprite` named and nothing recorded. Found by matching every
  // sprite of the images export against their published strips: of the 667, only fedmale.spr and fedfmale.spr play each animation with the same
  // frames in cells a quarter of the 4x ones, and their frames differ from the 4x strips shrunk back by a mean of 5.8 and 5.6 (alpha-weighted, of
  // 255), as picard.spr and troi.spr do from theirs (5.9, 6.2))
  carlstrom: 'fedmale.spr',
  butler: 'fedfmale.spr',
};

/** The sprite file an away team card without a recipe was made from (CARD_SPRITES). */
export const cardSpriteFile = (object: string): string => CARD_SPRITES[object] ?? `${object.replace(/_/g, '')}.spr`;

/**
 * For each card in presentation.yaml's `art.cards` (or `only`) that a card recipe (not a prop's) makes, or that has animations (the away team's
 * upscaled-only cards, their sprite by `cardSpriteFile`): each animation's strip at 1x, written at art/original/cards/<object>/<anim>.webp (an
 * alias shares its target's), and its still from the sprite frame the repainted still was made from (or, a still that is one of its strips, that
 * strip's original); then sets presentation.original.yaml's `cards.<object>` to the main entry with those pictures, each animation at `scale: 1`
 * with the 1x cell and anchor. The bridge crew's cards (`bridge.<object>`) are left to `original publish ship`. Returns the cards written.
 */
export async function publishOriginalCards(gameDir: string, deps: OriginalCardDeps): Promise<string[]> {
  const main = parseYaml(await readFile(join(gameDir, 'presentation.yaml'), 'utf8')) as { art?: { cards?: Record<string, CardEntry> } } | null;
  const cards = main?.art?.cards ?? {};
  const recipes = new Map((await cardRecipes(deps.recipes)).filter(r => !r.prop).map(r => [r.object, r]));
  const objects = Object.keys(cards).filter(o => !o.startsWith('bridge.') && (recipes.has(o) || Object.keys(cards[o]!.anims ?? {}).length > 0) && (deps.only === undefined || o === deps.only));
  if (deps.only !== undefined && objects.length === 0) throw new Error(`${deps.only}: presentation.yaml has no away team card of that name (art batch or art strips it first)`);
  const written: string[] = [];
  for (const object of objects) {
    const card = cards[object]!;
    const recipe = recipes.get(object);
    const file = recipe?.sprite ?? cardSpriteFile(object);
    const again = recipe ? `art batch art/recipes/card.${object}.yaml again` : `art strips ${object} --upscale-only again`;
    const sprite = loadSprite(deps.imagesDir, recipe ?? { sprite: file });
    // (by the main strip's file: an animation that only jumps shares its target's)
    const made = new Map<string, { image: string; cell: [number, number]; anchor: [number, number] }>();
    const anims: Record<string, AnimEntry> = {};
    for (const [key, a] of Object.entries(card.anims ?? {})) {
      let strip = made.get(a.image);
      if (!strip) {
        const n = /\/([0-9]+)\.webp$/.exec(a.image);
        if (!n) throw new Error(`${object}: animation ${key}'s strip ${a.image} isn't art/cards/${object}/<anim>.webp`);
        const anim = Number(n[1]);
        const packed = originalStrip(spriteFrames(deps.imagesDir, sprite, anim), sprite, anim);
        const frames = packed.delays.length;
        if (frames !== a.frames || packed.columns !== (a.columns ?? a.frames) || packed.cell[0] * CARD_SCALE !== a.cell[0] || packed.cell[1] * CARD_SCALE !== a.cell[1]) {
          throw new Error(`${object}: animation ${key} in presentation.yaml is ${a.frames} cells of ${a.cell.join('x')} in rows of ${a.columns ?? a.frames}, but ${file} has ${frames} of ${packed.cell.map(v => v * CARD_SCALE).join('x')} in rows of ${packed.columns} (${again})`);
        }
        strip = { image: await writeOriginal(gameDir, a.image, packed.strip, deps), cell: packed.cell, anchor: [round4(packed.anchor[0]), round4(packed.anchor[1])] };
        made.set(a.image, strip);
      }
      anims[key] = { ...a, image: strip.image, scale: 1, cell: strip.cell, anchor: strip.anchor };
    }
    // (a still that is one of the card's strips is that strip's original)
    const image = made.get(card.image)?.image ?? (await writeOriginal(gameDir, card.image.replace(/\.png$/, '.webp'), await stillSource(deps.imagesDir, sprite, await readMain(gameDir, card.image, deps), object), deps));
    const { anims: _main, ...rest } = card;
    await setOriginal(gameDir, ['cards', object], { ...rest, image, ...(card.anims ? { anims } : {}) });
    written.push(object);
  }
  return written;
}

/** A repainted file's pixels: a card's still is a PNG, the rest WebPs. */
async function readMain(gameDir: string, rel: string, deps: OriginalDeps): Promise<Rgba> {
  const path = join(gameDir, rel);
  return rel.endsWith('.png') ? decodePng(new Uint8Array(await readFile(path))) : (deps.decode ?? readWebp)(path);
}

/**
 * The sprite frame a repainted still (`art card <object> <frame.png>`, CARD_SCALE times the frame) was made from: of the frames its size over
 * CARD_SCALE, the one nearest to it shrunk back (colours weighted by alpha, as what is clear is not seen).
 */
async function stillSource(imagesDir: string, sprite: SpriteJson, still: Rgba, object: string): Promise<Rgba> {
  const w = still.width / CARD_SCALE;
  const h = still.height / CARD_SCALE;
  const pngs = [...new Set(sprite.entries.filter((e): e is FrameEntry => e.type === 'sprite' && (e as FrameEntry).width === w && (e as FrameEntry).height === h).map(e => e.png))];
  if (pngs.length === 0) throw new Error(`${object}: no frame of its sprite is ${w}x${h}, the size its still was made from`);
  const small = areaResize(still, w, h);
  let best: { frame: Rgba; diff: number } | null = null;
  for (const png of pngs) {
    const frame = decodePng(new Uint8Array(await readFile(join(imagesDir, png))));
    let diff = 0;
    for (let i = 0; i < frame.data.length; i += 4) {
      const [fa, sa] = [frame.data[i + 3]!, small.data[i + 3]!];
      for (let c = 0; c < 3; c++) diff += Math.abs(frame.data[i + c]! * fa - small.data[i + c]! * sa) / 255;
      diff += Math.abs(fa - sa);
    }
    if (!best || diff < best.diff) best = { frame, diff };
  }
  return best!.frame;
}

/** One animation of a prop's layer, as `art masks` wrote it: a grid strip (`image`) or an atlas (`images`, `pages`, `cells`). */
interface PropStripEntry {
  image?: string;
  images?: string[];
  frames: number;
  of?: number[];
  columns?: number;
  cell: [number, number];
  [key: string]: unknown;
}
/** A prop's entry in a room's masks (`card: true`). */
export interface PropMask {
  object: string;
  image: string;
  rect: MaskRect;
  anim?: number;
  strips?: Record<string, PropStripEntry>;
  [key: string]: unknown;
}

/**
 * A prop's mask entry in the original set: the main entry with its pictures the sprite's own at 1x. An animated prop's grid strips are repacked at
 * 1x, its atlases packed again (`packAtlas`) from the 1x cells in the repainted strip's order, so `of` stays; its still is the first frame of the
 * animation it starts on. A still prop's picture is the first frame of its animation itself, resized nearest to `rect` where the object is drawn
 * smaller. `rect`, `depth`, `aim`,
 * `home`, `talk`, `anim` and the strips' timing and rectangles are the main entry's.
 */
export async function originalPropMask(gameDir: string, e: PropMask, recipe: CardRecipe, deps: OriginalDeps & { imagesDir: string }): Promise<PropMask> {
  if (!recipe.prop) throw new Error(`${recipe.id} is not a prop's card`);
  const sprite = loadSprite(deps.imagesDir, recipe);
  const framesOf = new Map<number, Rgba[]>();
  const frames = (anim: number): Rgba[] => {
    if (!framesOf.has(anim)) framesOf.set(anim, spriteFrames(deps.imagesDir, sprite, anim));
    return framesOf.get(anim)!;
  };
  const stale = (what: string): Error => new Error(`${e.object}: ${what} (art masks again, or art batch art/recipes/${recipe.id}.yaml)`);
  if (!e.strips) {
    const anim = canonicalAnim(sprite, recipe.prop.anim);
    const first = frames(anim)[0]!;
    if (e.rect[2] > first.width || e.rect[3] > first.height) throw stale(`its layer is ${e.rect[2]}x${e.rect[3]}, bigger than its ${first.width}x${first.height} frame`);
    // (the frame itself, not the strip's cell, where it may sit anywhere; drawn smaller, nearest, so no pixel is blended)
    const still = e.rect[2] === first.width && e.rect[3] === first.height ? first : nearestResize(first, e.rect[2], e.rect[3]);
    return { ...e, image: await writeOriginal(gameDir, e.image, still, deps) };
  }
  const strips: Record<string, PropStripEntry> = {};
  for (const [key, s] of Object.entries(e.strips)) {
    const anim = canonicalAnim(sprite, Number(key));
    const packed = originalStrip(frames(anim), sprite, anim);
    if (packed.delays.length !== s.frames || packed.cell[0] * CARD_SCALE !== s.cell[0] || packed.cell[1] * CARD_SCALE !== s.cell[1]) {
      throw stale(`animation ${key} is ${s.frames} frames of ${s.cell.join('x')} in presentation.yaml, but ${recipe.sprite} has ${packed.delays.length} of ${packed.cell.map(v => v * CARD_SCALE).join('x')}`);
    }
    // (each distinct cell once, as the first frame that is it: the repainted strip's dedupe, so `of` stays as it is)
    const all = cells(packed.strip, s.frames, packed.cell, packed.columns);
    const count = s.of ? Math.max(...s.of) + 1 : s.frames;
    const distinct = Array.from({ length: count }, (_, k) => {
      const at = s.of ? s.of.indexOf(k) : k;
      if (at < 0) throw stale(`animation ${key}'s frames are no frame of cell ${k}`);
      return all[at]!;
    });
    if (s.images) {
      const { atlas, pages } = packAtlas(distinct);
      const images: string[] = [];
      for (const [i, page] of pages.entries()) images.push(await writeOriginal(gameDir, `art/cards/${recipe.object}/${anim}.${i}.webp`, page, deps));
      strips[key] = { ...s, images, pages: atlas.pages, cells: atlas.cells, cell: packed.cell };
    } else {
      if (!s.image) throw stale(`animation ${key} has neither a strip nor an atlas`);
      strips[key] = { ...s, image: await writeOriginal(gameDir, s.image, stripOf(distinct, packed.cell, Math.min(count, s.columns ?? count)), deps), cell: packed.cell };
    }
  }
  const start = canonicalAnim(sprite, e.anim ?? Number(Object.keys(e.strips)[0]));
  return { ...e, image: await writeOriginal(gameDir, e.image, frames(start)[0]!, deps), strips };
}
