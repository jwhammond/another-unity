// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { DEEP_FLOOR, pitchedCamera, Projection } from '@another-unity/engine';
import { FRONT_MAX_ROW, type FrontMap } from '@another-unity/engine/view/frontRows';
import { NEW_FLOOR } from '../map/mapEdits';
import { buildScene, type SceneDraft } from '../model/scene';
import {
  depthProjection,
  floorReport,
  frontBasis,
  metricFront,
  metricGrid,
  NO_DEPTH_SCENE,
  readDepthSidecar,
  relativeFront,
  relativeGrid,
  type DepthGrid,
} from './frontMap';

const cam = pitchedCamera({ height: 5, pitch: 20, focalPx: 500 });
const FAR = 80;

/** A grid whose value at each pixel is `at(row)` of the pixel centre's screen row (and column). */
function gridOf(width: number, height: number, at: (row: number, x: number) => number): DepthGrid {
  const values = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) values[j * width + i] = at(((j + 0.5) * 480) / height, ((i + 0.5) * 640) / width);
  }
  return { width, height, values };
}

/** The screen row of the centre of the map's pixel k. */
const rowOf = (map: { width: number; height: number }, k: number) => ((Math.floor(k / map.width) + 0.5) * 480) / map.height;

/** The floor seen by the pitched camera, the far plane above its horizon. */
const floorDepth = (row: number) => (row > cam.metric.horizonY + 1 ? Math.min(FAR, cam.depthAt(row)) : FAR);

/** A walkable scene whose open floor is rows 260-470, the full width, with a closed block above it. */
const draft = (): SceneDraft => ({
  id: 'away.landing',
  world: 'away',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 200 }, far: { y: 270, scale: 90 } },
  floor: [
    { region: 'deck', points: [{ x: 0, y: 260 }, { x: 640, y: 260 }, { x: 640, y: 470 }, { x: 0, y: 470 }], open: true },
    { region: 'crate', points: [{ x: 100, y: 200 }, { x: 200, y: 200 }, { x: 200, y: 250 }, { x: 100, y: 250 }], open: false },
  ],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [{ object: 'away.landing.rock', kind: 'look', rect: [400, 300, 450, 350] }],
});

describe('metricGrid', () => {
  it('reads raw values as metres, 65535 the far plane', () => {
    const grid = metricGrid(new Uint16Array([0, 65535, 32768, 6553]), 2, 2, FAR);
    expect(grid).toMatchObject({ width: 2, height: 2 });
    expect([...grid.values].map(v => Math.round(v * 1000) / 1000)).toEqual([0, 80, 40.001, 7.999]);
  });

  it("refuses a buffer that isn't the map's size", () => {
    expect(() => metricGrid(new Uint16Array(3), 2, 2, FAR)).toThrow('the depth map has 3 values: 2×2 needs 4');
    expect(() => metricGrid(new Uint16Array(5), 2, 2, FAR)).toThrow('the depth map has 5 values: 2×2 needs 4');
  });
});

describe('metricFront', () => {
  it('turns a rendered depth into front rows: the floor is its own row', () => {
    const map = metricFront(gridOf(64, 48, floorDepth), FAR, new Projection(cam.metric));
    expect(map).toMatchObject({ width: 64, height: 48 });
    let floor = 0;
    map.rows.forEach((r, k) => {
      const row = rowOf(map, k);
      if (row < 260 || row > 470) return;
      floor++;
      expect(Math.abs(r - row), `pixel ${k} at row ${row}`).toBeLessThan(0.01);
    });
    expect(floor).toBeGreaterThan(64 * 20);
  });

  it('puts a wall in front of the floor row at its ground distance, not its camera depth', () => {
    const p = new Projection(cam.metric);
    const wall = (row: number, x: number) => (row >= 150 && row <= 250 && x >= 200 && x <= 440 ? cam.wallDepth(row, 4) : floorDepth(row));
    const map = metricFront(gridOf(64, 48, wall), FAR, p);
    const expected = p.rowAtGround(4);
    let seen = 0;
    map.rows.forEach((r, k) => {
      const x = (((k % map.width) + 0.5) * 640) / map.width;
      const row = rowOf(map, k);
      if (row < 150 || row > 250 || x < 200 || x > 440) return;
      seen++;
      expect(Math.abs(r - expected), `pixel ${k} at row ${row}`).toBeLessThan(0.01);
    });
    expect(seen).toBeGreaterThan(100);
    // camera depth would put the wall's top further back than its foot: the pitch makes them differ
    expect(Math.abs(p.rowAtGround(cam.wallDepth(250, 4)) - expected)).toBeGreaterThan(5);
  });

  it('reads camera depth as ground distance without a camera', () => {
    const p = new Projection(DEEP_FLOOR);
    const grid = gridOf(8, 6, row => 2 + row / 40);
    const map = metricFront(grid, FAR, p);
    map.rows.forEach((r, k) => expect(r).toBe(Math.fround(p.rowAtGround(grid.values[k]!))));
  });

  it('makes the far plane no surface', () => {
    const p = new Projection(cam.metric);
    expect(metricFront(gridOf(4, 3, () => FAR), FAR, p).rows.every(r => r === 0)).toBe(true);
    expect(metricFront(gridOf(4, 3, () => FAR + 5), FAR, p).rows.every(r => r === 0)).toBe(true);
  });

  it('clamps a surface at the camera to the furthest forward row', () => {
    const map = metricFront(gridOf(4, 3, () => 0), FAR, new Projection(DEEP_FLOOR));
    expect(map.rows.every(r => r === Math.fround(FRONT_MAX_ROW))).toBe(true);
  });
});

describe('floorReport', () => {
  /** A map of each pixel's own row, `off` rows more where `bad(k)`. */
  function ownRows(width: number, height: number, off = 0, bad: (k: number) => boolean = () => false): FrontMap {
    const rows = new Float32Array(width * height);
    rows.forEach((_, k) => (rows[k] = rowOf({ width, height }, k) + (bad(k) ? off : 0)));
    return { width, height, rows };
  }
  const onOpenFloor = (map: FrontMap, k: number) => rowOf(map, k) >= 260 && rowOf(map, k) <= 470;

  it('reports the 90th percentile of the error on the open floor', () => {
    const perfect = ownRows(64, 48);
    const report = floorReport(perfect, draft());
    expect(report.p90).toBe(0);
    const open = [...perfect.rows.keys()].filter(k => onOpenFloor(perfect, k));
    expect(report.samples).toBe(open.length);

    // every fifth open-floor pixel 10 rows off: 20 %
    const badSet = new Set(open.filter((_, i) => i % 5 === 0));
    expect(floorReport(ownRows(64, 48, 10, k => badSet.has(k)), draft())).toEqual({ p90: 10, samples: open.length });
    // the same error off the open floor (the closed block, the walls) is not counted
    expect(floorReport(ownRows(64, 48, 10, k => !onOpenFloor(perfect, k)), draft()).p90).toBe(0);
  });

  it('rounds to a tenth of a row', () => {
    expect(floorReport(ownRows(64, 48, 1.234, () => true), draft()).p90).toBe(1.2);
  });

  it('has no samples on a click scene', () => {
    expect(floorReport(ownRows(8, 6), { ...draft(), kind: 'click', scale: null })).toEqual({ p90: 0, samples: 0 });
  });

  it("reads a wide scene's map by its picture pixels (Plan 43)", () => {
    // (1024 wide, its open floor only past the 640 picture: x 704 to 960, rows 260 to 470. The 128×48 map's texels are
    // 8×10 scene pixels, so the floor covers 32 columns of them by the 21 rows whose centre is within it)
    const wide: SceneDraft = {
      ...draft(),
      width: 1024,
      floor: [{ region: 'deck', points: [{ x: 704, y: 260 }, { x: 960, y: 260 }, { x: 960, y: 470 }, { x: 704, y: 470 }], open: true }],
    };
    const map = ownRows(128, 48, 10, k => k % 128 < 88);
    expect(floorReport(map, wide)).toEqual({ p90: 0, samples: 32 * 21 });
  });
});

describe('frontBasis', () => {
  it('changes its basis with the floor, the figures and the camera, not with hotspots', () => {
    const base = frontBasis(draft());
    const moved = draft();
    moved.floor[0]!.points[0] = { x: 10, y: 260 };
    const figures = draft();
    figures.scale!.far.scale = 95;
    const pitched: SceneDraft = { ...draft(), camera: { focalPx: 500, pitch: 20 } };
    const hotspots: SceneDraft = { ...draft(), hotspots: [], entries: { arrival: { x: 10, y: 450 }, other: { x: 50, y: 450 } } };

    expect(frontBasis(moved)).not.toBe(base);
    expect(frontBasis(figures)).not.toBe(base);
    expect(frontBasis(pitched)).not.toBe(base);
    expect(frontBasis(hotspots)).toBe(base);
    expect(frontBasis(draft())).toBe(base);
  });

  it('changes with a closed polygon that moves the capped fit', () => {
    // the figures' line puts the horizon at row 249, too near the floor's top: the fit caps it 13.85 rows (FOCAL_PX / 40) above it
    const capped = (top: number): SceneDraft => ({
      ...draft(),
      scale: { near: { y: 460, scale: 200 }, far: { y: 270, scale: 20 } },
      floor: [draft().floor[0]!, { region: 'crate', points: [{ x: 100, y: top }, { x: 200, y: top }, { x: 200, y: 300 }, { x: 100, y: 300 }], open: false }],
    });
    const fitOf = (d: SceneDraft) => buildScene(d).screen.pixelMetric!.horizonY;
    expect(fitOf(capped(250))).not.toBe(fitOf(capped(255)));
    expect(frontBasis(capped(250))).not.toBe(frontBasis(capped(255)));
  });

  it("is a 640 scene's as it always was, and has a wide scene's width (Plan 43)", () => {
    // (the basis front maps already made were made with: none of them goes stale)
    expect(frontBasis(draft())).toBe('{"scale":[460,200,270,90],"floor":[[0,260,640,260,640,470,0,470]],"camera":null,"fit":[0.578947,114.545]}');
    expect(frontBasis({ ...draft(), camera: { focalPx: 500, pitch: 20 } }))
      .toBe('{"scale":[460,200,270,90],"floor":[[0,260,640,260,640,470,0,470]],"camera":[500,20],"fit":[0.578947,114.545]}');
    // (the same floor, figures and fit across a wider picture: its pixels are other parts of the depth map)
    const wide = frontBasis({ ...draft(), width: 1024 });
    expect(wide).toBe('{"scale":[460,200,270,90],"floor":[[0,260,640,260,640,470,0,470]],"camera":null,"fit":[0.578947,114.545],"width":1024}');
    expect(frontBasis({ ...draft(), width: 1280 })).not.toBe(wide);
  });

  it('is the same for the draft read back from the files it saves (whole-pixel corners)', () => {
    const fractional = draft();
    fractional.floor[0]!.points[1] = { x: 639.6, y: 260.2 };
    const whole = draft();
    whole.floor[0]!.points[1] = { x: 640, y: 260 };
    expect(frontBasis(fractional)).toBe(frontBasis(whole));
  });
});

describe('depthProjection', () => {
  it("is the projection the scene's saved pixel metric draws with", () => {
    const result = depthProjection(draft());
    expect('projection' in result).toBe(true);
    if (!('projection' in result)) return;
    const metric = buildScene(draft()).screen.pixelMetric!;
    expect(result.projection.params).toEqual(metric);
    expect(result.projection.rowAtGround(4)).toBe(new Projection(metric).rowAtGround(4));
  });

  it('refuses, without throwing, a click scene, one without its scale set, and a flat fit', () => {
    expect(depthProjection({ ...draft(), kind: 'click', scale: null })).toEqual({ refusal: NO_DEPTH_SCENE });
    expect(depthProjection({ ...draft(), scale: null })).toEqual({ refusal: NO_DEPTH_SCENE });
    const flat = { ...draft(), scale: { near: { y: 460, scale: 200 }, far: { y: 270, scale: 200 } } };
    expect(depthProjection(flat)).toEqual({ refusal: NO_DEPTH_SCENE });
    const oneRow = { ...draft(), scale: { near: { y: 300, scale: 200 }, far: { y: 300, scale: 90 } } };
    expect(depthProjection(oneRow)).toEqual({ refusal: NO_DEPTH_SCENE });
    expect(NO_DEPTH_SCENE).toBe('per-pixel depth needs a walkable scene with its scale set');
  });

  it("refuses a floor the engine can't use with the floor's problem", () => {
    const crossed = draft();
    crossed.floor[0]!.points = [{ x: 0, y: 260 }, { x: 640, y: 470 }, { x: 640, y: 260 }, { x: 0, y: 470 }];
    expect(depthProjection(crossed)).toEqual({ refusal: 'floor polygon deck crosses itself (edges 0 and 2)' });
  });

  it("doesn't mind the scene's hotspots and entries", () => {
    const d = draft();
    d.hotspots.push({ ...d.hotspots[0]! });
    expect('projection' in depthProjection(d)).toBe(true);
  });
});

describe('relativeGrid', () => {
  it("reads a grey picture's values as they are", () => {
    const grid = relativeGrid({ width: 2, height: 2, data: new Uint16Array([0, 65535, 300, 7]) });
    expect(grid).toMatchObject({ width: 2, height: 2 });
    expect([...grid.values]).toEqual([0, 65535, 300, 7]);
  });
});

describe('relativeFront', () => {
  const pillar = (x: number, row: number) => x >= 300 && x <= 340 && row <= 400;

  it('fits an estimated map on the floor and applies it to the whole picture', () => {
    const d: SceneDraft = { ...draft(), ...NEW_FLOOR };
    const grid = gridOf(64, 48, (row, x) => 100 * ((pillar(x, row) ? 400 : row) - 100));
    const { map, p90, samples, fit } = relativeFront(grid, d);
    expect(map).toMatchObject({ width: 64, height: 48 });
    expect(fit.kind).not.toBe('isotonic');
    expect(p90).toBeLessThan(1);
    expect({ p90, samples }).toEqual(floorReport(map, d));

    let seen = 0;
    map.rows.forEach((r, k) => {
      const x = (((k % map.width) + 0.5) * 640) / map.width;
      if (!pillar(x, rowOf(map, k))) return;
      seen++;
      expect(Math.abs(r - 400), `pillar pixel ${k}`).toBeLessThan(2);
    });
    expect(seen).toBeGreaterThan(100);
    // a floor pixel's front row is its own row: (32, 40) is at x 325, row 405, below the pillar
    const k = 40 * 64 + 32;
    expect(Math.abs(map.rows[k]! - rowOf(map, k))).toBeLessThan(1);
  });

  it('clamps the rows to 0 and the furthest forward row', () => {
    const d: SceneDraft = { ...draft(), ...NEW_FLOOR };
    // a steep line: the top of the picture goes far below row 0, the bottom far past FRONT_MAX_ROW
    const steep = (row: number) => (row >= 300 ? row : row < 100 ? -1e6 : 1e6);
    const { map } = relativeFront(gridOf(64, 48, row => steep(row)), d);
    expect(map.rows[0]).toBe(0);
    expect(map.rows[64 * 20]).toBe(Math.fround(FRONT_MAX_ROW));
  });

  it('samples at most 20 000 open-floor pixels', () => {
    const d: SceneDraft = { ...draft(), ...NEW_FLOOR };
    // 1280×960: the open floor holds about 380 000 pixel centres
    const { map, p90 } = relativeFront(gridOf(1280, 960, row => 3 * row + 7), d);
    expect(p90).toBeLessThan(0.5);
    expect(Math.abs(map.rows[700 * 1280 + 640]! - (700.5 * 480) / 960)).toBeLessThan(0.5);
  });

  it('hides nothing on a click scene', () => {
    const { map, p90, samples } = relativeFront(gridOf(8, 6, row => row), { ...draft(), kind: 'click', scale: null });
    expect(map.rows.every(r => r === 0)).toBe(true);
    expect(p90).toBe(0);
    expect(samples).toBe(0);
  });

  it('hides nothing, and reports it far off, where the floor is too uniform to fit', () => {
    const d: SceneDraft = { ...draft(), ...NEW_FLOOR };
    const { map, p90, samples } = relativeFront(gridOf(64, 48, () => 500), d);
    expect(map.rows.every(r => r === 0)).toBe(true);
    expect(p90).toBeGreaterThan(6);
    expect(samples).toBe(floorReport(map, d).samples);
    expect(samples).toBeGreaterThan(0);
  });
});

describe('readDepthSidecar', () => {
  it("reads the depth's .json", () => {
    expect(readDepthSidecar('{"depth_far": 80, "w": 1280, "h": 960}')).toEqual({ far: 80, width: 1280, height: 960 });
    expect(readDepthSidecar('{"depth_far": 12.5}')).toEqual({ far: 12.5 });
    expect(() => readDepthSidecar('{"w": 1}')).toThrow("the depth's .json has no depth_far (metres at 65535)");
    expect(() => readDepthSidecar('{"depth_far": 0}')).toThrow("the depth's .json has no depth_far (metres at 65535)");
    expect(() => readDepthSidecar('{"depth_far": "80"}')).toThrow("the depth's .json has no depth_far (metres at 65535)");
    expect(() => readDepthSidecar('[1]')).toThrow("the depth's .json has no depth_far (metres at 65535)");
  });

  it('says when the .json is not JSON', () => {
    expect(() => readDepthSidecar('depth_far=80')).toThrow("the depth's .json is not JSON");
  });
});
