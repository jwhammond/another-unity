// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene screen's changes: each tool's action on the draft, and the files a draft is saved as. */
import { parse, stringify } from 'yaml';
import type { GameContent, ObjectDef, ScreenDef } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { idOf, locateScene, NEW_FLOOR, ontoFloor, pixel, placeEntry, writeScene, type FileChange } from '../map/mapEdits';
import { buildScene, readScene, SceneError, type DraftHotspot, type Px, type SceneDraft } from '../model/scene';
import { editYaml } from '../model/yamlEdit';

export type Tool = 'select' | 'floor' | 'hotspot' | 'exit' | 'entry' | 'scale' | 'mask';

type Rect = [number, number, number, number];

export type SceneAction =
  | { type: 'floorPoint'; at: Px } | { type: 'floorClose' } | { type: 'maskPoint'; at: Px } | { type: 'moveVertex'; region: string; index: number; to: Px }
  | { type: 'toggleRegion'; region: string }
  | { type: 'hotspot'; rect: Rect; kind: DraftHotspot['kind'] } | { type: 'moveHotspot'; object: string; rect: Rect }
  | { type: 'walkTo'; object: string; at: Px } | { type: 'entry'; name: string; at: Px } | { type: 'moveEntry'; name: string; to: Px }
  | { type: 'scale'; which: 'near' | 'far'; y: number; scale: number }
  | { type: 'delete'; target: { region?: string; object?: string; entry?: string } };

/** An entry point's name: a letter, then a-z, 0-9 and '_' (no '.', which names its team slots). */
const ENTRY_NAME = /^[a-z][a-z0-9_]*$/;
/** What a new hotspot's object is called, by its kind. */
const SLUGS: Record<DraftHotspot['kind'], string> = { look: 'hotspot', exit: 'exit', beam: 'beam', character: 'character' };

/** `base`, or the first of base_2, base_3… that isn't taken. */
export function unique(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  let n = 2;
  while (taken(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** A team slot of the entry: `<entry>.<digit>`. */
const slotOf = (entry: string, marker: string) => marker.startsWith(`${entry}.`) && /^\d+$/.test(marker.slice(entry.length + 1));

/**
 * The draft with the action made, every point in whole pixels; throws SceneError for one the scene can't take (a
 * floor polygon of two points, or one crossing itself, a floor or scale figure on a click scene).
 */
export function applyScene(d: SceneDraft, a: SceneAction): SceneDraft {
  const n = structuredClone(d);
  const walkable = d.kind === 'walkable';
  const need = (ok: unknown, why: string): void => {
    if (!ok) throw new SceneError(why);
  };
  const hotspot = (object: string) => {
    const h = n.hotspots.find(x => x.object === object);
    need(h, `there is no hotspot ${object}`);
    return h!;
  };
  const region = (name: string) => {
    const f = n.floor.find(x => x.region === name);
    need(f, `there is no floor polygon ${name}`);
    return f!;
  };
  const rect = (r: Rect): Rect => {
    const [a0, a1] = [pixel({ x: r[0], y: r[1] }), pixel({ x: r[2], y: r[3] })];
    const out: Rect = [Math.min(a0.x, a1.x), Math.min(a0.y, a1.y), Math.max(a0.x, a1.x), Math.max(a0.y, a1.y)];
    need(out[2] > out[0] && out[3] > out[1], 'a hotspot box needs a width and a height');
    return out;
  };
  const foot = (r: Rect): Px => ({ x: Math.round((r[0] + r[2]) / 2), y: r[3] });

  switch (a.type) {
    case 'floorPoint':
    case 'maskPoint':
      // (a mask is cut from the picture of either kind of scene; SceneScreen closes it, as it isn't the room's)
      need(walkable || a.type === 'maskPoint', 'a click scene has no floor');
      {
        const p = pixel(a.at);
        const last = n.drawing?.at(-1);
        // (a second press on the last corner, as a double-click sends, adds nothing)
        if (!last || last.x !== p.x || last.y !== p.y) n.drawing = [...(n.drawing ?? []), p];
      }
      // (an unclosed polygon isn't the engine's yet: nothing to check)
      return n;
    case 'floorClose': {
      const points = n.drawing ?? [];
      need(points.length >= 3, `a floor polygon needs at least three points; this one has ${points.length}`);
      n.floor.push({ region: unique('floor', name => n.floor.some(f => f.region === name)), open: true, points });
      delete n.drawing;
      break;
    }
    case 'moveVertex': {
      const f = region(a.region);
      need(a.index >= 0 && a.index < f.points.length, `floor polygon ${a.region} has no point ${a.index}`);
      f.points[a.index] = pixel(a.to);
      break;
    }
    case 'toggleRegion':
      region(a.region).open = !region(a.region).open;
      break;
    case 'hotspot': {
      const r = rect(a.rect);
      const taken = (slug: string) => n.hotspots.some(h => h.object === `${n.id}.${slug}`);
      const object = `${n.id}.${unique(SLUGS[a.kind], taken)}`;
      n.hotspots.push({ object, kind: a.kind, rect: r, ...(walkable ? { walkTo: ontoFloor(n, foot(r)) } : {}) });
      break;
    }
    case 'moveHotspot': {
      const h = hotspot(a.object);
      const before = foot(h.rect);
      h.rect = rect(a.rect);
      const after = foot(h.rect);
      // (the walk-to point goes with the box)
      if (h.walkTo) h.walkTo = ontoFloor(n, pixel({ x: h.walkTo.x + after.x - before.x, y: h.walkTo.y + after.y - before.y }));
      break;
    }
    case 'walkTo':
      need(walkable, 'a click scene has no walk-to points');
      hotspot(a.object).walkTo = ontoFloor(n, pixel(a.at));
      break;
    case 'entry': {
      need(ENTRY_NAME.test(a.name), `an entry's name is a letter, then a-z, 0-9 and '_': not ${JSON.stringify(a.name)}`);
      const name = unique(a.name, x => Object.hasOwn(n.entries, x));
      placeEntry(n, name, a.at);
      break;
    }
    case 'moveEntry': {
      const from = n.entries[a.name];
      need(from, `there is no entry ${a.name}`);
      const to = ontoFloor(n, pixel(a.to));
      n.entries[a.name] = to;
      for (const [m, p] of Object.entries(n.entries)) {
        if (slotOf(a.name, m)) n.entries[m] = ontoFloor(n, pixel({ x: p.x + to.x - from.x, y: p.y + to.y - from.y }));
      }
      break;
    }
    case 'scale': {
      need(walkable, 'a click scene has no scale figures');
      need(Number.isInteger(a.scale) && a.scale >= 1 && a.scale <= 256, `a figure's scale is a whole number from 1 to 256 (full size): not ${a.scale}`);
      n.scale ??= structuredClone(NEW_FLOOR.scale!);
      n.scale[a.which] = { y: pixel({ x: 0, y: a.y }).y, scale: a.scale };
      break;
    }
    case 'delete': {
      const { region: r, object, entry } = a.target;
      if (r !== undefined) {
        region(r);
        n.floor = n.floor.filter(f => f.region !== r);
      }
      if (object !== undefined) {
        hotspot(object);
        n.hotspots = n.hotspots.filter(h => h.object !== object);
      }
      if (entry !== undefined) {
        need(Object.hasOwn(n.entries, entry), `there is no entry ${entry}`);
        n.entries = Object.fromEntries(Object.entries(n.entries).filter(([m]) => m !== entry && !slotOf(entry, m)));
      }
      break;
    }
  }
  // (throws for whatever the engine's files can't hold)
  buildScene(n);
  return n;
}

/** The scene as its files (with any unsaved changes) have it; a scene without a room yet is read from its screen alone. */
export function draftOf(files: Map<string, GameFile>, scene: string): SceneDraft {
  const at = locateScene(files, scene);
  const screen = parse(at.screenText) as ScreenDef;
  return readScene(screen, at.room ?? roomless(screen));
}

/** A room for reading a screen the editor hasn't drawn: no hotspots, no notes, a flat projection where it has no pixel metric. */
function roomless(screen: ScreenDef): RoomFile {
  const world = screen.world ?? screen.id.slice(0, screen.id.indexOf('.'));
  const { editor: _, ...room } = buildScene({ id: screen.id, world, kind: 'click', scale: null, floor: [], entries: {}, hotspots: [] }).room;
  return room;
}

/** The game's object file for an object id, among the files: where the editor puts it, or wherever its id is. */
export function objectFile(files: Map<string, GameFile>, scene: string, id: string): GameFile | undefined {
  const home = files.get(objectPath(scene, id));
  if (home && idOf(home.text) === id) return home;
  return [...files.values()].find(f => f.path.startsWith('objects/') && f.path.endsWith('.yaml') && idOf(f.text) === id);
}

/** Where a new hotspot's or mask's object goes: objects/<world>/<name>/<slug>.yaml for `<scene>.<slug>`. */
export const objectPath = (scene: string, id: string) => `objects/${scene.replace('.', '/')}/${id.startsWith(`${scene}.`) ? id.slice(scene.length + 1) : id}.yaml`;

/** 'Exit 2' for 'away.landing.exit_2'. */
export function nameOf(scene: string, id: string): string {
  const slug = (id.startsWith(`${scene}.`) ? id.slice(scene.length + 1) : id).replace(/[_-]+/g, ' ');
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

/**
 * The draft's files: its screen (only the parts buildScene decides) and room; a stub object for each new hotspot;
 * a deletion (null text) for the object of each hotspot the draft no longer has; and `at` set or cleared on an
 * object whose hotspot gained or lost its walk-to point. `files` are the game's files with any unsaved changes.
 */
export function sceneFiles(d: SceneDraft, c: GameContent, files: Map<string, GameFile>): FileChange[] {
  const at = locateScene(files, d.id);
  const out: FileChange[] = writeScene(d, at);
  const now = new Set(d.hotspots.map(h => h.object));
  for (const h of at.room?.hotspots ?? []) {
    const file = now.has(h.object) ? undefined : objectFile(files, d.id, h.object);
    if (file) out.push({ path: file.path, text: null });
  }
  for (const h of d.hotspots) {
    const stands = h.walkTo ? h.object : undefined;
    const file = objectFile(files, d.id, h.object);
    if (!file) {
      const object: ObjectDef = { id: h.object, name: nameOf(d.id, h.object), screen: d.id, ...(stands ? { at: stands } : {}) };
      out.push({ path: objectPath(d.id, h.object), text: stringify(object) });
      continue;
    }
    // (an object standing at a marker of its own naming keeps it)
    const was = c.objects[h.object]?.at;
    if (stands && was !== stands) out.push({ path: file.path, text: editYaml(file.text, [{ path: ['at'], value: stands }]) });
    else if (!stands && was === h.object) out.push({ path: file.path, text: editYaml(file.text, [{ path: ['at'], delete: true }]) });
  }
  return out;
}
