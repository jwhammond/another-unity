// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where a door's frames differ from the closed plate. Measured on the renders before any look is applied: a finished
 * picture's dither flips on the renderer's noise all over the plate, so it would put the whole room in the crop.
 */
import { blank, type Rgba } from '@another-unity/characters/pack';

/** x, y, w, h in plate px. */
export type CropRect = [number, number, number, number];

/** How much a pixel must change (|Δr| + |Δg| + |Δb|) to be part of the door, above the renderer's noise. */
export const DOOR_THRESHOLD = 40;
/** How far (scene px) the crop reaches past the pixels that change. */
export const DOOR_MARGIN = 2;

/**
 * The rect round every pixel where any frame differs from the closed plate by more than DOOR_THRESHOLD, grown by
 * DOOR_MARGIN scene px, widened outward to multiples of `align` (plate px per scene pixel, so the crop is whole scene
 * pixels: callers pass max(1, round(plate height / 480))) and clamped to the picture. Null when no pixel changes.
 */
export function doorCrop(closed: Rgba, frames: Rgba[], align: number): CropRect | null {
  if (!Number.isInteger(align) || align < 1) throw new Error(`align ${align} is not a whole number of plate px`);
  const { width: w, height: h, data: shut } = closed;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (const frame of frames) {
    if (frame.width !== w || frame.height !== h) throw new Error(`a door frame is ${frame.width}×${frame.height}, the plate is ${w}×${h}`);
    const open = frame.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (Math.abs(open[i]! - shut[i]!) + Math.abs(open[i + 1]! - shut[i + 1]!) + Math.abs(open[i + 2]! - shut[i + 2]!) <= DOOR_THRESHOLD) continue;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  // (with nothing changed the bounds are inside out, and would give a negative size)
  if (x1 < 0) return null;
  const margin = DOOR_MARGIN * align;
  const left = Math.max(0, Math.floor((x0 - margin) / align) * align);
  const top = Math.max(0, Math.floor((y0 - margin) / align) * align);
  const right = Math.min(w, Math.ceil((x1 + 1 + margin) / align) * align);
  const bottom = Math.min(h, Math.ceil((y1 + 1 + margin) / align) * align);
  return [left, top, right - left, bottom - top];
}

/** The rect's pixels as a picture of their own. */
export function cropImage(img: Rgba, rect: CropRect): Rgba {
  const [x, y, w, h] = rect;
  const whole = rect.every(Number.isInteger);
  if (!whole || x < 0 || y < 0 || w < 1 || h < 1 || x + w > img.width || y + h > img.height) {
    throw new Error(`the crop ${x}, ${y}, ${w}×${h} is not on the ${img.width}×${img.height} picture`);
  }
  const out = blank(w, h);
  for (let row = 0; row < h; row++) out.data.set(img.data.subarray(((y + row) * img.width + x) * 4, ((y + row) * img.width + x + w) * 4), row * w * 4);
  return out;
}
