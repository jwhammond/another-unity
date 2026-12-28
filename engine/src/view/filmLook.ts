// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The film filter's look: grey with a little crush, gate flicker, grain, a vignette, and now and then a scratch or a fleck of dust. Pure, so the
 * editor's preview runs it on the CPU and the stage's shader is written from the same numbers. All of it is worked out in the 640×480 grid, on
 * sRGB values from 0 to 255; its randomness is filmHash alone, never the sim's rng.
 */

/** A picture's RGBA pixels, top row first. */
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

export const FILM = {
  lumaR: 0.3, lumaG: 0.59, lumaB: 0.11,
  crushPower: 1.12, crushGain: 1.06,
  fps: 24,
  flicker: 0.09, wobble: 0.02, wobbleRate: 7.3,
  vignetteFloor: 0.35, vignetteDepth: 0.45, vignetteAspect: 0.8, vignettePower: 1.3,
  grain: 26,
  scratchChance: 0.35, scratchCover: 0.8, scratchGain: 0.5, scratchLift: 120,
  dustChance: 0.3, dustValue: 20,
} as const;

const GRID_W = 640, GRID_H = 480;
const DUST_FLECKS = 3, DUST_H = 2;

/** A number in [0, 1) from up to three whole numbers. Every multiply and add wraps at 32 bits, so GLSL's `uint` gives the same. */
export function filmHash(a: number, b: number, c = 0): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** What every pixel of one moment shares. */
export interface FilmFrame {
  /** The film frame, 24 a second. */
  f: number;
  /** The gate's flicker, a gain about 1. */
  flicker: number;
  /** The scratch's column, −1 for none. It stays for a group of four frames. */
  scratch: number;
  /** This frame's flecks of dust: their top left corner and width, two pixels high. */
  dust: { x: number; y: number; w: number }[];
}

export function filmFrame(t: number): FilmFrame {
  const f = Math.floor(t * FILM.fps);
  const flicker = 1 + (filmHash(f, 1, 3) - 0.5) * FILM.flicker + Math.sin(t * FILM.wobbleRate) * FILM.wobble;
  const scratch = filmHash(f >> 2, 5, 1) < FILM.scratchChance ? Math.floor(filmHash(f >> 2, 6, 2) * GRID_W) : -1;
  const dust: FilmFrame['dust'] = [];
  for (let k = 0; k < DUST_FLECKS; k++) {
    if (filmHash(f, k, 21) >= FILM.dustChance) continue;
    dust.push({ x: Math.floor(filmHash(f, k, 22) * GRID_W), y: Math.floor(filmHash(f, k, 23) * GRID_H), w: 2 + (k & 1) });
  }
  return { f, flicker, scratch, dust };
}

/** How bright the picture stays at a grid pixel: 1 in the middle, less towards the corners. */
export function vignette(x: number, y: number): number {
  const dx = (x - GRID_W / 2) / (GRID_W / 2), dy = (y - GRID_H / 2) / (GRID_H / 2);
  return Math.max(FILM.vignetteFloor, 1 - FILM.vignetteDepth * Math.pow(dx * dx * FILM.vignetteAspect + dy * dy, FILM.vignettePower));
}

let grid: Float64Array | null = null;

/**
 * vignette at every grid pixel, row by row, worked out on first use and kept: the editor films its preview 24 times a second, and a power
 * per pixel per frame keeps it busy. Doubles, so each is exactly the formula's.
 */
export function vignetteGrid(): Float64Array {
  if (grid === null) {
    grid = new Float64Array(GRID_W * GRID_H);
    for (let y = 0, i = 0; y < GRID_H; y++) for (let x = 0; x < GRID_W; x++, i++) grid[i] = vignette(x, y);
  }
  return grid;
}

/** One grid pixel's grey, from 0 to 255, given its luma `v`: the scratch included, the dust not. */
export function filmValue(v: number, x: number, y: number, frame: FilmFrame): number {
  return grade(v, x, y, frame, vignette(x, y));
}

/** filmValue with the pixel's vignette `vig` given. */
function grade(v: number, x: number, y: number, frame: FilmFrame, vig: number): number {
  let out = 255 * Math.pow(v / 255, FILM.crushPower) * FILM.crushGain;
  out = out * frame.flicker * vig + (filmHash(x, y, frame.f) - 0.5) * FILM.grain;
  if (x === frame.scratch && filmHash(y >> 3, frame.f, 9) < FILM.scratchCover) out = out * FILM.scratchGain + FILM.scratchLift;
  return Math.min(255, Math.max(0, out));
}

/** Films the 640×480 picture in place, as it looks `t` seconds in: grey, alpha kept, the dust drawn last. */
export function applyFilm(px: Pixels, t: number): void {
  const { data, width, height } = px;
  const frame = filmFrame(t);
  const grey = (i: number, v: number): void => { data[i] = data[i + 1] = data[i + 2] = v; };
  const vig = width === GRID_W && height === GRID_H ? vignetteGrid() : null;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const luma = data[i]! * FILM.lumaR + data[i + 1]! * FILM.lumaG + data[i + 2]! * FILM.lumaB;
      grey(i, grade(luma, x, y, frame, vig ? vig[i >> 2]! : vignette(x, y)));
    }
  }
  for (const d of frame.dust) {
    for (let y = d.y; y < Math.min(height, d.y + DUST_H); y++) {
      for (let x = d.x; x < Math.min(width, d.x + d.w); x++) grey((y * width + x) * 4, FILM.dustValue);
    }
  }
}
