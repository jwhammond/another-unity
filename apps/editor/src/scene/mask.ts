// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A mask (spec §6.2's Mask tool): a part of the scene's picture that characters walk behind. The engine draws it as an
 * occlusion layer, presentation.yaml's art.rooms.<screen>.masks entry: its image cut from the plate, where it lies
 * ([x, y, w, h] in the scene's pixels: 480 rows, as many columns as the scene is wide) and the row it is sorted by (a
 * character standing below it is drawn in front). Its object only puts it on the scene: it has no hotspot in the room,
 * so a click never picks it.
 */
import { isMap, isSeq, type YAMLMap } from 'yaml';
import type { ObjectDef } from '@another-unity/engine';
import { HEIGHT, WIDTH } from '../map/mapEdits';
import { SceneError, type Px } from '../model/scene';
import { readYaml, type YamlEdit } from '../model/yamlEdit';
import { nameOf, objectPath } from './sceneEdit';

/** A mask's name: a letter, then a-z, 0-9 and '_' (it ends its object's id and its image's file name). */
export const MASK_NAME = /^[a-z][a-z0-9_]*$/;

/** A mask's animation: a strip of cells side by side, drawn at `rect` while its object plays it. */
export interface MaskStrip {
  image: string;
  frames: number;
  /** Cells to a row of the image, read row by row from the top left; without it, the cells are one row. */
  columns?: number;
  /** One cell's size in the strip's pixels. */
  cell: [number, number];
  /** Where it is drawn, [x, y, w, h] in the scene's pixels (480 tall, as wide as the scene). */
  rect: [number, number, number, number];
  /** Milliseconds each frame shows. */
  delays: number[];
  loop: boolean;
}

/** One of presentation.yaml's art.rooms.<screen>.masks. */
export interface MaskValue {
  object: string;
  image: string;
  rect: [number, number, number, number];
  depth: number;
  /** A picture of its own drawn over the plate (a placed item's), not a cut of it. */
  card?: true;
  /** The animation its object starts on (its still `image` drawn until one with a strip plays). */
  anim?: number;
  /** Its animations' strips, by number. */
  strips?: Record<string, MaskStrip>;
}

/** `<screen>.mask_<name>`. */
export const maskObject = (screen: string, name: string) => `${screen}.mask_${name}`;

/** Where the mask's object file goes. */
export const maskObjectPath = (screen: string, name: string) => objectPath(screen, maskObject(screen, name));

/** The polygon's bounds, [x, y, w, h]; throws for one with fewer than three points or no width or height. */
function bounds(polygon: Px[]): [number, number, number, number] {
  if (polygon.length < 3) throw new SceneError(`a mask needs at least three points; this one has ${polygon.length}`);
  const xs = polygon.map(p => p.x);
  const ys = polygon.map(p => p.y);
  const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  if (x1 <= x0 || y1 <= y0) throw new SceneError('a mask needs a width and a height');
  return [x0, y0, x1 - x0, y1 - y0];
}

/**
 * The mask `name` of the scene `screen` over the polygon (in the scene's pixels, its width by 480): its object, its image's
 * path, its rect and sorting row, and the entry to put in presentation.yaml (with addMask). `plateSize` is the picture it is
 * cut from (cutMask's); the entry is in the engine's pixels whatever the plate's size.
 */
export function maskEntry(screen: string, name: string, polygon: Px[], plateSize: { width: number; height: number }):
  { object: ObjectDef; media: string; rect: [number, number, number, number]; depth: number; presentationEdit: YamlEdit } {
  if (!MASK_NAME.test(name)) throw new SceneError(`a mask's name is a letter, then a-z, 0-9 and '_': not ${JSON.stringify(name)}`);
  if (!(plateSize.width > 0 && plateSize.height > 0)) throw new SceneError(`a mask is cut from a picture with a size: not ${plateSize.width}×${plateSize.height}`);
  const rect = bounds(polygon);
  const depth = rect[1] + rect[3];
  const id = maskObject(screen, name);
  const media = `art/rooms/${screen.replace('.', '/')}/mask.${name}.png`;
  const value: MaskValue = { object: id, image: media, rect, depth };
  return { object: { id, name: nameOf(screen, id), screen }, media, rect, depth, presentationEdit: { path: ['art', 'rooms', screen, 'masks'], value } };
}

/**
 * presentation.yaml (its text, or undefined without one) with maskEntry's entry added to the screen's masks, in place of
 * one for the same object; the maps on the way to it in block style (a new game's is `{}`), the rect on one line, as are
 * each strip's cell, rect and delays.
 */
export function addMask(text: string | undefined, edit: YamlEdit): string {
  if ('delete' in edit) throw new Error('addMask adds a mask');
  const value = edit.value as MaskValue;
  const doc = readYaml(text ?? '');
  const entry = doc.createNode(value) as YAMLMap;
  const oneLine = (map: unknown, keys: string[]) => {
    for (const key of keys) {
      const seq = isMap(map) ? map.get(key, true) : undefined;
      if (isSeq(seq)) seq.flow = true;
    }
  };
  oneLine(entry, ['rect']);
  const strips = entry.get('strips', true);
  if (isMap(strips)) for (const { value: strip } of strips.items) oneLine(strip, ['cell', 'rect', 'delays']);
  const masks = doc.getIn(edit.path, true);
  if (isSeq(masks)) {
    const at = masks.items.findIndex(m => isMap(m) && m.get('object') === value.object);
    if (at >= 0) masks.items[at] = entry;
    else masks.items.push(entry);
  } else {
    doc.setIn(edit.path, doc.createNode([entry]));
  }
  for (let i = 0; i < edit.path.length; i++) {
    const map = doc.getIn(edit.path.slice(0, i), true);
    if (isMap(map)) map.flow = false;
  }
  const list = doc.getIn(edit.path, true);
  if (isSeq(list)) list.flow = false;
  return doc.toString({ lineWidth: 0 });
}

/**
 * The plate's pixels inside the polygon (in the scene's pixels, `width`×480, scaled to the plate's size), as a PNG of the
 * polygon's bounds, clear outside it: `plateSize.width / width` of the plate's pixels across each scene pixel.
 */
export async function cutMask(plate: ImageBitmap, polygon: Px[], plateSize: { width: number; height: number }, width = WIDTH): Promise<Blob> {
  const [x, y, w, h] = bounds(polygon);
  const sx = plateSize.width / width;
  const sy = plateSize.height / HEIGHT;
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * sx)), Math.max(1, Math.round(h * sy)));
  const g = canvas.getContext('2d');
  if (!g) throw new Error('the browser has no 2D canvas to cut a mask on');
  g.beginPath();
  polygon.forEach((p, i) => {
    if (i === 0) g.moveTo((p.x - x) * sx, (p.y - y) * sy);
    else g.lineTo((p.x - x) * sx, (p.y - y) * sy);
  });
  g.closePath();
  g.clip();
  g.drawImage(plate, -x * sx, -y * sy, plateSize.width, plateSize.height);
  return canvas.convertToBlob({ type: 'image/png' });
}

/** The screen's masks in presentation.yaml (as parsed), leaving out any entry that isn't one. */
export function masksOf(presentation: unknown, screen: string): MaskValue[] {
  const room = (presentation as { art?: { rooms?: Record<string, { masks?: unknown }> } } | null | undefined)?.art?.rooms?.[screen];
  const masks = Array.isArray(room?.masks) ? (room.masks as unknown[]) : [];
  return masks.filter((m): m is MaskValue => {
    const v = m as Partial<MaskValue> | null;
    return typeof v === 'object' && v !== null && typeof v.object === 'string' && typeof v.image === 'string' && typeof v.depth === 'number'
      && Array.isArray(v.rect) && v.rect.length === 4 && v.rect.every(n => typeof n === 'number');
  });
}

/** A mask's name: 'rock' for `<screen>.mask_rock`, its object's id for one the editor didn't name. */
export function maskName(screen: string, object: string): string {
  const prefix = maskObject(screen, '');
  return object.startsWith(prefix) && object.length > prefix.length ? object.slice(prefix.length) : object;
}

/** presentation.yaml without the screen's mask for `object` (and without the screen's masks list once it is empty). */
export function removeMask(text: string, screen: string, object: string): string {
  const doc = readYaml(text);
  const path = ['art', 'rooms', screen, 'masks'];
  const masks = doc.getIn(path, true);
  const at = isSeq(masks) ? masks.items.findIndex(m => isMap(m) && m.get('object') === object) : -1;
  if (!isSeq(masks) || at < 0) return text;
  if (masks.items.length === 1) doc.deleteIn(path);
  else masks.items.splice(at, 1);
  return doc.toString({ lineWidth: 0 });
}
