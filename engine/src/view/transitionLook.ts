// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The screen transitions' look: where a transition is at a moment, and the picture that makes of the room left and the room entered. Pure, so
 * the editor's preview runs it on the CPU and the stage's shader is written from the same numbers. Like the film look it works in the 640×480
 * grid on sRGB values, and its randomness is filmHash alone, never the sim's rng.
 */
import type { TransitionKind } from '../content/types';
import { DISSOLVE_LEVELS, DISSOLVE_STEP_MS, dissolveHides } from './dissolveMasks';
import { filmHash, type Pixels } from './filmLook';

export const FADE_OUT_MS = 500;
export const FADE_IN_MS = 500;
export const DISSOLVE_MS = (DISSOLVE_LEVELS - 1) * DISSOLVE_STEP_MS;
export const DOOR_CLOSE_MS = 600;
export const DOOR_HOLD_MS = 200;
export const DOOR_OPEN_MS = 600;

export interface TransitionLook {
  kind: TransitionKind;
  /** `out` leaves the room, `wait` holds until the new one is on show, `in` brings it up. */
  phase: 'out' | 'wait' | 'in' | 'done';
  show: 'from' | 'to';
  /** 0 (none) to 1 (black). */
  dim: number;
  /** AFU's level, 0 (all of `to` hidden) to 6 (all shown); −1 for the other kinds. */
  dissolve: number;
  /** 0 open to 1 shut. */
  doors: number;
}

const GRID_W = 640, GRID_H = 480;
const BLOCKS_W = GRID_W / 4, BLOCKS_H = GRID_H / 4;
const BRIGHTNESS_LEVELS = 16;
const MASK_ROWS = 4;
/** Each kind's lengths before and after the new room comes on show. */
export const TRANSITION_LENGTHS: Readonly<Record<TransitionKind, { readonly out: number; readonly in: number }>> = {
  cut: { out: 0, in: 0 },
  fade: { out: FADE_OUT_MS, in: FADE_IN_MS },
  dissolve: { out: 0, in: DISSOLVE_MS },
  doors: { out: DOOR_CLOSE_MS + DOOR_HOLD_MS, in: DOOR_OPEN_MS },
};
/** Without a door picture: flat panels with a dark edge, `DOOR_EDGE_W` grid pixels wide, where they meet. */
export const DOOR_PANEL_RGB: readonly number[] = [0x2a, 0x2a, 0x2e, 255];
export const DOOR_EDGE_RGB: readonly number[] = [0x11, 0x11, 0x11, 255];
export const DOOR_EDGE_W = 4;

/** `x` in AFU's 17 brightness levels, 0 to 1. */
export function fadeLevel(x: number): number {
  return Math.min(1, Math.max(0, Math.floor(x * BRIGHTNESS_LEVELS) / BRIGHTNESS_LEVELS));
}

const smoothstep = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** Where a transition is `ms` after the screen changed. `readyMs` is when the new room came on show, null until it has. */
export function transitionLook(kind: TransitionKind, ms: number, readyMs: number | null): TransitionLook {
  const len = TRANSITION_LENGTHS[kind];
  const start = readyMs === null ? null : Math.max(len.out, readyMs);
  const t = start === null ? -1 : ms - start;
  const phase = kind === 'cut' || (t >= 0 && t >= len.in) ? 'done' : t >= 0 ? 'in' : ms < len.out ? 'out' : 'wait';
  const look: TransitionLook = { kind, phase, show: phase === 'in' || phase === 'done' ? 'to' : 'from', dim: 0, dissolve: -1, doors: 0 };
  if (kind === 'fade' && phase !== 'done') {
    look.dim = 1 - fadeLevel(phase === 'in' ? t / FADE_IN_MS : 1 - ms / FADE_OUT_MS);
  } else if (kind === 'dissolve') {
    const step = phase === 'done' ? DISSOLVE_LEVELS - 1 : Math.floor(Math.max(0, t) / DISSOLVE_STEP_MS);
    look.dissolve = Math.min(DISSOLVE_LEVELS - 1, step);
  } else if (kind === 'doors' && phase !== 'done') {
    look.doors = phase === 'in' ? 1 - smoothstep(t / DOOR_OPEN_MS) : smoothstep(ms / DOOR_CLOSE_MS);
  }
  return look;
}

/** The mask row (0 to 3) of each 4×4 block of the grid at one level, 160 to a line: picked afresh at every level, as AFU's blit does. */
export function dissolveRows(seed: number, level: number): Uint8Array {
  const rows = new Uint8Array(BLOCKS_W * BLOCKS_H);
  for (let i = 0; i < rows.length; i++) rows[i] = Math.floor(filmHash(i, level, seed) * MASK_ROWS);
  return rows;
}

/** The pixel of `p` under a grid point. */
const sample = (p: Pixels, gx: number, gy: number): number =>
  (Math.floor(gy * p.height / GRID_H) * p.width + Math.floor(gx * p.width / GRID_W)) * 4;

/** How far each door reaches from its side at `doors` (0 open to 1 shut), in whole grid pixels: one width for both, so they mirror. */
export function doorWidth(doors: number): number {
  return Math.round(doors * GRID_W / 2);
}

/**
 * Draws one moment of a transition into `out`: the room on show (or both, dissolving), dimmed, with the doors over it. `panel` is the doors'
 * picture, its left half on the left door and its right half on the right one, laid over the room by its alpha.
 */
export function composeTransition(look: TransitionLook, from: Pixels, to: Pixels, rows: Uint8Array, out: Pixels, panel?: Pixels): void {
  const { data, width, height } = out;
  const shown = look.show === 'to' ? to : from;
  const bright = 1 - look.dim;
  const door = doorWidth(look.doors);
  for (let y = 0, i = 0; y < height; y++) {
    const gy = Math.floor(y * GRID_H / height);
    for (let x = 0; x < width; x++, i += 4) {
      const gx = Math.floor(x * GRID_W / width);
      let src = shown;
      if (look.dissolve >= 0) {
        const row = rows[(gy >> 2) * BLOCKS_W + (gx >> 2)]!;
        src = dissolveHides(gx, gy, row, look.dissolve) ? from : to;
      }
      const at = sample(src, gx, gy);
      let r = src.data[at]! * bright, g = src.data[at + 1]! * bright, b = src.data[at + 2]! * bright, a = src.data[at + 3]!;
      const left = gx < door;
      if (left || gx >= GRID_W - door) {
        // How far the pixel is behind its door's leading edge, from 0.
        const behind = left ? door - 1 - gx : gx - (GRID_W - door);
        let p: ArrayLike<number> = behind < DOOR_EDGE_W ? DOOR_EDGE_RGB : DOOR_PANEL_RGB, o = 0;
        if (panel) {
          p = panel.data;
          o = sample(panel, left ? GRID_W / 2 - 1 - behind : GRID_W / 2 + behind, gy);
        }
        const k = p[o + 3]! / 255;
        r += (p[o]! - r) * k; g += (p[o + 1]! - g) * k; b += (p[o + 2]! - b) * k;
        a = p[o + 3]! + a * (1 - k);
      }
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
}
