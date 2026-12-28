// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A room bundle's doors in the scene (Plan 42): each door is a mask cut from the plate where the door stands shut, with
 * its opening as the mask's animation 1, a strip of the bundle's frames side by side (in rows, where one row would be
 * too wide). The exit through the door plays that animation to its end before the team goes (hotspotRules' `door`).
 */
import type { ObjectDef } from '@another-unity/engine';
import type { MaskValue } from './mask';
import type { DoorImport } from './roomImport';

type Rect = [number, number, number, number];

/** Milliseconds each of a door's opening frames shows. */
export const DOOR_DELAY = 80;

/** The animation a door's mask plays as it opens. */
const OPENING = '1';

/**
 * A strip's image is at most this wide and high: the engine uploads it as one texture, and every phone this game runs
 * on takes 4096 (the engine's SPRITE_SHEET_MAX).
 */
export const STRIP_MAX = 4096;

/**
 * The cells to a row of a strip of `frames` cells, each `cell` ([w, h]) in size: as many as fit in STRIP_MAX, the rest
 * wrapping onto rows below, the first at the top left (the engine reads the cells row by row). Throws for a cell, or
 * rows of them, past STRIP_MAX.
 */
export function stripColumns(cell: [number, number], frames: number): number {
  const [width, height] = cell;
  if (width > STRIP_MAX || height > STRIP_MAX) throw new Error(`a door's frames are ${width}×${height}: a strip's cell is at most ${STRIP_MAX}×${STRIP_MAX}`);
  const columns = Math.max(1, Math.min(frames, Math.floor(STRIP_MAX / width)));
  const rows = Math.ceil(frames / columns);
  if (rows * height > STRIP_MAX) throw new Error(`a door's ${frames} frames of ${width}×${height} are ${rows} rows of ${columns}: a strip is at most ${STRIP_MAX}×${STRIP_MAX}`);
  return columns;
}

/**
 * The door's files and its mask in the scene `scene`: the plate cut where the door stands (`still`, the mask's image),
 * the opening's frames side by side (`strip`), the mask's object and its presentation.yaml entry. The entry's depth is
 * the door's bottom row (y1): the engine draws the mask in depth order by it, in front of a character standing above it.
 * The strip's cell is the door's size in plate pixels, the frames' own; a strip too wide for one row (stripColumns) says
 * its cells to a row. Throws for a door whose strip doesn't fit (stripColumns).
 */
export function doorFiles(scene: string, door: DoorImport): { still: string; strip: string; object: ObjectDef; mask: MaskValue } {
  const folder = `art/rooms/${scene.replace('.', '/')}`;
  const still = `${folder}/door.${door.id}.png`;
  const strip = `${folder}/door.${door.id}.1.png`;
  const [x0, y0, x1, y1] = door.rect;
  const rect: Rect = [x0, y0, x1 - x0, y1 - y0];
  const frames = door.frames.length;
  const cell: [number, number] = [door.plateRect[2], door.plateRect[3]];
  const columns = stripColumns(cell, frames);
  const mask: MaskValue = {
    object: door.mask,
    image: still,
    rect,
    depth: y1,
    anim: 0,
    strips: {
      [OPENING]: { image: strip, frames, ...(columns < frames ? { columns } : {}), cell, rect: [...rect], delays: Array.from({ length: frames }, () => DOOR_DELAY), loop: false },
    },
  };
  return { still, strip, object: { id: door.mask, name: `Door ${door.id}`, screen: scene }, mask };
}

/**
 * The frames (PNGs) side by side in one PNG, the first at the top left: a mask strip's cells, in rows of stripColumns'
 * cells (one row where they fit). Each frame is `cell` ([w, h], the door's size in plate pixels); one of another size is
 * refused, as the strip's cells would be misplaced, as is a strip that doesn't fit (stripColumns).
 */
export async function stripImage(frames: Blob[], cell: [number, number]): Promise<Blob> {
  if (frames.length === 0) throw new Error('a door opens over at least one frame');
  const [width, height] = cell;
  const columns = stripColumns(cell, frames.length);
  const bitmaps = await Promise.all(frames.map(f => createImageBitmap(f)));
  try {
    const odd = bitmaps.findIndex(b => b.width !== width || b.height !== height);
    if (odd >= 0) throw new Error(`door frame ${odd + 1} is ${bitmaps[odd]!.width}×${bitmaps[odd]!.height}: the door is ${width}×${height}`);
    const canvas = new OffscreenCanvas(width * columns, height * Math.ceil(bitmaps.length / columns));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('the browser has no 2D canvas to lay out a door\'s frames on');
    bitmaps.forEach((b, i) => g.drawImage(b, (i % columns) * width, Math.floor(i / columns) * height));
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    for (const b of bitmaps) b.close();
  }
}

/** The scene's masks that are doors: those that open, with an animation 1. */
export const doorMasks = (masks: MaskValue[]): MaskValue[] => masks.filter(m => m.strips?.[OPENING] !== undefined);

/** The share of rect `a`'s area (x0, y0, x1, y1) that rect `b` covers. */
function covered(a: Rect, b: Rect): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  const area = (a[2] - a[0]) * (a[3] - a[1]);
  return w > 0 && h > 0 && area > 0 ? (w * h) / area : 0;
}

/**
 * The door an exit with the box `rect` (x0, y0, x1, y1) goes through: of the masks that open (with an animation 1), the
 * one the box covers most, if it covers at least half of it; else null.
 */
export function defaultDoor(rect: Rect, masks: MaskValue[]): string | null {
  let best: { object: string; share: number } | null = null;
  for (const m of doorMasks(masks)) {
    const [x, y, w, h] = m.rect;
    const share = covered([x, y, x + w, y + h], rect);
    if (share >= 0.5 && (!best || share > best.share)) best = { object: m.object, share };
  }
  return best?.object ?? null;
}
