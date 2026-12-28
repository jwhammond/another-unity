// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { pixelRay, projectPoint, type BundleCamera, type Vec3 } from './bundle';
import { crossesItself, MAX_FLOORS, MIN_FLOOR_CELLS, outline, regions, removePinches, simplify, splitHoles, traceFloor, walkCells, type FloorInput } from './floor';

type Point = { x: number; y: number };
/** x0, y0, x1, y1, height: metres. */
type Crate = [number, number, number, number, number];

const s20 = Math.sin((20 * Math.PI) / 180);
const c20 = Math.cos((20 * Math.PI) / 180);
const SIZE: [number, number] = [320, 240];
/** 1.6 m up, 2 m in front of the room's open side, looking along +y and 20° down. */
const CAMERA: BundleCamera = { position: [0, -2, 1.6], right: [1, 0, 0], up: [0, s20, c20], back: [0, -c20, s20], yfov: 50, size: SIZE, depth: { far: 40 } };
/** The floor (z = 0) and the walls round it on three sides. */
const ROOM = { x0: -3, x1: 3, y0: 0, y1: 8, wall: 2.5 };
const STEP = SIZE[1] / 120;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** Where a ray first enters a box (lo..hi), or Infinity. */
function boxHit(o: Vec3, d: Vec3, lo: Vec3, hi: Vec3): number {
  let near = -Infinity;
  let far = Infinity;
  for (let i = 0; i < 3; i++) {
    if (d[i] === 0) {
      if (o[i]! < lo[i]! || o[i]! > hi[i]!) return Infinity;
      continue;
    }
    const a = (lo[i]! - o[i]!) / d[i]!;
    const b = (hi[i]! - o[i]!) / d[i]!;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far && near > 0 ? near : Infinity;
}

/** The box room rendered: depth by casting a ray through every pixel centre, and the grid's floor from the floor rectangle less the crate. */
function boxInput(o: { crate?: Crate; under?: 0 } = {}): FloorInput {
  const { x0, x1, y0, y1, wall } = ROOM;
  const boxes: [Vec3, Vec3][] = [
    [[x0, y0, -1], [x1, y1, 0]], // the floor
    [[x0 - 0.2, y0, 0], [x0, y1 + 0.2, wall]],
    [[x1, y0, 0], [x1 + 0.2, y1 + 0.2, wall]],
    [[x0 - 0.2, y1, 0], [x1 + 0.2, y1 + 0.2, wall]],
  ];
  if (o.crate) {
    const [cx0, cy0, cx1, cy1, h] = o.crate;
    boxes.push([[cx0, cy0, 0], [cx1, cy1, h]]);
  }
  const [w, h] = SIZE;
  const depth = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ray = pixelRay(CAMERA, x + 0.5, y + 0.5);
      const t = Math.min(...boxes.map(([lo, hi]) => boxHit(CAMERA.position, ray, lo, hi)));
      depth[y * w + x] = Math.min(65535, Math.round((t * 65535) / CAMERA.depth.far));
    }
  }
  const columns = w / STEP;
  const rows = h / STEP;
  const under = new Uint8Array(columns * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const p = floorPoint((c + 0.5) * STEP, (r + 0.5) * STEP);
      const onCrate = (q: Vec3) => o.crate !== undefined && q[0] >= o.crate[0] && q[0] <= o.crate[2] && q[1] >= o.crate[1] && q[1] <= o.crate[3];
      under[r * columns + c] = o.under !== 0 && p !== null && p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1 && !onCrate(p) ? 1 : 0;
    }
  }
  return { camera: CAMERA, depth, height: 0, grid: { step: STEP, columns, rows, under } };
}

/** Where the ray through a plate point meets the floor's plane, or null if it doesn't. */
function floorPoint(x: number, y: number): Vec3 | null {
  const ray = pixelRay(CAMERA, x, y);
  return ray[2] < 0 ? add(CAMERA.position, scale(ray, -CAMERA.position[2] / ray[2])) : null;
}

/** A grate over part of the floor: the depth goes through its gaps and lands `drop` below; the map still has floor there. */
function withGrate(input: FloorInput, { drop }: { drop: number }): FloorInput {
  const [w, h] = SIZE;
  const depth = Uint16Array.from(input.depth);
  const z = CAMERA.position[2];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = floorPoint(x + 0.5, y + 0.5);
      if (!p || p[0] < -2 || p[0] > 1 || p[1] < 1 || p[1] > 6) continue;
      const ray = pixelRay(CAMERA, x + 0.5, y + 0.5);
      depth[y * w + x] = Math.round((((-drop - z) / ray[2]) * 65535) / CAMERA.depth.far);
    }
  }
  return { ...input, depth };
}

/**
 * The floor either side of a slit, touching across it at one cell corner: a missing cell, and below its corner a slit
 * of missing cells to the floor's front edge.
 */
function withPinch(input: FloorInput): FloorInput {
  const { columns, rows } = input.grid;
  const at = plateOf(input, [-1.5, 3, 0]);
  const c = Math.floor(at.x / STEP);
  const r = Math.floor(at.y / STEP);
  const under = Uint8Array.from(input.grid.under);
  under[r * columns + c] = 0;
  for (let rr = r + 1; rr < rows; rr++) under[rr * columns + c + 1] = 0;
  return { ...input, grid: { ...input.grid, under } };
}

/** The floor only in the grid cells `keep` picks. */
function withUnder(input: FloorInput, keep: (c: number, r: number) => boolean): FloorInput {
  const { columns } = input.grid;
  const under = input.grid.under.map((u, i) => (u && keep(i % columns, Math.floor(i / columns)) ? 1 : 0));
  return { ...input, grid: { ...input.grid, under } };
}
/** Rectangles of grid cells, [c0, r0, c1, r1) each, all on the box's floor (rows 58 down are its full width). */
const blocks = (...rects: [number, number, number, number][]) => (c: number, r: number) => rects.some(([c0, r0, c1, r1]) => c >= c0 && c < c1 && r >= r0 && r < r1);

const plateOf = (input: FloorInput, p: Vec3) => projectPoint(input.camera, p)!;
const onAny = (p: Point, polygons: Point[][]) => polygons.some(polygon => onPolygon(p, polygon));
/** How far p is from the polygon's nearest edge. */
function toOutline(p: Point, polygon: Point[]): number {
  return Math.min(...polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  }));
}
/** A loop's area by the shoelace formula. */
const area = (loop: Point[]) => Math.abs(loop.reduce((s, a, i) => { const b = loop[(i + 1) % loop.length]!; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;
const count = (cells: Uint8Array) => cells.reduce((a, b) => a + b, 0);

/** Whether p is inside the polygon (even-odd). */
function onPolygon(p: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const DIAGONAL_2x2 = Uint8Array.from([1, 0, 0, 1]);
/** A 10×10 square with a point every unit along its sides, each up to 0.3 off the side. */
const SQUARE_WITH_NOISE: Point[] = [
  ...Array.from({ length: 10 }, (_, i) => ({ x: i, y: i % 2 ? 0.3 : 0 })),
  ...Array.from({ length: 10 }, (_, i) => ({ x: i % 2 ? 9.7 : 10, y: i })),
  ...Array.from({ length: 10 }, (_, i) => ({ x: 10 - i, y: i % 2 ? 9.7 : 10 })),
  ...Array.from({ length: 10 }, (_, i) => ({ x: i % 2 ? 0.3 : 0, y: 10 - i })),
];
/** A U opening to the left, its arms 4 px thick and 2 px apart; its outline clockwise from the top-left corner. */
const NARROW_U: Point[] = [
  { x: 20, y: 0 }, { x: 68, y: 0 }, { x: 68, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 6 }, { x: 60, y: 6 }, { x: 60, y: 4 }, { x: 20, y: 4 },
];

describe('the walkable floor', () => {
  it('walks the floor where the depth lands on it, and nowhere a crate stands in the way', () => {
    const room = boxInput({ crate: [0.8, 3.5, 1.8, 4.5, 1] });
    const [floor] = traceFloor(room);
    expect(onPolygon(plateOf(room, [0, 2, 0]), floor!)).toBe(true); // in front of the crate
    expect(onPolygon(plateOf(room, [1.3, 3.6, 1]), floor!)).toBe(false); // the crate's top
    expect(onPolygon(plateOf(room, [1.3, 6, 0]), floor!)).toBe(false); // hidden behind it
    // within 4 scene px of the back wall's foot
    expect(Math.abs(Math.min(...floor!.map(p => p.y)) - plateOf(room, [0, 8, 0]).y)).toBeLessThanOrEqual((4 * SIZE[1]) / 480);
  });

  it('tests the depth\'s landing height, not its distance along the ray: a grated floor is floor', () => {
    // the depth passes through the grate's gaps and lands 0.6 m below the floor; the map says floor is there
    const cells = walkCells(withGrate(boxInput(), { drop: 0.6 }));
    expect(count(cells)).toBe(count(walkCells(boxInput())));
  });

  it('cuts the outline\'s one-cell pinches, so it never crosses itself', () => {
    const pinched = withPinch(boxInput()); // two floor areas touching only at one cell corner
    const { columns, rows } = pinched.grid;
    expect(removePinches(walkCells(pinched), columns, rows)).not.toEqual(walkCells(pinched)); // (there is a pinch to cut)
    const floors = traceFloor(pinched);
    expect(floors).toHaveLength(1);
    for (const p of floors) expect(crossesItself(p)).toBe(false);
    expect(removePinches(DIAGONAL_2x2, 2, 2)).toEqual(Uint8Array.from([1, 0, 0, 0]));
  });

  it('simplifies to within 4 scene pixels, halving its tolerance rather than crossing itself', () => {
    expect(simplify(SQUARE_WITH_NOISE, 1).length).toBe(4);
    expect(crossesItself(simplify(NARROW_U, 16))).toBe(false); // at 16 the U's arms would cross
  });

  it('finds no floor where there is none', () => {
    expect(traceFloor(boxInput({ under: 0 }))).toEqual([]);
  });

  it('keeps a free-standing crate and the floor it hides out of the floor, splitting the floor round it', () => {
    const room = boxInput({ crate: [-1.5, 3, -0.5, 4, 0.5] }); // its shadow ends at y 6.7, short of the back wall
    const warnings: string[] = [];
    const floors = traceFloor(room, warnings);
    expect(warnings).toEqual([]);
    expect(onAny(plateOf(room, [-0.9, 3.5, 0.5]), floors)).toBe(false); // the crate's top
    expect(onAny(plateOf(room, [-0.9, 3.5, 0]), floors)).toBe(false); // under it
    expect(onAny(plateOf(room, [-0.9, 5.5, 0]), floors)).toBe(false); // hidden behind it
    expect(onAny(plateOf(room, [-0.9, 2, 0]), floors)).toBe(true); // in front
    expect(onAny(plateOf(room, [-2.3, 5, 0]), floors)).toBe(true); // beside
    expect(onAny(plateOf(room, [-0.9, 7.4, 0]), floors)).toBe(true); // beyond its shadow
    for (const p of floors) expect(crossesItself(p)).toBe(false);
  });

  it('simplifies a staircase edge to within 4 scene px at the plate\'s scale, with fewer corners', () => {
    // the floor's left edge steps 2 cells (4 plate px, 8 scene px) across every 2 rows
    const room = withUnder(boxInput(), (c, r) => r >= 60 && r < 100 && c >= 20 + 2 * Math.floor((r - 60) / 2) && c < 140);
    const { columns, rows, step } = room.grid;
    const [region] = regions(removePinches(walkCells(room), columns, rows), columns, rows, MIN_FLOOR_CELLS);
    const corners = outline(region!, columns).map(p => ({ x: p.x * step, y: p.y * step }));
    const [floor] = traceFloor(room);
    expect(floor!.length).toBeLessThan(corners.length);
    for (const p of corners) expect(toOutline(p, floor!)).toBeLessThanOrEqual((4 * SIZE[1]) / 480 + 1e-9);
  });

  it('simplifies the pieces of a split floor so they still share their cut edge', () => {
    // a flat oval hole a cell below the floor's back edge: the cut above it is one cell long, and simplifying each piece
    // on its own would drop one end or the other
    const room = withUnder(boxInput(), (c, r) => r >= 60 && r < 100 && c >= 20 && c < 140 && ((c - 80) / 8) ** 2 + ((r - 63) / 2.5) ** 2 > 1);
    const { columns, rows, step } = room.grid;
    const [region] = regions(removePinches(walkCells(room), columns, rows), columns, rows, MIN_FLOOR_CELLS);
    const pieces = splitHoles(region!, columns, rows);
    expect(pieces).toHaveLength(2);
    const pieceOf = new Map(pieces.flatMap((piece, k) => piece.map(i => [i, k] as const)));
    // the grid corners at both ends of each cell edge where two pieces meet
    const shared: Point[] = [];
    for (const i of region!) {
      const left = pieceOf.get(i - 1);
      if (i % columns === 0 || left === undefined || left === pieceOf.get(i)) continue;
      const c = i % columns, r = Math.floor(i / columns);
      shared.push({ x: c * step, y: r * step }, { x: c * step, y: (r + 1) * step });
    }
    expect(shared.length).toBeGreaterThan(0);
    const floors = traceFloor(room);
    expect(floors).toHaveLength(2);
    for (const p of shared) expect(floors.map(f => toOutline(p, f)), `(${p.x}, ${p.y})`).toEqual([0, 0]);
  });

  it('gives a thin strip of floor at least three corners', () => {
    const [strip, ...more] = traceFloor(withUnder(boxInput(), blocks([20, 80, 84, 81]))); // 64×1 cells
    expect(more).toEqual([]);
    expect(strip!.length).toBeGreaterThanOrEqual(3);
    expect(crossesItself(strip!)).toBe(false);
  });

  it('leaves out floor smaller than MIN_FLOOR_CELLS, and keeps the MAX_FLOORS largest', () => {
    expect(traceFloor(withUnder(boxInput(), blocks([20, 70, 29, 77])))).toEqual([]); // 63 cells
    expect(traceFloor(withUnder(boxInput(), blocks([20, 70, 28, 78])))).toHaveLength(1); // 64
    // five blocks 8 rows tall, 13 down to 9 cells wide
    const five = traceFloor(withUnder(boxInput(), blocks([10, 60, 23, 68], [25, 60, 37, 68], [39, 60, 50, 68], [52, 60, 62, 68], [64, 60, 73, 68])));
    expect(five).toHaveLength(MAX_FLOORS);
    expect(five.map(area)).toEqual([13, 12, 11, 10].map(w => w * 8 * STEP * STEP));
  });
});

describe('the cells', () => {
  it('finds 4-connected regions, largest first, leaving out small ones', () => {
    const cells = Uint8Array.from([
      1, 1, 0, 1,
      0, 0, 0, 1,
      1, 0, 1, 1,
    ]);
    expect(regions(cells, 4, 3, 1).map(r => r.sort((a, b) => a - b))).toEqual([[3, 7, 10, 11], [0, 1], [8]]);
    expect(regions(cells, 4, 3, 2).map(r => r.length)).toEqual([4, 2]);
  });

  it('outlines a region clockwise from its top-most, left-most corner, round its outside only', () => {
    // an L with a hole: rows 0-2 of columns 0-2 less the middle, and a foot at (3, 2)
    const region = [0, 1, 2, 5, 7, 10, 11, 12, 13];
    expect(outline(region, 5)).toEqual([
      { x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 3 }, { x: 0, y: 3 },
    ]);
  });

  it('refuses to outline a region with a pinch', () => {
    expect(() => outline([0, 3], 2)).toThrow('two boundary edges start at corner (1, 1)');
  });

  it('cuts a region round a hole into pieces without holes', () => {
    // 5×5 cells with two holes: (1, 1)-(2, 1) and (3, 3)
    const columns = 5;
    const region = Array.from({ length: 25 }, (_, i) => i).filter(i => i !== 6 && i !== 7 && i !== 18);
    const pieces = splitHoles(region, columns, 5);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.flat().sort((a, b) => a - b)).toEqual(region);
    for (const piece of pieces) expect(area(outline(piece, columns))).toBe(piece.length); // (no hole: the outline holds every cell)
    expect(splitHoles([0, 1, 2], 3, 1)).toEqual([[0, 1, 2]]);
  });

  it('says when edges that share no corner meet, as the editor\'s floor check does', () => {
    expect(crossesItself([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }])).toBe(true); // a bow tie
    expect(crossesItself([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }])).toBe(false);
    expect(crossesItself([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }])).toBe(true); // doubles back along itself
  });
});
