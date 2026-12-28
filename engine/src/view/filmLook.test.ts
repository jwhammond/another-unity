// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { applyFilm, filmFrame, filmHash, filmValue, vignette, vignetteGrid, type FilmFrame, type Pixels } from './filmLook';

const solid = (r: number, g: number, b: number, a = 255): Pixels => {
  const data = new Uint8ClampedArray(640 * 480 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, a], i);
  return { data, width: 640, height: 480 };
};
const at = (p: Pixels, x: number, y: number): number[] => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
const still: FilmFrame = { f: 0, flicker: 1, scratch: -1, dust: [] };
/** The first time, a film frame at a time, whose frame passes. */
const timeWhere = (pass: (fr: FilmFrame) => boolean): number => {
  for (let f = 0; f < 10000; f++) { const t = (f + 0.5) / 24; if (pass(filmFrame(t))) return t; }
  throw new Error('no such film frame');
};

describe('filmHash', () => {
  it('hashes with 32-bit arithmetic, the same for the same inputs', () => {
    expect(filmHash(1, 2, 3)).toBe(filmHash(1, 2, 3));
    expect(filmHash(2 ** 31, 2 ** 31, 2 ** 31)).toBeGreaterThanOrEqual(0);
    expect(filmHash(2 ** 31, 2 ** 31, 2 ** 31)).toBeLessThan(1);
  });
  it('wraps each multiply at 32 bits, as GLSL uint does', () => {
    const M = 1n << 32n;
    const wrapped = (a: bigint, b: bigint, c: bigint): number => {
      let h = (a * 374761393n + b * 668265263n + c * 2147483647n) % M;
      h = ((h ^ (h >> 13n)) * 1274126177n) % M;
      return Number(h ^ (h >> 16n)) / 4294967296;
    };
    for (const [a, b, c] of [[1, 2, 3], [639, 479, 100000], [12345, 67, 89]] as const) {
      expect(filmHash(a, b, c)).toBe(wrapped(BigInt(a), BigInt(b), BigInt(c)));
    }
  });
});

describe('filmFrame', () => {
  it('numbers frames at 24 a second and flickers about 1', () => {
    const fr = filmFrame(2.51);
    expect(fr.f).toBe(60);
    expect(fr.flicker).toBeCloseTo(1 + (filmHash(60, 1, 3) - 0.5) * 0.09 + Math.sin(7.3 * 2.51) * 0.02);
  });
  it('scratches about a third of the 4-frame groups, the whole group in the same column', () => {
    const groups = Array.from({ length: 1000 }, (_, g) => filmFrame((g * 4 + 1) / 24).scratch);
    const share = groups.filter(x => x >= 0).length / 1000;
    expect(share).toBeGreaterThan(0.3); expect(share).toBeLessThan(0.4);
    expect(filmFrame(8.5 / 24).scratch).toBe(filmFrame(11.5 / 24).scratch);
  });
  it('places up to three flecks of dust, the middle one a pixel wider', () => {
    const fr = filmFrame(timeWhere(f => f.dust.length === 3));
    expect(fr.dust.map(d => d.w)).toEqual([2, 3, 2]);
    expect(fr.dust[1]).toEqual({ x: Math.floor(filmHash(fr.f, 1, 22) * 640), y: Math.floor(filmHash(fr.f, 1, 23) * 480), w: 3 });
  });
});

describe('vignette', () => {
  it('darkens the corners', () => { expect(vignette(0, 0)).toBeCloseTo(0.35); expect(vignette(320, 240)).toBeCloseTo(1); });
  it('is worked out once into a grid that holds the formula exactly, every pixel', () => {
    const grid = vignetteGrid();
    expect(grid.length).toBe(640 * 480);
    expect(vignetteGrid()).toBe(grid);
    for (const [x, y] of [[0, 0], [320, 240], [639, 479], [17, 401], [600, 3]] as const) expect(grid[y * 640 + x]).toBe(vignette(x, y));
    let differ = 0;
    for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) if (grid[y * 640 + x] !== vignette(x, y)) differ++;
    expect(differ).toBe(0);
  });
});

describe('filmValue', () => {
  const graded = (v: number, x: number, y: number) => 255 * Math.pow(v / 255, 1.12) * 1.06 * vignette(x, y) + (filmHash(x, y, 0) - 0.5) * 26;
  const clamp = (v: number) => Math.min(255, Math.max(0, v));
  it('grades one pixel as the Proton demo does', () => {
    expect(filmValue(128, 320, 240, still)).toBeCloseTo(clamp(graded(128, 320, 240)));
  });
  it('clamps to a byte', () => {
    expect(filmValue(255, 320, 240, { ...still, flicker: 2 })).toBe(255);
    expect(filmValue(0, 0, 0, still)).toBeGreaterThanOrEqual(0);
  });
  it('lifts the scratch column where the scratch covers it, and leaves it broken elsewhere', () => {
    const scratched = { ...still, scratch: 320 };
    const rows = Array.from({ length: 60 }, (_, k) => k * 8);
    const covered = rows.filter(y => filmHash(y >> 3, 0, 9) < 0.8), gaps = rows.filter(y => filmHash(y >> 3, 0, 9) >= 0.8);
    expect(covered.length).toBeGreaterThan(0); expect(gaps.length).toBeGreaterThan(0);
    for (const y of covered) expect(filmValue(128, 320, y, scratched)).toBeCloseTo(clamp(graded(128, 320, y) * 0.5 + 120));
    for (const y of gaps) expect(filmValue(128, 320, y, scratched)).toBe(filmValue(128, 320, y, still));
    expect(filmValue(128, 321, covered[0]!, scratched)).toBe(filmValue(128, 321, covered[0]!, still));
  });
});

describe('applyFilm', () => {
  it('turns colour grey', () => {
    const p = solid(0x33, 0x66, 0xcc);
    applyFilm(p, 1);
    let coloured = 0;
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i] !== p.data[i + 1] || p.data[i] !== p.data[i + 2]) coloured++;
    expect(coloured).toBe(0);
  });
  it('grades each pixel from its luma and keeps alpha', () => {
    const p = solid(0x33, 0x66, 0xcc, 77);
    const t = timeWhere(f => f.dust.length === 0);
    applyFilm(p, t);
    const luma = 0.3 * 0x33 + 0.59 * 0x66 + 0.11 * 0xcc;
    for (const [x, y] of [[0, 0], [320, 240], [639, 479], [17, 401]] as const) {
      const v = new Uint8ClampedArray([filmValue(luma, x, y, filmFrame(t))])[0];
      expect(at(p, x, y)).toEqual([v, v, v, 77]);
    }
  });
  it('grades every pixel bit for bit as the formula does', () => {
    const p = solid(0x33, 0x66, 0xcc);
    const t = timeWhere(f => f.dust.length === 0 && f.scratch === -1);
    applyFilm(p, t);
    const fr = filmFrame(t), luma = 0.3 * 0x33 + 0.59 * 0x66 + 0.11 * 0xcc;
    const byFormula = new Uint8ClampedArray(1);
    let differ = 0;
    for (let y = 0; y < 480; y++) {
      for (let x = 0; x < 640; x++) {
        byFormula[0] = Math.min(255, Math.max(0, 255 * Math.pow(luma / 255, 1.12) * 1.06 * fr.flicker * vignette(x, y) + (filmHash(x, y, fr.f) - 0.5) * 26));
        if (p.data[(y * 640 + x) * 4] !== byFormula[0]) differ++;
      }
    }
    expect(differ).toBe(0);
  });
  it('draws dust last, clipped at the picture’s edge', () => {
    // Film frame 1370 has a 3-wide fleck at (638, 341), so one of its pixels falls past the right edge.
    const t = 1370.5 / 24;
    expect(filmFrame(t).dust).toContainEqual({ x: 638, y: 341, w: 3 });
    const p = solid(255, 255, 255);
    applyFilm(p, t);
    for (const d of filmFrame(t).dust) {
      for (let y = d.y; y < Math.min(480, d.y + 2); y++) {
        for (let x = d.x; x < Math.min(640, d.x + d.w); x++) expect(at(p, x, y)).toEqual([20, 20, 20, 255]);
      }
    }
    expect(at(p, 0, 342)[0]).not.toBe(20); // unclipped, the third pixel would wrap onto the next row
  });
});
