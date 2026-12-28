// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { cardFrontRow, frontFromGrey, frontHides, frontRowAt, greyFromFront, FRONT_MAX_ROW, type FrontMap } from './frontRows';

// A 4x4 map: each texel 160x120 picture pixels.
const map: FrontMap = { width: 4, height: 4, rows: Float32Array.from([0, 0, 300, 300, 0, 0, 300, 300, 350, 350, 300, 300, 400, 400, 400, 400]) };
// A 1024x480 scene's map, 8 texels across (128 scene pixels each) and 4 down: a pillar of rows 400 in texel 7 (scene x 896 to 1023).
const WIDE_MAP: FrontMap = { width: 8, height: 4, rows: new Float32Array(8 * 4).map((_, i) => (i % 8 === 7 ? 400 : 0)) };

describe('the front rule', () => {
  it.each([
    [80, 60, 200, false], [400, 60, 297, true], [400, 60, 298, false], [80, 300, 340, true], [80, 300, 348, false],
    [639, 479, 397.9, true], [639, 479, 398, false], [700, 10, 0, false], [-1, 10, 0, false],
  ])('at (%d, %d) a figure standing on row %d is hidden: %s', (x, y, row, hidden) => {
    expect(frontHides(frontRowAt(map, x, y), row)).toBe(hidden);
  });

  it("reads a wide scene's map by scene pixels", () => {
    expect(frontHides(frontRowAt(WIDE_MAP, 910, 300, 1024), 380)).toBe(true);
    expect(frontHides(frontRowAt(WIDE_MAP, 870, 300, 1024), 380)).toBe(false);
    // (off the scene's right edge, not the 640 picture's)
    expect(frontRowAt(WIDE_MAP, 1023, 300, 1024)).toBe(400);
    expect(frontRowAt(WIDE_MAP, 1024, 300, 1024)).toBe(0);
  });

  it("reads a 640 scene's map as before, given its width or not", () => {
    for (const [x, y] of [[80, 60], [400, 60], [80, 300], [639, 479], [700, 10], [-1, 10]] as const) {
      expect(frontRowAt(map, x, y, 640)).toBe(frontRowAt(map, x, y));
    }
  });

  it('tests a card off the floor at the surface behind its foot', () => {
    expect(cardFrontRow(map, 250, { x: 400, y: 100 }, true)).toBe(250);
    expect(cardFrontRow(map, 250, { x: 400, y: 100 }, false)).toBe(300);
    expect(cardFrontRow(map, 320, { x: 400, y: 100 }, false)).toBe(320);
  });

  it("tests a card off the floor in a wide scene at the surface behind its foot, by scene pixels", () => {
    expect(cardFrontRow(WIDE_MAP, 250, { x: 950, y: 300 }, false, 1024)).toBe(400);
    expect(cardFrontRow(WIDE_MAP, 250, { x: 950, y: 300 }, true, 1024)).toBe(250);
  });

  it('stores rows x 64, clamped', () => {
    expect(Array.from(greyFromFront({ width: 4, height: 1, rows: Float32Array.from([300.5, -3, 2000, NaN]) }).data)).toEqual([19232, 0, 65535, 0]);
    expect(frontFromGrey({ width: 1, height: 1, data: Uint16Array.from([19232]) }).rows[0]).toBe(300.5);
    expect(frontFromGrey({ width: 1, height: 1, data: Uint16Array.from([65535]) }).rows[0]).toBe(FRONT_MAX_ROW);
  });
});
