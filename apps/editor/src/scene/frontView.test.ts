// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { FrontMap } from '@another-unity/engine/view/frontRows';
import type { SceneDraft } from '../model/scene';
import { cardRow, frontHeat, frontMask } from './frontView';

// The engine's 4x4 front map (frontRows.test.ts): each texel 160x120 picture pixels.
const map: FrontMap = { width: 4, height: 4, rows: Float32Array.from([0, 0, 300, 300, 0, 0, 300, 300, 350, 350, 300, 300, 400, 400, 400, 400]) };

/** The alpha of every pixel of an RGBA picture. */
const alphas = (rgba: Uint8ClampedArray) => rgba.filter((_, i) => i % 4 === 3);

describe('the front mask', () => {
  it("covers the rect's picture pixels, hiding where the front map is in front of the row", () => {
    const hidden = frontMask(map, [320, 0, 40, 40], 297);
    expect(hidden).toHaveLength(40 * 40 * 4);
    expect(alphas(hidden).every(a => a === 0)).toBe(true);
    expect(alphas(frontMask(map, [320, 0, 40, 40], 298)).every(a => a === 255)).toBe(true);
  });

  it('is cut along the texels inside a rect that spans them', () => {
    // (x 300 to 339 at a row of 250: the 20 columns left of 320 lie on row 0, the 20 from it on row 300)
    const rgba = frontMask(map, [300, 0, 40, 1], 250);
    expect(Array.from(alphas(rgba))).toEqual([...Array(20).fill(255), ...Array(20).fill(0)]);
  });

  it("reads a wide scene's map by its picture pixels (Plan 43)", () => {
    // (1024 wide: the 4 texels are 256 columns each, so x 700 to 739 is in the third, row 300 at the top)
    expect(alphas(frontMask(map, [700, 0, 40, 40], 297, 1024)).every(a => a === 0)).toBe(true);
    expect(alphas(frontMask(map, [700, 0, 40, 40], 297)).every(a => a === 255)).toBe(true);
  });
});

describe("a card layer's row", () => {
  const draft: SceneDraft = {
    id: 'away.landing', world: 'away', kind: 'walkable',
    scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
    floor: [
      { region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] },
      { region: 'ledge', open: false, points: [{ x: 0, y: 0 }, { x: 640, y: 0 }, { x: 640, y: 200 }, { x: 0, y: 200 }] },
    ],
    entries: {}, hotspots: [],
  };

  it('on the open floor is its depth row', () => {
    // (the map is 400 under its foot, (400, 440))
    expect(cardRow(map, [380, 400, 40, 40], 440, draft)).toBe(440);
  });

  it('off the floor is at least the row of the surface behind its foot', () => {
    // (its foot (400, 100) is on the closed ledge, in front of the map's 300)
    expect(cardRow(map, [380, 60, 40, 40], 100, draft)).toBe(300);
    expect(cardRow(map, [610, 300, 20, 20], 320, draft)).toBe(320);
  });

  it("reads the surface behind its foot by a wide scene's picture pixels (Plan 43)", () => {
    // (its foot (720, 100) is off the floor: in the third of the 1024 scene's texels, 300; past the 640 picture, nothing)
    expect(cardRow(map, [700, 60, 40, 40], 100, draft, 1024)).toBe(300);
    expect(cardRow(map, [700, 60, 40, 40], 100, draft)).toBe(100);
  });

  it('is its depth row, not the bottom of its rect', () => {
    expect(cardRow(map, [380, 360, 40, 40], 450, draft)).toBe(450);
  });

  it('on a click scene stands on nothing', () => {
    expect(cardRow(map, [380, 400, 40, 40], 440, { ...draft, kind: 'click', scale: null })).toBe(440);
    expect(cardRow(map, [380, 60, 40, 40], 100, { ...draft, kind: 'click', scale: null })).toBe(300);
  });
});

describe('the front heat', () => {
  const heat = frontHeat(map, 250);
  const at = (x: number, y: number) => heat.subarray((y * 640 + x) * 4, (y * 640 + x) * 4 + 4);

  it('is the picture, clear where the front row hides nothing or is above the horizon', () => {
    expect(heat).toHaveLength(640 * 480 * 4);
    expect(at(80, 0)[3]).toBe(0);
    expect(frontHeat(map, 320).subarray((0 * 640 + 400) * 4)[3]).toBe(0);
  });

  it('runs from blue to red by row, half opaque', () => {
    const near = at(80, 420);
    const far = at(400, 300);
    expect(near[3]).toBe(128);
    expect(far[3]).toBe(128);
    expect(near[0]!).toBeGreaterThan(far[0]!);
    expect(near[2]!).toBeLessThan(far[2]!);
  });

  it("covers a wide scene's whole width, read by its picture pixels (Plan 43)", () => {
    const wide = frontHeat(map, 100, 1024);
    expect(wide).toHaveLength(1024 * 480 * 4);
    const alpha = (x: number, y: number) => wide[(y * 1024 + x) * 4 + 3];
    // (1024 wide: the 4 texels are 256 columns each; the top row's third and fourth are 300, the first two 0)
    expect(alpha(1000, 0)).toBe(128);
    expect(alpha(700, 0)).toBe(128);
    expect(alpha(500, 0)).toBe(0);
  });
});
