// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A walkable scene's width from its picture's shape (Plan 43): pure, so the front map and the checks read it without the
 * import module, which reaches the editor's server.
 */
import { MAX_SCENE_WIDTH } from '@another-unity/engine';

/** A picture's scene width, unclamped: its shape at the scene's 480 rows. */
export const shapeWidth = (picture: { width: number; height: number }) => Math.round((480 * picture.width) / picture.height);

/**
 * The width of the scene a picture paints, in the engine's pixels: as wide as its shape at 480 rows, but never narrower
 * than the view's 640 or wider than MAX_SCENE_WIDTH.
 */
export function sceneWidthOf(picture: { width: number; height: number }): number {
  return Math.max(640, Math.min(MAX_SCENE_WIDTH, shapeWidth(picture)));
}

/**
 * The left edge, in scene pixels, of the game's 640 view a canvas scrolled `scrollLeft` of the `maxScroll` it can is showing: the scroll
 * from one end to the other is the view from the scene's left edge to its last 640 columns. The left edge with nothing to scroll.
 */
export function viewLeft(scrollLeft: number, maxScroll: number, width: number): number {
  if (maxScroll <= 0 || width <= 640) return 0;
  return Math.round(Math.min(1, Math.max(0, scrollLeft / maxScroll)) * (width - 640));
}
