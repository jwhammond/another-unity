// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { dissolveHides, DISSOLVE_STEP_MS } from './dissolveMasks';
import { filmHash, type Pixels } from './filmLook';
import {
  composeTransition, DISSOLVE_MS, DOOR_CLOSE_MS, DOOR_HOLD_MS, DOOR_OPEN_MS, FADE_IN_MS, FADE_OUT_MS,
  dissolveRows, fadeLevel, transitionLook, type TransitionLook,
} from './transitionLook';

type Rgb = [number, number, number];
const solid = ([r, g, b]: Rgb, width = 640, height = 480): Pixels => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
  return { data, width, height };
};
const at = (p: Pixels, x: number, y: number): number[] => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
const BLACK: Rgb = [0, 0, 0], WHITE: Rgb = [255, 255, 255];
const PANEL = [0x2a, 0x2a, 0x2e], EDGE = [0x11, 0x11, 0x11];
const noRows = new Uint8Array(160 * 120);
const look = (over: Partial<TransitionLook>): TransitionLook => ({ kind: 'doors', phase: 'in', show: 'to', dim: 0, dissolve: -1, doors: 0, ...over });

describe('timings', () => {
  it('are the plan’s', () => {
    expect([FADE_OUT_MS, FADE_IN_MS, DISSOLVE_MS, DOOR_CLOSE_MS, DOOR_HOLD_MS, DOOR_OPEN_MS]).toEqual([500, 500, 6 * DISSOLVE_STEP_MS, 600, 200, 600]);
  });
});

describe('dissolve', () => {
  it('hides fewer pixels at each level of AFU\'s dissolve, on every mask row', () => {
    for (let row = 0; row < 4; row++) {
      const hidden = [0, 1, 2, 3, 4, 5, 6].map(level => {
        let n = 0;
        for (let p = 0; p < 16; p++) if (dissolveHides(p & 3, p >> 2, row, level)) n++;
        return n;
      });
      expect(hidden).toEqual([16, 14, 12, 7, 4, 2, 0]);
    }
  });
  it('steps the dissolve a level every 206 ms once the new room is on show', () => {
    expect([0, 205, 206, 3 * 206, 6 * 206].map(ms => transitionLook('dissolve', ms, 0).dissolve)).toEqual([0, 0, 1, 3, 6]);
    expect(transitionLook('dissolve', 6 * 206, 0).phase).toBe('done');
    expect(transitionLook('dissolve', 400, null)).toMatchObject({ phase: 'wait', show: 'from', dissolve: 0 });
    expect(transitionLook('dissolve', 600, 400).dissolve).toBe(0);
  });
  it('picks the same rows for the same seed and level, and new rows at the next level', () => {
    expect(dissolveRows(7, 2)).toHaveLength(160 * 120);
    expect(dissolveRows(7, 2)).toEqual(dissolveRows(7, 2));
    expect(dissolveRows(7, 3)).not.toEqual(dissolveRows(7, 2));
    expect(dissolveRows(8, 2)).not.toEqual(dissolveRows(7, 2));
    expect(new Set(dissolveRows(7, 2))).toEqual(new Set([0, 1, 2, 3]));
  });
  it('hashes each block\'s row from its index, the level and the seed', () => {
    const rows = dissolveRows(7, 2);
    for (const i of [0, 1, 161, 19199]) expect(rows[i]).toBe(Math.floor(filmHash(i, 2, 7) * 4));
  });
});

describe('fade', () => {
  it('fades down in 17 levels, waits black for the room, and fades up', () => {
    expect(transitionLook('fade', 250, null)).toMatchObject({ phase: 'out', show: 'from', dim: 0.5, dissolve: -1, doors: 0 });
    expect(transitionLook('fade', 900, null)).toMatchObject({ phase: 'wait', dim: 1 });
    expect(transitionLook('fade', 1150, 900)).toMatchObject({ phase: 'in', show: 'to', dim: 0.5 });
    expect(transitionLook('fade', 1400, 900)).toMatchObject({ phase: 'done', dim: 0 });
    expect(fadeLevel(0.99)).toBe(15 / 16);
    expect([fadeLevel(-1), fadeLevel(2)]).toEqual([0, 1]);
  });
  it('does not start the way up before the way down is done', () => {
    expect(transitionLook('fade', 400, 0)).toMatchObject({ phase: 'out', show: 'from' });
    expect(transitionLook('fade', 500, 0)).toMatchObject({ phase: 'in', show: 'to', dim: 1 });
  });
});

describe('doors and cut', () => {
  it('closes the doors, holds them shut until the room is in, and opens them on it', () => {   // Review Focus 2
    expect(transitionLook('doors', 300, null).doors).toBeCloseTo(0.5);
    expect(transitionLook('doors', 700, 100)).toMatchObject({ phase: 'out', doors: 1 });   // shut, holding
    expect(transitionLook('doors', 900, null)).toMatchObject({ phase: 'wait', doors: 1 });
    expect(transitionLook('doors', 1500, 1500)).toMatchObject({ phase: 'in', show: 'to', doors: 1 });
    expect(transitionLook('doors', 1800, 1500).doors).toBeCloseTo(0.5);
    expect(transitionLook('doors', 2100, 1500)).toMatchObject({ phase: 'done', doors: 0 });
  });
  it('is done at once for a cut', () => { expect(transitionLook('cut', 0, null)).toMatchObject({ phase: 'done', show: 'to', dim: 0, dissolve: -1, doors: 0 }); });
});

describe('composeTransition', () => {
  it('composes a mid-way dissolve: each pixel from the new picture where its mask row leaves it', () => {
    const out = solid([9, 9, 9]);
    composeTransition(look({ kind: 'dissolve', dissolve: 3 }), solid(BLACK), solid(WHITE), noRows, out);
    let wrong = 0;
    for (let py = 0; py < 480; py++) {
      for (let px = 0; px < 640; px++) {
        const white = !(0x3869 & (1 << ((py & 3) * 4 + (px & 3))));
        if (at(out, px, py)[0] !== (white ? 255 : 0)) wrong++;
      }
    }
    expect(wrong).toBe(0);
  });
  it('takes each 4×4 block’s own mask row, in the 640×480 grid whatever the output’s size', () => {
    const rows = new Uint8Array(160 * 120);
    rows[160 + 1] = 2; // the block at grid (4..7, 4..7)
    const out = solid(BLACK, 1280, 960);
    composeTransition(look({ kind: 'dissolve', dissolve: 3 }), solid(BLACK), solid(WHITE), rows, out);
    for (const [x, y] of [[8, 8], [9, 9], [12, 10], [15, 15], [0, 0]] as const) {
      const gx = x >> 1, gy = y >> 1;
      const row = gx >> 2 === 1 && gy >> 2 === 1 ? 2 : 0;
      expect(at(out, x, y)[0]).toBe(dissolveHides(gx, gy, row, 3) ? 0 : 255);
    }
  });
  it('dims the picture on show', () => {
    const out = solid(BLACK);
    composeTransition(look({ kind: 'fade', dim: 0.5 }), solid(BLACK), solid([200, 100, 50]), noRows, out);
    expect(at(out, 320, 240)).toEqual([100, 50, 25]);
    expect(out.data[3]).toBe(255);
    composeTransition(look({ kind: 'fade', show: 'from', dim: 1 }), solid(WHITE), solid(WHITE), noRows, out);
    expect(at(out, 0, 0)).toEqual(BLACK);
  });
  it('slides the doors in, with plain panels without a picture', () => {
    const out = solid(BLACK);
    composeTransition(look({ show: 'from', doors: 0.5 }), solid(WHITE), solid(BLACK), noRows, out);
    const row = (x: number) => at(out, x, 100);
    expect([row(0), row(155)]).toEqual([PANEL, PANEL]);
    expect([row(156), row(159)]).toEqual([EDGE, EDGE]);
    expect([row(160), row(479)]).toEqual([WHITE, WHITE]);
    expect([row(480), row(483)]).toEqual([EDGE, EDGE]);
    expect([row(484), row(639)]).toEqual([PANEL, PANEL]);
  });
  it('draws the two doors as mirrors of each other at any width', () => {
    for (const doors of [0.301, 0.5, 0.77]) {
      const out = solid(BLACK);
      composeTransition(look({ show: 'from', doors }), solid(WHITE), solid(BLACK), noRows, out);
      for (let x = 0; x < 320; x++) expect(at(out, x, 10)).toEqual(at(out, 639 - x, 10));
    }
    const out = solid(BLACK);
    composeTransition(look({ show: 'from', doors: 0.301 }), solid(WHITE), solid(BLACK), noRows, out);
    // (0.301 of 320 is 96.32: each door is 96 wide)
    expect([at(out, 95, 0), at(out, 96, 0), at(out, 543, 0), at(out, 544, 0)]).toEqual([EDGE, WHITE, WHITE, EDGE]);
  });
  it('lays the door picture over the room by its alpha', () => {
    const panel = solid([200, 0, 100]);
    for (let i = 0; i < panel.data.length; i += 4) panel.data[i + 3] = i < panel.data.length / 2 ? 0 : 51;
    const out = solid(BLACK);
    composeTransition(look({ show: 'from', doors: 1 }), solid([100, 50, 0]), solid(BLACK), noRows, out, panel);
    // (the top half clear: the room shows through; the bottom a fifth opaque)
    expect(at(out, 10, 10)).toEqual([100, 50, 0]);
    expect(at(out, 10, 400)).toEqual([120, 40, 20]);
    expect(out.data[(400 * 640 + 10) * 4 + 3]).toBe(255);
  });
  it('slides each half of the door picture with its door', () => {
    // Red counts the panel's column in eights; green says which half.
    const panel = solid(BLACK);
    for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) panel.data.set([x >> 3, x < 320 ? 1 : 2, 0, 255], (y * 640 + x) * 4);
    const out = solid(BLACK);
    composeTransition(look({ doors: 0.5 }), solid(BLACK), solid(WHITE), noRows, out, panel);
    expect(at(out, 0, 0)).toEqual([160 >> 3, 1, 0]);
    expect(at(out, 159, 0)).toEqual([319 >> 3, 1, 0]);
    expect(at(out, 160, 0)).toEqual(WHITE);
    expect(at(out, 480, 0)).toEqual([320 >> 3, 2, 0]);
    expect(at(out, 639, 0)).toEqual([479 >> 3, 2, 0]);
  });
});
