// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Items lying in a scene (spec 2026-12-26-editor-items, "Scene: the Item tool"): where the picture goes and how big it
 * is, and the files an item placed, moved or taken out changes. A placed item is three things: a hotspot of its own id
 * in the scene's room (kind `item`, walked to on a walkable scene), its picture as a card layer in presentation.yaml,
 * and, in its own file, the scene it lies in and the rules that pick it up.
 */
import { isNode, isSeq, parse } from 'yaml';
import type { GameContent, Line, ObjectDef, ScreenDef } from '@another-unity/engine';
import type { GameFile } from '../api';
import { itemPicture } from '../items/itemEdits';
import { idOf, locateScene, writeScene, type FileChange } from '../map/mapEdits';
import { PICKUP_REACH, pickupGroups, readPickup } from '../model/items';
import { pixelsPerMetreAt, readScene, SceneError, type Px, type SceneDraft } from '../model/scene';
import { diffInto, editYaml, readYaml, type YamlEdit } from '../model/yamlEdit';
import { addMask, masksOf, removeMask, type MaskValue } from './mask';
import { addChanges, applyScene, draftOf, sceneFiles, withChanges } from './sceneEdit';

type Rect = [number, number, number, number];

const PRESENTATION = 'presentation.yaml';

/** How tall an item is drawn where the scene has no scale to size it by, in pixels. */
export const UNSCALED_HEIGHT = 48;

/** The item's picture's box, [x0, y0, x1, y1] in whole pixels, standing on `at` (its bottom middle). */
export function itemRect(at: Px, heightPx: number, aspect: number): Rect {
  const h = Math.max(1, Math.round(heightPx));
  const w = Math.max(1, Math.round(heightPx * aspect));
  const x0 = Math.round(at.x - w / 2);
  const y1 = Math.round(at.y);
  return [x0, y1 - h, x0 + w, y1];
}

/** How tall, in pixels, an item `metres` tall is drawn standing on the row: by the scene's scale, or UNSCALED_HEIGHT without one. */
export function itemHeightPx(d: SceneDraft, row: number, metres: number): number {
  const perMetre = pixelsPerMetreAt(d, row);
  return perMetre === null ? UNSCALED_HEIGHT : metres * perMetre;
}

/** The least an item is drawn tall by its corner, in pixels. */
const MIN_HEIGHT = 4;

/**
 * The item's box with its top right corner dragged to `to`: the same shape, standing where it was (its bottom middle),
 * as tall as the pointer has gone along the line from there through the corner.
 */
export function cornerRect(rect: Rect, to: Px): Rect {
  const [x0, y0, x1, y1] = rect;
  const half = (x1 - x0) / 2;
  const h = y1 - y0;
  const foot = { x: (x0 + x1) / 2, y: y1 };
  const along = ((to.x - foot.x) * half + (foot.y - to.y) * h) / (half * half + h * h);
  return itemRect(foot, Math.max(MIN_HEIGHT, h * along), (x1 - x0) / h);
}

/**
 * The files that draw the item `metres` tall where it lies: its hotspot and layer resized, the same shape, standing
 * where they stood. Nothing where the scene has no scale to size it by (a click scene's item is sized by its corner) or
 * the item isn't drawn there.
 */
export function resizedItemFiles(c: GameContent, files: Map<string, GameFile>, item: string, metres: number): FileChange[] {
  const scene = c.objects[item]?.screen;
  if (!scene) return [];
  let d: SceneDraft;
  try {
    d = draftOf(files, scene);
  } catch {
    return [];
  }
  const h = d.hotspots.find(x => x.object === item && x.kind === 'item');
  const perMetre = pixelsPerMetreAt(d, h?.rect[3] ?? 0);
  if (!h || perMetre === null || !(perMetre > 0 && Number.isFinite(perMetre))) return [];
  const [x0, y0, x1, y1] = h.rect;
  const rect = itemRect({ x: (x0 + x1) / 2, y: y1 }, itemHeightPx(d, y1, metres), (x1 - x0) / (y1 - y0));
  if (rect.every((v, i) => v === h.rect[i])) return [];
  return sceneFiles(applyScene(d, { type: 'moveHotspot', object: item, rect }), c, files);
}

/** The picture a placed item is drawn with: its own scene picture, else its inventory icon; undefined with neither. */
export function itemImage(media: string[], layoutText: string | undefined, presentation: unknown, id: string): string | undefined {
  const icon = (presentation as { art?: { icons?: Record<string, unknown> } } | null | undefined)?.art?.icons?.[id];
  return itemPicture(media, layoutText, id) ?? (typeof icon === 'string' ? icon : undefined);
}

/** The item's object file: objects/items/<id>.yaml, or wherever its id is. */
function itemFile(files: Map<string, GameFile>, id: string): GameFile | undefined {
  const home = files.get(`objects/items/${id}.yaml`);
  if (home && idOf(home.text) === id) return home;
  return [...files.values()].find(f => f.path.startsWith('objects/') && f.path.endsWith('.yaml') && idOf(f.text) === id);
}

/**
 * The files that put the item in `scene` with its picture at `rect` (the hotspot's, [x0, y0, x1, y1]): its file (lying
 * there, no longer carried, standing at its walk-to marker on a walkable scene, and its pick-up rules) and its card layer;
 * and, if it lay in another scene, that scene's room and screen without its hotspot and presentation.yaml without its
 * layer there. The scene's own room and screen are sceneFiles's (`placing` makes both).
 *
 * The pick-up rules keep a line already said as it is picked up and a walk-to marker the scene has, and go ahead of the
 * item's other use rules; a hand-written pick-up (`get` rules not as pickupGroups writes them) is left as it is.
 */
export function placedItemFiles(c: GameContent, files: Map<string, GameFile>, scene: string, item: string, rect: Rect, image: string, walkable: boolean): FileChange[] {
  const def = c.objects[item];
  const file = itemFile(files, item);
  if (!def || !file) throw new SceneError(`there is no item ${item}`);
  const out: FileChange[] = [];
  let presentation = files.get(PRESENTATION)?.text;
  if (def.screen !== null && def.screen !== scene) {
    addChanges(out, leftScene(files, def.screen, item));
    if (presentation !== undefined) presentation = removeMask(presentation, def.screen, item);
  }
  out.push({ path: file.path, text: placedText(file.text, def, scene, walkable, markersOf(files, scene)) });
  const [x0, y0, x1, y1] = rect;
  const layer: MaskValue = { object: item, image, rect: [x0, y0, x1 - x0, y1 - y0], depth: y1, card: true };
  out.push({ path: PRESENTATION, text: addMask(presentation, { path: ['art', 'rooms', scene, 'masks'], value: layer }) });
  return out;
}

/** The scene's room and screen without the item's hotspot, or nothing where it has none (or the scene isn't drawn). */
function leftScene(files: Map<string, GameFile>, scene: string, item: string): FileChange[] {
  let at: ReturnType<typeof locateScene>;
  try {
    at = locateScene(files, scene);
  } catch {
    return [];
  }
  if (!at.room?.hotspots.some(h => h.object === item)) return [];
  const d = readScene(parse(at.screenText) as ScreenDef, at.room);
  d.hotspots = d.hotspots.filter(h => h.object !== item);
  return writeScene(d, at);
}

function markersOf(files: Map<string, GameFile>, scene: string): Set<string> {
  try {
    return new Set(Object.keys((parse(locateScene(files, scene).screenText) as ScreenDef | null)?.markers ?? {}));
  } catch {
    return new Set();
  }
}

/** The item file's text, lying in the scene with its pick-up rules (see placedItemFiles). */
function placedText(text: string, def: ObjectDef, scene: string, walkable: boolean, markers: Set<string>): string {
  const doc = readYaml(text);
  doc.setIn(['screen'], scene);
  // (no `inventory` is `inventory: false`)
  doc.deleteIn(['inventory']);
  if (walkable) doc.setIn(['at'], def.id);
  else doc.deleteIn(['at']);
  const pickup = readPickup(def);
  if (def.on?.get !== undefined && pickup === null) return doc.toString({ lineWidth: 0 });
  const marker = pickup?.at && markers.has(pickup.at) ? pickup.at : def.id;
  const groups = pickupGroups(def.id, walkable ? { dist: PICKUP_REACH, at: marker } : null, pickup?.said ?? null);
  if (pickup) {
    // (the editor's own groups, changed leaf by leaf)
    const edits: YamlEdit[] = [];
    diffInto(['on', 'get'], def.on?.get, groups.get, edits);
    diffInto(['on', 'use', 0], def.on?.use?.[0], groups.use[0], edits);
    for (const edit of edits) {
      if ('delete' in edit) doc.deleteIn(edit.path);
      else doc.setIn(edit.path, edit.value);
    }
  } else {
    doc.setIn(['on', 'get'], groups.get);
    const use = doc.getIn(['on', 'use'], true);
    // (ahead of the author's own, which keep their comments)
    if (isSeq(use)) {
      // (a comment above the list is read as the list's: it stays above the rule it was written over)
      const first = use.items[0];
      if (use.commentBefore && isNode(first)) {
        first.commentBefore = first.commentBefore ? `${use.commentBefore}\n${first.commentBefore}` : use.commentBefore;
        use.commentBefore = undefined;
      }
      use.items.unshift(doc.createNode(groups.use[0]));
    } else {
      doc.setIn(['on', 'use'], groups.use);
    }
  }
  return doc.toString({ lineWidth: 0 });
}

/**
 * The files that take the item out of `scene`: its file lying nowhere (`screen: null`, no `at`), kept with its rules, and
 * presentation.yaml without its layer there. Its hotspot is the room's (sceneFiles, whose draft no longer has it).
 */
export function unplacedItemFiles(c: GameContent, files: Map<string, GameFile>, scene: string, item: string): FileChange[] {
  const out: FileChange[] = [];
  const file = itemFile(files, item);
  // (an item since moved to another scene stays there)
  if (file && c.objects[item]?.screen === scene) {
    out.push({ path: file.path, text: editYaml(file.text, [{ path: ['screen'], value: null }, { path: ['at'], delete: true }]) });
  }
  const presentation = files.get(PRESENTATION)?.text;
  const without = presentation === undefined ? presentation : removeMask(presentation, scene, item);
  if (without !== presentation) out.push({ path: PRESENTATION, text: without! });
  return out;
}

/** presentation.yaml's text with the item's layer in the scene where its hotspot's rect now is; unchanged without one. */
export function movedLayer(text: string, scene: string, item: string, rect: Rect): string {
  const layer = masksOf(parse(text), scene).find(m => m.object === item);
  const [x0, y0, x1, y1] = rect;
  const to: Rect = [x0, y0, x1 - x0, y1 - y0];
  if (!layer || (layer.rect.every((v, i) => v === to[i]) && layer.depth === y1)) return text;
  return addMask(text, { path: ['art', 'rooms', scene, 'masks'], value: { ...layer, rect: to, depth: y1 } });
}

/**
 * Puts the item in the scene with its picture at `rect`, as the Item tool does: the draft after it, and every file it
 * changes (the scene's, the item's, presentation.yaml, and the scene it lay in before).
 */
export function placing(d: SceneDraft, c: GameContent, files: Map<string, GameFile>, item: string, rect: Rect, image: string):
  { draft: SceneDraft; changes: FileChange[] } {
  if (!c.objects[item]) throw new SceneError(`there is no item ${item}`);
  const draft = applyScene(d, { type: 'placeItem', item, rect });
  const changes = sceneFiles(draft, c, files);
  const placed = draft.hotspots.find(h => h.object === item)!;
  addChanges(changes, placedItemFiles(c, withChanges(files, changes), d.id, item, placed.rect, image, draft.kind === 'walkable'));
  return { draft, changes };
}

/** The edits to the item's file that make `said` the line spoken as it is picked up; null for a hand-written pick-up. */
export function pickupLineEdits(def: ObjectDef, said: { speaker: string; line: Line } | null): YamlEdit[] | null {
  const pickup = readPickup(def);
  if (!pickup) return null;
  const groups = pickupGroups(def.id, pickup.at === null ? null : { dist: PICKUP_REACH, at: pickup.at }, said);
  const edits: YamlEdit[] = [];
  diffInto(['on', 'get'], def.on?.get, groups.get, edits);
  diffInto(['on', 'use', 0], def.on?.use?.[0], groups.use[0], edits);
  return edits;
}
