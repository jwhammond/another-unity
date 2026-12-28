// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * An estimated (relative) depth map's calibration (Plan 39): a monotone curve from the estimate's value `v` to the floor row, fitted
 * on samples of the open floor, where each pixel's front row is its own row. The forms, in order of preference: the spec's
 * `R = a + b/(v + c)`, its limit as `c → ∞` the line `R = a + b·v` (Depth Anything's affine disparity), and an isotonic fit when
 * neither follows the floor.
 */

export type RelativeFit =
  | { kind: 'curve'; a: number; b: number; c: number }
  | { kind: 'line'; a: number; b: number }
  | { kind: 'isotonic'; knots: [number, number][] };

/** A sample of the open floor: the estimate's value at a pixel and that pixel's own screen row. */
export interface FloorSample { v: number; row: number }

/** The bins the samples are pooled into: equal in `v` over the samples' 0.1st to 99.9th percentile, values outside in the end bins. */
const BINS = 256;
const BIN_LO = 0.001;
const BIN_HI = 0.999;
/** A bin with fewer samples than this is not a point (unless too few bins have that many). */
const MIN_BIN = 8;
/** The fewest points a fit is trusted with. */
const MIN_POINTS = 4;
/** A point further than this from the first fit is left out of the refit, in rows. */
const DISCARD = 3;
/** Above this (the better form's 90th percentile over the points, in rows), an isotonic fit is tried. */
const ISOTONIC_ABOVE = 3;
/** ...and taken when it is at least this much better, in rows. */
const ISOTONIC_GAIN = 1;
/** The curve is taken over the line only when its 90th percentile is better by this much, in rows. */
const CURVE_GAIN = 0.5;
/** The curve's `c` is searched as `−lowest + span·t` with t over this range, evenly in log t; at its top the curve is the line. */
const T_MIN = 1e-3;
const T_MAX = 1e3;
const T_STEPS = 48;

/** A fit that hides nothing: every value's front row is 0. */
const NOTHING: RelativeFit = { kind: 'line', a: 0, b: 0 };

/**
 * The fit to the open floor's samples. The samples are binned by `v` into 256 equal bins over their 0.1st to 99.9th percentile
 * (values outside go in the end bins), each bin with 8 or more samples one point (its median `v` and median row). The curve
 * (searching `c` with `v + c > 0` for every sample, so its pole is past the floor's lowest value; `a` and `b` by least squares for
 * each) and the line are each refitted once without the points more than 3 rows off. The curve is taken when its points' 90th
 * percentile beats the line's by half a row, and treated as the line when its search ends at the top of its range. If the one taken
 * is above 3 rows and an isotonic fit of the points (increasing or decreasing as the line's slope says) is at least 1 row better,
 * that is taken. With fewer than four points, a fit that hides nothing (its map's floor report is the floor's own rows).
 */
export function fitRelative(samples: FloorSample[]): RelativeFit {
  const { points, lowest } = binned(samples);
  if (points.length < MIN_POINTS) return NOTHING;

  const line = refitted(points, fitLine);
  const curve = refitted(points, pts => fitCurve(pts, lowest));
  const lineP90 = p90Of(points, line);
  const curveP90 = curve.kind === 'curve' ? p90Of(points, curve) : Infinity;
  const [best, bestP90] = curveP90 < lineP90 - CURVE_GAIN ? [curve, curveP90] : [line, lineP90];
  if (bestP90 <= ISOTONIC_ABOVE) return best;

  const isotonic = fitIsotonic(points, line.kind === 'line' && line.b < 0 ? -1 : 1);
  return p90Of(points, isotonic) <= bestP90 - ISOTONIC_GAIN ? isotonic : best;
}

/**
 * The fit's row for a value. A curve past its pole (`v + c ≤ 0`, beyond the samples' lowest value) gives the limit at the pole,
 * ±Infinity, for the caller to clamp. An isotonic fit is linear between its knots and clamped at the ends.
 */
export function applyFit(fit: RelativeFit, v: number): number {
  switch (fit.kind) {
    case 'line':
      return fit.a + fit.b * v;
    case 'curve': {
      const x = v + fit.c;
      if (x > 0) return fit.a + fit.b / x;
      return fit.b === 0 ? fit.a : fit.b < 0 ? -Infinity : Infinity;
    }
    case 'isotonic': {
      const k = fit.knots;
      if (k.length === 0) return 0;
      if (v <= k[0]![0]) return k[0]![1];
      for (let i = 1; i < k.length; i++) {
        const [v1, r1] = k[i]!;
        if (v <= v1) {
          const [v0, r0] = k[i - 1]!;
          return v1 === v0 ? r1 : r0 + ((r1 - r0) * (v - v0)) / (v1 - v0);
        }
      }
      return k[k.length - 1]![1];
    }
  }
}

type Point = { v: number; row: number };

/**
 * The bins' points, by increasing `v`: those with 8 or more samples, or every non-empty bin when fewer than four have that many; and
 * the samples' lowest value.
 */
function binned(samples: FloorSample[]): { points: Point[]; lowest: number } {
  const finite = samples.filter(s => Number.isFinite(s.v) && Number.isFinite(s.row));
  if (finite.length === 0) return { points: [], lowest: 0 };
  const vs = finite.map(s => s.v).sort((a, b) => a - b);
  const lo = vs[Math.floor(BIN_LO * (vs.length - 1))]!;
  const hi = vs[Math.ceil(BIN_HI * (vs.length - 1))]!;
  const bins: FloorSample[][] = Array.from({ length: BINS }, () => []);
  const span = hi - lo;
  const binOf = (v: number) => (span > 0 ? Math.min(BINS - 1, Math.max(0, Math.floor(((v - lo) / span) * BINS))) : 0);
  for (const s of finite) bins[binOf(s.v)]!.push(s);

  const point = (bin: FloorSample[]): Point => ({ v: median(bin.map(s => s.v)), row: median(bin.map(s => s.row)) });
  const full = bins.filter(b => b.length >= MIN_BIN);
  const points = (full.length >= MIN_POINTS ? full : bins.filter(b => b.length > 0)).map(point);
  return { points, lowest: vs[0]! };
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2;
}

/** A form's least-squares fit to points (null when it has none, as a line through points of one value). */
type Fitter = (points: Point[]) => RelativeFit | null;

/** The form's fit, refitted once without the points more than 3 rows off it (when enough are left); NOTHING when it has none. */
function refitted(points: Point[], fitter: Fitter): RelativeFit {
  const first = fitter(points);
  if (!first) return NOTHING;
  const kept = points.filter(p => Math.abs(applyFit(first, p.v) - p.row) <= DISCARD);
  if (kept.length === points.length || kept.length < MIN_POINTS) return first;
  return fitter(kept) ?? first;
}

/** Least squares of row on x: `row ≈ a + b·x`, with its sum of squared residuals; null when x doesn't vary. */
function leastSquares(points: Point[], x: (v: number) => number): { a: number; b: number; sse: number } | null {
  const n = points.length;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += x(p.v);
    my += p.row;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = x(p.v) - mx;
    sxx += dx * dx;
    sxy += dx * (p.row - my);
  }
  if (!(sxx > 0)) return null;
  const b = sxy / sxx;
  const a = my - b * mx;
  let sse = 0;
  for (const p of points) sse += (a + b * x(p.v) - p.row) ** 2;
  return { a, b, sse };
}

function fitLine(points: Point[]): RelativeFit | null {
  const ls = leastSquares(points, v => v);
  return ls && { kind: 'line', a: ls.a, b: ls.b };
}

/**
 * The curve `R = a + b/(v + c)` with the least squared error: `c = −lowest + span·t`, so `v + c > 0` for every value from `lowest`
 * (the samples', not only these points': a refit's points may have lost the lowest bins), `span` the points' range of `v`. t is
 * searched on a log grid from 1e-3 to 1e3 and refined by golden section around the grid's best; `a` and `b` by least squares at each
 * `c`. Null when the grid's best is its top, where the curve is the line.
 */
function fitCurve(points: Point[], lowest: number): RelativeFit | null {
  const span = points[points.length - 1]!.v - points[0]!.v;
  if (!(span > 0)) return null;
  const cOf = (u: number) => -lowest + span * Math.exp(u);
  const sseOf = (u: number) => {
    const c = cOf(u);
    return leastSquares(points, v => 1 / (v + c))?.sse ?? Infinity;
  };

  const u0 = Math.log(T_MIN);
  const du = (Math.log(T_MAX) - u0) / T_STEPS;
  let best = 0;
  let bestSse = Infinity;
  for (let i = 0; i <= T_STEPS; i++) {
    const sse = sseOf(u0 + i * du);
    if (sse < bestSse) {
      best = i;
      bestSse = sse;
    }
  }
  if (!Number.isFinite(bestSse) || best === T_STEPS) return null;

  // golden section on the grid's best step and its neighbours
  const g = (Math.sqrt(5) - 1) / 2;
  let a = u0 + Math.max(0, best - 1) * du;
  let b = u0 + Math.min(T_STEPS, best + 1) * du;
  let x1 = b - g * (b - a);
  let x2 = a + g * (b - a);
  let f1 = sseOf(x1);
  let f2 = sseOf(x2);
  for (let i = 0; i < 40; i++) {
    if (f1 < f2) {
      b = x2;
      x2 = x1;
      f2 = f1;
      x1 = b - g * (b - a);
      f1 = sseOf(x1);
    } else {
      a = x1;
      x1 = x2;
      f1 = f2;
      x2 = a + g * (b - a);
      f2 = sseOf(x2);
    }
  }
  const u = (a + b) / 2;
  const c = cOf(u);
  const ls = leastSquares(points, v => 1 / (v + c));
  return ls && { kind: 'curve', a: ls.a, b: ls.b, c };
}

/**
 * Pool-adjacent-violators over the points (by increasing `v`, each weighing the same), non-decreasing in row for `direction` 1 and
 * non-increasing for −1. The knots are each pooled block's first and last point at the block's mean row.
 */
function fitIsotonic(points: Point[], direction: 1 | -1): RelativeFit {
  const blocks: { sum: number; count: number; first: number; last: number }[] = [];
  for (const p of points) {
    blocks.push({ sum: direction * p.row, count: 1, first: p.v, last: p.v });
    while (blocks.length > 1) {
      const top = blocks[blocks.length - 1]!;
      const below = blocks[blocks.length - 2]!;
      if (below.sum / below.count <= top.sum / top.count) break;
      blocks.pop();
      below.sum += top.sum;
      below.count += top.count;
      below.last = top.last;
    }
  }
  const knots: [number, number][] = [];
  for (const b of blocks) {
    const row = (direction * b.sum) / b.count;
    knots.push([b.first, row]);
    if (b.last !== b.first) knots.push([b.last, row]);
  }
  return { kind: 'isotonic', knots };
}

/** The 90th percentile of the points' distance from the fit, in rows. */
function p90Of(points: Point[], fit: RelativeFit): number {
  const errors = points.map(p => Math.abs(applyFit(fit, p.v) - p.row)).sort((a, b) => a - b);
  return errors[Math.ceil(errors.length * 0.9) - 1]!;
}
