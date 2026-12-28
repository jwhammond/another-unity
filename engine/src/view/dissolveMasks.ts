// SPDX-License-Identifier: GPL-3.0-or-later
/** AFU's dissolve, apart from three.js: the beam and the screen transitions hide a picture's pixels by it. */

export const DISSOLVE_LEVELS = 7;
/** A dissolve step: 0x3c ticks of the original's 291 a second. */
export const DISSOLVE_STEP_MS = Math.round((0x3c * 1000) / 291);

/** The original's masks, by row and level: a set bit hides that pixel of a 4x4 block (graphics.cpp kDissolveMasks). */
export const DISSOLVE_MASKS: readonly (readonly number[])[] = [
  [0xffff, 0xfbef, 0xdf6b, 0x3869, 0x8142, 0x0410, 0x0000],
  [0xffff, 0xfd7f, 0xbf6d, 0xc169, 0x1824, 0x0280, 0x0000],
  [0xffff, 0xfebf, 0xb6fd, 0x9683, 0x2418, 0x0140, 0x0000],
  [0xffff, 0xf7df, 0xd6fb, 0x961c, 0x4281, 0x0820, 0x0000],
];

/** Whether a pixel is hidden: `px`, `py` in the original's picture, `row` the block's random row (0 to 3), `level` 0 (all hidden) to 6 (none). */
export function dissolveHides(px: number, py: number, row: number, level: number): boolean {
  if (level < 0) return false;
  const mask = DISSOLVE_MASKS[row]![Math.min(level, DISSOLVE_LEVELS - 1)]!;
  return (mask & (1 << ((py & 3) * 4 + (px & 3)))) !== 0;
}
