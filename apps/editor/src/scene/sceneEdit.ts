// SPDX-License-Identifier: GPL-3.0-or-later
/** The scene screen's changes: each tool's action on the draft, and the files a draft is saved as. */
import { parse, stringify } from 'yaml';
import { MAX_SCALE, type GameContent, type ObjectDef, type SceneCamera, type ScreenDef } from '@another-unity/engine';
import type { DepthNotes, RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { idOf, locateScene, NEW_FLOOR, ontoFloor, pixel as pixelIn, placeEntry, WIDTH, writeScene, type FileChange } from '../map/mapEdits';
import { isItem } from '../model/items';
import { buildScene, checkWidth, pixelsPerMetreAt, readScene, SceneError, type DraftHotspot, type Px, type SceneDraft } from '../model/scene';
import { editYaml } from '../model/yamlEdit';
import { itemRect, movedLayer, unplacedItemFiles } from './itemPlacement';
import type { RoomImportAction } from './roomImport';

export type Tool = 'select' | 'floor' | 'hotspot' | 'exit' | 'entry' | 'scale' | 'mask' | 'item' | 'route';

type Rect = [number, number, number, number];

export type SceneAction =
  | { type: 'floorPoint'; at: Px } | { type: 'floorClose' } | { type: 'maskPoint'; at: Px } | { type: 'moveVertex'; region: string; index: number; to: Px }
  | { type: 'toggleRegion'; region: string }
  | { type: 'hotspot'; rect: Rect; kind: DraftHotspot['kind'] } | { type: 'moveHotspot'; object: string; rect: Rect }
  | { type: 'placeItem'; item: string; rect: Rect }
  | { type: 'walkTo'; object: string; at: Px } | { type: 'entry'; name: string; at: Px } | { type: 'moveEntry'; name: string; to: Px }
  | { type: 'scale'; which: 'near' | 'far'; y: number; scale: number }
  | { type: 'camera'; camera: SceneCamera | null }
  | { type: 'depth'; depth: DepthNotes | null }
  /** A walkable scene's width in pixels, 640 to MAX_SCENE_WIDTH; refused while something lies past a narrower one. */
  | { type: 'width'; width: number }
  | RoomImportAction | { type: 'setFloor'; polygons: Px[][] }
  | { type: 'delete'; target: { region?: string; object?: string; entry?: string } };

/** An entry point's name: a letter, then a-z, 0-9 and '_' (no '.', which names its team slots). */
const ENTRY_NAME = /^[a-z][a-z0-9_]*$/;
/** What a new hotspot's object is called, by its kind. */
const SLUGS: Record<Exclude<DraftHotspot['kind'], 'item'>, string> = { look: 'hotspot', exit: 'exit', beam: 'beam', character: 'character' };
/** How far below an item's bottom edge its walk-to point is, in pixels: where someone stands to pick it up. */
const ITEM_STEP = 12;

/** `base`, or the first of base_2, base_3… that isn't taken. */
export function unique(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  let n = 2;
  while (taken(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** A box's foot (x0, y0, x1, y1): the middle of its bottom edge, in whole pixels, where a walk-to point starts. */
export const foot = (r: Rect): Px => ({ x: Math.round((r[0] + r[2]) / 2), y: r[3] });

/** A team slot of the entry: `<entry>.<digit>`. */
const slotOf = (entry: string, marker: string) => marker.startsWith(`${entry}.`) && /^\d+$/.test(marker.slice(entry.length + 1));

/**
 * The draft with the action made, every point in whole pixels; throws SceneError for one the scene can't take (a
 * floor polygon of two points, or one crossing itself, a floor or scale figure on a click scene).
 */
export function applyScene(d: SceneDraft, a: SceneAction): SceneDraft {
  const n = structuredClone(d);
  const walkable = d.kind === 'walkable';
  /** A whole pixel within the scene, as wide as it is. */
  const pixel = (p: Px): Px => pixelIn(p, n.width ?? WIDTH);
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
  const figure = (y: number, scale: number) => {
    need(Number.isInteger(scale) && scale >= 1 && scale <= MAX_SCALE, `a figure's scale is a whole number from 1 to ${MAX_SCALE} (twice full size): not ${scale}`);
    return { y: pixel({ x: 0, y }).y, scale };
  };
  /** Sets a walkable scene's width; refused while something lies past a narrower one. */
  const setWidth = (width: number) => {
    need(walkable, 'a click scene is 640 wide');
    checkWidth(width);
    const refused = pastWidth(n, width);
    if (refused) throw new SceneError(refused);
    if (width > WIDTH) n.width = width;
    else delete n.width;
  };
  const setCamera = (camera: SceneCamera | null) => {
    if (!camera) {
      delete n.camera;
      return;
    }
    const { focalPx, pitch } = camera;
    need(Number.isFinite(focalPx) && focalPx > 0, `a camera's focal length is a number of pixels above 0: not ${focalPx}`);
    need(Math.abs(pitch) < 90, `a camera's pitch is in degrees down, between -90 and 90: not ${pitch}`);
    n.camera = { focalPx, pitch };
  };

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
      need(a.kind !== 'item', 'an item is put in a scene with the Item tool');
      const r = rect(a.rect);
      const taken = (slug: string) => n.hotspots.some(h => h.object === `${n.id}.${slug}`);
      const object = `${n.id}.${unique(SLUGS[a.kind as keyof typeof SLUGS], taken)}`;
      n.hotspots.push({ object, kind: a.kind, rect: r, ...(walkable ? { walkTo: ontoFloor(n, foot(r)) } : {}) });
      break;
    }
    case 'moveHotspot': {
      const h = hotspot(a.object);
      const before = foot(h.rect);
      h.rect = h.kind === 'item' ? rect(rowScaled(n, h.rect, rect(a.rect))) : rect(a.rect);
      const after = foot(h.rect);
      // (the walk-to point goes with the box)
      if (h.walkTo) h.walkTo = ontoFloor(n, pixel({ x: h.walkTo.x + after.x - before.x, y: h.walkTo.y + after.y - before.y }));
      break;
    }
    case 'placeItem': {
      const r = rect(a.rect);
      const walkTo = walkable ? ontoFloor(n, pixel({ x: foot(r).x, y: r[3] + ITEM_STEP })) : undefined;
      const h = n.hotspots.find(x => x.object === a.item);
      need(!h || h.kind === 'item', `${a.item} has a hotspot here that isn't an item's`);
      // (placed again in the scene: moved there)
      const placed: DraftHotspot = { object: a.item, kind: 'item', rect: r, ...(walkTo ? { walkTo } : {}) };
      if (h) n.hotspots[n.hotspots.indexOf(h)] = placed;
      else n.hotspots.push(placed);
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
      const f = figure(a.y, a.scale);
      n.scale ??= structuredClone(NEW_FLOOR.scale!);
      n.scale[a.which] = f;
      break;
    }
    case 'camera':
      need(walkable, 'a click scene has no camera');
      setCamera(a.camera);
      break;
    case 'roomImport':
      // (a click scene takes only the doors' exits)
      need(walkable || !a.camera, 'a click scene has no camera');
      need(walkable || !a.scale, 'a click scene has no scale figures');
      // (the width first, where it changes: the exits' boxes are kept within it, and a width that can't be taken stops the
      // whole import)
      if (a.width !== undefined && a.width !== (n.width ?? WIDTH)) setWidth(a.width);
      if (walkable) {
        setCamera(a.camera);
        n.scale = a.scale && { near: figure(a.scale.near.y, a.scale.near.scale), far: figure(a.scale.far.y, a.scale.far.scale) };
      }
      for (const exit of a.exits) {
        // (one already in the scene, perhaps moved or given rules since, stays as it is)
        if (n.hotspots.some(h => h.object === exit.object)) continue;
        const r = rect(exit.rect);
        n.hotspots.push({ object: exit.object, kind: 'exit', rect: r, ...(walkable ? { walkTo: ontoFloor(n, foot(r)) } : {}) });
      }
      break;
    case 'setFloor': {
      need(walkable, 'a click scene has no floor');
      const taken: string[] = [];
      n.floor = a.polygons.map(points => {
        const region = unique('floor', name => taken.includes(name));
        taken.push(region);
        return { region, open: true, points: points.map(p => pixel(p)) };
      });
      break;
    }
    case 'width':
      setWidth(a.width);
      break;
    case 'depth':
      // (the import's notes, or none once the depth map is taken away)
      if (a.depth) n.depth = structuredClone(a.depth);
      else delete n.depth;
      break;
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

/**
 * Why the draft can't be narrowed to `width`, or undefined: the first thing in it that lies past x `width` (an entry, a
 * hotspot by its box or its walk-to point, a floor polygon by any corner, the polygon being drawn by any corner). Entries
 * come first: one is placed on the floor, which then reaches out as far.
 */
function pastWidth(d: SceneDraft, width: number): string | undefined {
  const past = (what: string) => `${what} lies past x ${width}: move it first`;
  const entry = Object.entries(d.entries).find(([, p]) => p.x > width);
  if (entry) return past(`entry ${entry[0]}`);
  const hotspot = d.hotspots.find(h => Math.max(h.rect[0], h.rect[2]) > width || (h.walkTo?.x ?? 0) > width);
  if (hotspot) return past(hotspot.object);
  const floor = d.floor.find(f => f.points.some(p => p.x > width));
  if (floor) return past(`floor polygon ${floor.region}`);
  // (it has no corners to move until it is closed)
  if (d.drawing?.some(p => p.x > width)) return `the polygon being drawn lies past x ${width}: finish or drop it first`;
  return undefined;
}

/**
 * An item's box moved from `from` to `to`, sized for the row its bottom is on now: by the scene's scale there over its
 * scale at the row it stood on, standing where it was dropped (its bottom middle). Unchanged on the same row, or without
 * a scale to size it by (a click scene's item is sized by its corner).
 */
function rowScaled(d: SceneDraft, from: Rect, to: Rect): Rect {
  if (from[3] === to[3]) return to;
  const was = pixelsPerMetreAt(d, from[3]);
  const now = pixelsPerMetreAt(d, to[3]);
  if (was === null || now === null || !(was > 0 && now > 0 && Number.isFinite(was) && Number.isFinite(now))) return to;
  const [x0, y0, x1, y1] = to;
  return itemRect({ x: (x0 + x1) / 2, y: y1 }, ((y1 - y0) * now) / was, (x1 - x0) / (y1 - y0));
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
 * a deletion (null text) for the object of each hotspot the draft no longer has, but an item's, which is taken out of
 * the scene (unplacedItemFiles); `at` set or cleared on an object whose hotspot gained or lost its walk-to point; and
 * each placed item's picture where its hotspot is. An item's own file is otherwise placedItemFiles's to write. `files`
 * are the game's files with any unsaved changes.
 */
export function sceneFiles(d: SceneDraft, c: GameContent, files: Map<string, GameFile>): FileChange[] {
  const at = locateScene(files, d.id);
  const out: FileChange[] = writeScene(d, at);
  /** The files as the changes so far leave them. */
  const now = () => withChanges(files, out);
  const drawn = new Set(d.hotspots.map(h => h.object));
  for (const h of at.room?.hotspots ?? []) {
    const file = drawn.has(h.object) ? undefined : objectFile(files, d.id, h.object);
    if (!file) continue;
    if (at.room?.editor?.items?.includes(h.object) || isItem(c, h.object, file.path)) addChanges(out, unplacedItemFiles(c, now(), d.id, h.object));
    else out.push({ path: file.path, text: null });
  }
  for (const h of d.hotspots) {
    if (h.kind === 'item') {
      const presentation = now().get('presentation.yaml')?.text;
      const moved = presentation === undefined ? presentation : movedLayer(presentation, d.id, h.object, h.rect);
      if (moved !== presentation) addChanges(out, [{ path: 'presentation.yaml', text: moved! }]);
      continue;
    }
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

/** The files with the changes made (a null text deletes one). */
export function withChanges(files: Map<string, GameFile>, changes: FileChange[]): Map<string, GameFile> {
  const out = new Map(files);
  for (const { path, text } of changes) {
    if (text === null) out.delete(path);
    else out.set(path, { path, text, hash: files.get(path)?.hash ?? '' });
  }
  return out;
}

/** Adds the changes to `out`, each in place of an earlier one to the same file. */
export function addChanges(out: FileChange[], changes: FileChange[]): void {
  for (const change of changes) {
    const at = out.findIndex(f => f.path === change.path);
    if (at >= 0) out[at] = change;
    else out.push(change);
  }
}
