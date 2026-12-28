// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tracing a room's walkable floor from its render: the cells of a coarse grid over the plate where the depth lands on
 * the floor and the geometry has floor there, outlined and simplified into the editor's floor polygons. No Node imports.
 */
import { selfCrossing } from '@another-unity/lift/floor';
import { pixelRay, type BundleCamera, type BundleFloor } from './bundle';

type Point = { x: number; y: number };

/** A coarse grid over the plate, with what the geometry says is under each cell. */
export interface FloorGrid {
  /** Plate px per cell. Cell (c, r) is centred on plate point ((c + 0.5)·step, (r + 0.5)·step). */
  step: number;
  columns: number;
  rows: number;
  /**
   * under[r·columns + c] is 1 where an upward face at the floor's height lies under that cell's floor-plane point (where
   * the cell's centre ray meets the floor's plane), and the camera's line of sight to that point is clear with every door
   * closed, so floor seen through an open doorway isn't walkable. Blender's or renderBox's answer.
   */
  under: Uint8Array;
}

export interface FloorInput {
  camera: BundleCamera;
  /** depth.u16's values, one per plate pixel in rows from the top. */
  depth: Uint16Array;
  /** The floor's world z, metres. */
  height: number;
  grid: FloorGrid;
}

/** How far above the floor (metres) the depth may land and still be on it. */
export const LANDING_TOLERANCE = 0.15;
/** The fewest cells a walkable region needs to become a floor polygon. */
export const MIN_FLOOR_CELLS = 64;
/** The most floor polygons a room gets, largest first. */
export const MAX_FLOORS = 4;
/** How far (scene px) the simplified outline may stray from the cells' outline. */
export const FLOOR_EPSILON = 4;
/** The smallest tolerance simplify halves down to. */
const MIN_EPSILON = 0.5;
/** Scene pictures are 480 px tall. */
const SCENE_HEIGHT = 480;

/**
 * The cells whose centre ray points down, has floor under it, and whose depth lands no higher than the floor (with
 * LANDING_TOLERANCE): something nearer stands in the way of any other. The landing height is tested, never the depth
 * against the ray's distance to the floor plane, so a grate whose gaps show what is below it is still floor.
 */
export function walkCells({ camera, depth, height, grid }: FloorInput): Uint8Array {
  const { step, columns, rows, under } = grid;
  const [w, h] = camera.size;
  const metres = camera.depth.far / 65535;
  const z = camera.position[2];
  const cells = new Uint8Array(columns * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      if (!under[i]) continue;
      const x = (c + 0.5) * step;
      const y = (r + 0.5) * step;
      const ray = pixelRay(camera, x, y);
      if (ray[2] >= 0) continue;
      // (the four plate pixels round the centre: the nearest surface wins at an edge)
      const x0 = clamp(Math.floor(x - 0.5), 0, w - 1);
      const y0 = clamp(Math.floor(y - 0.5), 0, h - 1);
      const x1 = Math.min(x0 + 1, w - 1);
      const y1 = Math.min(y0 + 1, h - 1);
      const d = Math.min(depth[y0 * w + x0]!, depth[y0 * w + x1]!, depth[y1 * w + x0]!, depth[y1 * w + x1]!) * metres;
      if (z + ray[2] * d <= height + LANDING_TOLERANCE) cells[i] = 1;
    }
  }
  return cells;
}

/**
 * Clears cells until no 2×2 block holds only a diagonal pair, so every corner of an outline has one way on. Of a pair,
 * the cell with fewer 4-neighbours goes, or the later one in raster order on a tie.
 */
export function removePinches(cells: Uint8Array, columns: number, rows: number): Uint8Array {
  const out = Uint8Array.from(cells);
  const at = (c: number, r: number) => (c >= 0 && c < columns && r >= 0 && r < rows ? out[r * columns + c]! : 0);
  const neighbours = (c: number, r: number) => at(c - 1, r) + at(c + 1, r) + at(c, r - 1) + at(c, r + 1);
  /** Clears whichever of the (earlier, later) pair has fewer neighbours, the later on a tie. */
  const clearOne = (a: [number, number], b: [number, number]) => {
    const [c, r] = neighbours(a[0], a[1]) < neighbours(b[0], b[1]) ? a : b;
    out[r * columns + c] = 0;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c + 1 < columns; c++) {
        const tl = at(c, r), tr = at(c + 1, r), bl = at(c, r + 1), br = at(c + 1, r + 1);
        if (tl && br && !tr && !bl) clearOne([c, r], [c + 1, r + 1]);
        else if (tr && bl && !tl && !br) clearOne([c + 1, r], [c, r + 1]);
        else continue;
        changed = true;
      }
    }
  }
  return out;
}

/** The 4-connected regions of set cells with at least minCells cells, as cell indices, largest first. */
export function regions(cells: Uint8Array, columns: number, rows: number, minCells: number): number[][] {
  const seen = new Uint8Array(cells.length);
  const found: number[][] = [];
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || seen[start]) continue;
    const region: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      region.push(i);
      const c = i % columns;
      const r = (i - c) / columns;
      const visit = (j: number) => {
        if (cells[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      };
      if (c > 0) visit(i - 1);
      if (c + 1 < columns) visit(i + 1);
      if (r > 0) visit(i - columns);
      if (r + 1 < rows) visit(i + columns);
    }
    if (region.length >= minCells) found.push(region);
  }
  // (sort is stable: equal regions stay in raster order)
  return found.sort((a, b) => b.length - a.length);
}

/**
 * The grid corners where a region's outer boundary turns, clockwise on the plate from its top-most, left-most corner.
 * Holes are ignored (splitHoles cuts them open first). The region must have no pinches (removePinches), so every corner
 * on it has one way on; it throws if one has two.
 */
export function outline(region: number[], columns: number): Point[] {
  if (region.length === 0) return [];
  const inside = new Set(region);
  const has = (c: number, r: number) => c >= 0 && c < columns && inside.has(r * columns + c);
  const key = (x: number, y: number) => y * (columns + 1) + x;
  /** Each boundary edge's end, keyed by its start corner; edges run clockwise round the cells. */
  const next = new Map<number, Point>();
  const edge = (x0: number, y0: number, x1: number, y1: number) => {
    if (next.has(key(x0, y0))) throw new Error(`two boundary edges start at corner (${x0}, ${y0}): the region has a pinch`);
    next.set(key(x0, y0), { x: x1, y: y1 });
  };
  for (const i of region) {
    const c = i % columns;
    const r = (i - c) / columns;
    if (!has(c, r - 1)) edge(c, r, c + 1, r);
    if (!has(c + 1, r)) edge(c + 1, r, c + 1, r + 1);
    if (!has(c, r + 1)) edge(c + 1, r + 1, c, r + 1);
    if (!has(c - 1, r)) edge(c, r + 1, c, r);
  }
  // (the top-left corner of the region's first cell in raster order: its way on is that cell's top edge)
  const first = region.reduce((a, b) => Math.min(a, b));
  const start = { x: first % columns, y: Math.floor(first / columns) };
  const corners: Point[] = [];
  let at = start;
  let heading = { x: 0, y: 0 };
  for (let steps = 0; ; steps++) {
    const to = next.get(key(at.x, at.y));
    if (!to || steps > next.size) throw new Error(`the outline breaks off at corner (${at.x}, ${at.y})`);
    const dir = { x: to.x - at.x, y: to.y - at.y };
    if (dir.x !== heading.x || dir.y !== heading.y) corners.push(at);
    heading = dir;
    at = to;
    if (at.x === start.x && at.y === start.y) break;
  }
  return corners;
}

/** Whether any two edges of the closed loop that share no corner cross or touch (the editor's checkFloor rule). */
export const crossesItself = (points: Point[]): boolean => selfCrossing(points) !== null;

/**
 * The closed loop with corners dropped while it stays within epsilon of them: Douglas–Peucker on the two chains either
 * side of the corner farthest from the first. The corners whose indices are `pinned` are always kept. While the result
 * crosses itself, or has fewer than three corners, epsilon is halved, down to MIN_EPSILON.
 */
export function simplify(loop: Point[], epsilon: number, pinned: ReadonlySet<number> = new Set()): Point[] {
  const n = loop.length;
  if (n <= 3) return loop.slice();
  const first = loop[0]!;
  let far = 0;
  for (let i = 1; i < n; i++) if (distance(loop[i]!, first) > distance(loop[far]!, first)) far = i;
  const there = loop.slice(0, far + 1);
  const back = [...loop.slice(far), first];
  const pinThere = there.map((_, i) => pinned.has(i));
  const pinBack = back.map((_, j) => pinned.has((far + j) % n));
  for (let eps = epsilon; ; eps = Math.max(MIN_EPSILON, eps / 2)) {
    const out = [...douglasPeucker(there, eps, pinThere).slice(0, -1), ...douglasPeucker(back, eps, pinBack).slice(0, -1)];
    if ((out.length >= 3 && !crossesItself(out)) || eps <= MIN_EPSILON) return out;
  }
}

/**
 * The 4-connected region cut into pieces with no holes, by vertical grid lines through each hole, so each piece is one
 * floor polygon. Pieces touch along the cuts (cutEnds keeps them touching when simplified), which the editor welds. A cut through a hole opens it to the outside of
 * both sides, and makes no new hole or pinch, so every cut leaves one hole fewer.
 */
export function splitHoles(region: number[], columns: number, rows: number): number[][] {
  const hole = holes(region, columns)[0];
  if (!hole) return [region];
  const cs = hole.map(i => i % columns);
  const c0 = Math.min(...cs);
  // (the line between the hole's middle columns, or along its left side if it is one column wide)
  const cut = c0 + Math.floor((Math.max(...cs) - c0 + 1) / 2);
  const sides = [region.filter(i => i % columns < cut), region.filter(i => i % columns >= cut)];
  return sides.flatMap(side => {
    const mask = new Uint8Array(columns * rows);
    for (const i of side) mask[i] = 1;
    return regions(mask, columns, rows, 1).flatMap(piece => splitHoles(piece, columns, rows));
  });
}

/**
 * The room's walkable floor polygons, in plate px: the MAX_FLOORS largest regions, each in as many pieces as its holes
 * need, simplified with their cuts kept exactly, so neighbouring pieces still meet along them. A piece that can't be made a floor polygon (fewer than three corners, or crossing itself even simplified to
 * MIN_EPSILON) is left out, with a line in `warnings` saying where it is.
 */
export function traceFloor(input: FloorInput, warnings: string[] = []): BundleFloor['polygons'] {
  const { columns, rows, step } = input.grid;
  const [w, h] = input.camera.size;
  const cells = removePinches(walkCells(input), columns, rows);
  const epsilon = (FLOOR_EPSILON * h) / SCENE_HEIGHT;
  const polygons: BundleFloor['polygons'] = [];
  for (const region of regions(cells, columns, rows, MIN_FLOOR_CELLS).slice(0, MAX_FLOORS)) {
    const inRegion = new Set(region);
    for (const piece of splitHoles(region, columns, rows)) {
      const cellCorners = outline(piece, columns);
      const corners = cellCorners.map(p => ({ x: p.x * step, y: p.y * step }));
      // (a grid whose last cells run past the plate's edge would put corners off it)
      const polygon = simplify(corners, epsilon, cutEnds(cellCorners, new Set(piece), inRegion, columns)).map(p => ({ x: clamp(p.x, 0, w), y: clamp(p.y, 0, h) }));
      const problem = polygon.length < 3 ? `has ${polygon.length} corners` : crossesItself(polygon) ? `crosses itself even simplified to ${MIN_EPSILON} px` : null;
      if (!problem) {
        polygons.push(polygon);
        continue;
      }
      const xs = corners.map(p => p.x);
      const ys = corners.map(p => p.y);
      warnings.push(`the floor at plate (${Math.min(...xs)}, ${Math.min(...ys)})-(${Math.max(...xs)}, ${Math.max(...ys)}) ${problem}: it is left out`);
    }
  }
  return polygons;
}

/**
 * The indices of a piece's outline corners (grid corners) at both ends of each straight run that lies partly along a
 * cut: a cell edge with another piece of the same region on its far side. Simplifying keeps them, so the run stays
 * where it is, and each neighbouring piece's corners on it stay on it.
 */
function cutEnds(corners: Point[], piece: ReadonlySet<number>, region: ReadonlySet<number>, columns: number): Set<number> {
  const ends = new Set<number>();
  corners.forEach((a, j) => {
    const k = (j + 1) % corners.length;
    const b = corners[k]!;
    // (pieces are cut apart along vertical grid lines only)
    if (a.x !== b.x || a.x <= 0 || a.x >= columns) return;
    for (let r = Math.min(a.y, b.y); r < Math.max(a.y, b.y); r++) {
      const left = r * columns + a.x - 1;
      const other = piece.has(left) ? left + 1 : left;
      if (region.has(other) && !piece.has(other)) {
        ends.add(j).add(k);
        return;
      }
    }
  });
  return ends;
}

/** The holes in a region: the 4-connected groups of cells not in it that it closes round. */
function holes(region: number[], columns: number): number[][] {
  const cs = region.map(i => i % columns);
  const rs = region.map(i => Math.floor(i / columns));
  // (the region's bounding box with a cell of margin, so everything outside it is one group)
  const c0 = Math.min(...cs) - 1;
  const r0 = Math.min(...rs) - 1;
  const bw = Math.max(...cs) - c0 + 2;
  const bh = Math.max(...rs) - r0 + 2;
  const box = new Uint8Array(bw * bh);
  region.forEach((_, k) => (box[(rs[k]! - r0) * bw + (cs[k]! - c0)] = 1));
  const outside = new Uint8Array(bw * bh);
  for (const i of regions(box.map(v => 1 - v), bw, bh, 1).find(g => g.includes(0)) ?? []) outside[i] = 1;
  const enclosed = box.map((v, i) => (v || outside[i] ? 0 : 1));
  return regions(enclosed, bw, bh, 1).map(g => g.map(i => (r0 + Math.floor(i / bw)) * columns + c0 + (i % bw)));
}

/** Douglas–Peucker on an open chain, keeping both ends and the pinned points. */
function douglasPeucker(chain: Point[], epsilon: number, pinned: boolean[]): Point[] {
  const keep = Uint8Array.from(chain, (_, i) => (i === 0 || i === chain.length - 1 || pinned[i] ? 1 : 0));
  const spans: [number, number][] = [];
  for (let a = 0, b = 1; b < chain.length; b++) {
    if (!keep[b]) continue;
    spans.push([a, b]);
    a = b;
  }
  while (spans.length) {
    const [a, b] = spans.pop()!;
    let worst = -1;
    let most = epsilon;
    for (let i = a + 1; i < b; i++) {
      const d = toSegment(chain[i]!, chain[a]!, chain[b]!);
      if (d > most) {
        most = d;
        worst = i;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    spans.push([a, worst], [worst, b]);
  }
  return chain.filter((_, i) => keep[i]);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** How far p is from segment a-b. */
function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
