// SPDX-License-Identifier: GPL-3.0-or-later
import type { Grey16 } from './grey16';

/**
 * Per-pixel depth (Plan 39): a scene's front map gives each pixel of the picture (640x480, or a wide scene's width by 480, Plan 43) the floor
 * row of what is drawn there, in ground distance (the floor row at the same horizontal distance from the camera, never camera depth). A figure
 * standing on a row is hidden where the picture is further forward than its row. Pure: front.ts puts the same test in a shader.
 */

/** The map's PNG holds row x 64 in 16 bits. */
export const FRONT_SCALE = 64;
/** Rows a surface must be in front of a figure before it hides it, so a figure's feet are not cut by the floor it stands on. */
export const FRONT_TOLERANCE = 2;
/** The furthest forward row a front map can hold. */
export const FRONT_MAX_ROW = 65535 / FRONT_SCALE;

/** A front map: rows of the scene's picture, top row first, at any resolution. Row 0 hides nothing. */
export interface FrontMap { width: number; height: number; rows: Float32Array }

/** Whether a surface at row `front` hides a figure standing on `row`. */
export function frontHides(front: number, row: number): boolean {
  return front > row + FRONT_TOLERANCE;
}

/** The row at scene pixel (x, y) of a scene `sceneWidth` wide, from the nearest texel; 0 off the scene. */
export function frontRowAt(map: FrontMap, x: number, y: number, sceneWidth = 640): number {
  if (!(x >= 0 && x < sceneWidth && y >= 0 && y < 480)) return 0;
  const tx = Math.min(map.width - 1, Math.floor((x * map.width) / sceneWidth));
  const ty = Math.min(map.height - 1, Math.floor((y * map.height) / 480));
  return map.rows[ty * map.width + tx] ?? 0;
}

/**
 * The row a card is tested at: on the floor its own depth row; off it (stood on something) at least the row of the surface behind its foot,
 * so what it stands on does not hide it. The foot is in scene pixels of a scene `sceneWidth` wide.
 */
export function cardFrontRow(map: FrontMap, depth: number, foot: { x: number; y: number }, onFloor: boolean, sceneWidth = 640): number {
  return onFloor ? depth : Math.max(depth, frontRowAt(map, foot.x, foot.y, sceneWidth));
}

/** A front map from its 16-bit PNG. */
export function frontFromGrey(g: Grey16): FrontMap {
  const rows = new Float32Array(g.data.length);
  for (let i = 0; i < rows.length; i++) rows[i] = g.data[i]! / FRONT_SCALE;
  return { width: g.width, height: g.height, rows };
}

/** A front map's 16-bit PNG: rows x 64, rounded and clamped to 0 to 65535 (a row that is not a number is 0). */
export function greyFromFront(map: FrontMap): Grey16 {
  const data = new Uint16Array(map.rows.length);
  for (let i = 0; i < data.length; i++) {
    const v = Math.round(map.rows[i]! * FRONT_SCALE);
    data[i] = Number.isNaN(v) ? 0 : Math.min(65535, Math.max(0, v));
  }
  return { width: map.width, height: map.height, data };
}
