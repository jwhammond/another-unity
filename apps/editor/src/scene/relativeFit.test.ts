// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { applyFit, fitRelative } from './relativeFit';

/** mulberry32: a small seeded generator, uniform in [0, 1). */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 20 000 samples of whole values from `lo` to `hi` (as an 8-bit estimate has them), each row `row(v)` with noise uniform ±1 row. */
function samplesOf(row: (v: number) => number, lo: number, hi: number, seed = 39): { v: number; row: number }[] {
  const random = seeded(seed);
  return Array.from({ length: 20000 }, () => {
    const v = lo + Math.floor(random() * (hi - lo + 1));
    return { v, row: row(v) + (random() * 2 - 1) };
  });
}

const curve = (v: number) => 470 - 9000 / (v + 40);
const line = (v: number) => 100 + 1.4 * v;

describe('fitRelative', () => {
  it("recovers the spec's curve from noisy floor samples", () => {
    const fit = fitRelative(samplesOf(curve, 0, 255));
    for (const v of [10, 100, 200]) expect(Math.abs(applyFit(fit, v) - curve(v)), `at v ${v}`).toBeLessThan(1.5);
  });

  it('recovers an affine disparity', () => {
    const fit = fitRelative(samplesOf(line, 0, 255));
    expect(fit.kind).toBe('line');
    for (const v of [20, 150, 250]) expect(Math.abs(applyFit(fit, v) - line(v)), `at v ${v}`).toBeLessThan(0.5);
  });

  it('recovers a decreasing curve (an estimate where larger is further)', () => {
    const far = (v: number) => 150 + 20000 / (v + 60);
    const fit = fitRelative(samplesOf(far, 0, 255));
    expect(fit.kind).not.toBe('isotonic');
    for (const v of [10, 100, 200]) expect(Math.abs(applyFit(fit, v) - far(v)), `at v ${v}`).toBeLessThan(1.5);
  });

  it('falls back to an isotonic fit for a monotone curve neither form fits', () => {
    const fit = fitRelative(samplesOf(v => (v < 128 ? 300 + 0.1 * v : 400 + 0.1 * (v - 128)), 0, 255));
    expect(fit.kind).toBe('isotonic');
    expect(Math.abs(applyFit(fit, 60) - 306)).toBeLessThan(2);
    expect(Math.abs(applyFit(fit, 200) - 407)).toBeLessThan(2);
  });

  /** 5 % more samples, all at v 128, 60 to 100 rows above the floor's row there. */
  const pillarOn = (row: (v: number) => number) => {
    const random = seeded(7);
    return Array.from({ length: 1000 }, () => ({ v: 128, row: row(128) - 60 - 40 * random() }));
  };

  // (without the refit, the pillar's bin pulls either fit about 0.3 rows off)
  it('ignores a pillar standing on the floor', () => {
    const fit = fitRelative([...samplesOf(line, 0, 255), ...pillarOn(line)]);
    expect(fit.kind).toBe('line');
    for (const v of [20, 150, 250]) expect(Math.abs(applyFit(fit, v) - line(v)), `at v ${v}`).toBeLessThan(0.15);
  });

  it('ignores a pillar standing on a curved floor', () => {
    const fit = fitRelative([...samplesOf(curve, 0, 255), ...pillarOn(curve)]);
    expect(fit.kind).toBe('curve');
    for (const v of [10, 100, 200]) expect(Math.abs(applyFit(fit, v) - curve(v)), `at v ${v}`).toBeLessThan(0.15);
  });

  it("keeps a curve's pole below every floor sample, even when the refit drops the lowest bins", () => {
    // a curve with its pole at v 15, sampled from 20, and junk at v 0 to 19 standing 100 rows above the floor's far edge: the
    // first fit's pole is below 0, the refit drops the junk's bins, and the curve's pole must not move up past them
    const random = seeded(11);
    const junk = Array.from({ length: 2000 }, () => ({ v: Math.floor(random() * 20), row: 200 + 10 * random() }));
    const fit = fitRelative([...samplesOf(v => 470 - 900 / (v - 15), 20, 255), ...junk]);
    if (fit.kind === 'curve') expect(fit.c).toBeGreaterThan(0);
    for (let v = 0; v <= 255; v++) expect(Number.isFinite(applyFit(fit, v)), `at v ${v}`).toBe(true);
  });

  it("doesn't let stray values squeeze the floor into one bin", () => {
    const fit = fitRelative([...samplesOf(line, 100, 160), { v: 0, row: 300 }, { v: 65535, row: 300 }]);
    for (const v of [110, 130, 150]) expect(Math.abs(applyFit(fit, v) - line(v)), `at v ${v}`).toBeLessThan(0.5);
  });

  it('fits a decreasing isotonic curve', () => {
    const fit = fitRelative(samplesOf(v => (v < 128 ? 400 - 0.1 * v : 300 - 0.1 * (v - 128)), 0, 255));
    expect(fit.kind).toBe('isotonic');
    expect(Math.abs(applyFit(fit, 60) - 394)).toBeLessThan(2);
    expect(Math.abs(applyFit(fit, 200) - 292.8)).toBeLessThan(2);
  });

  it("keeps the line when an isotonic fit isn't a row better", () => {
    // 5 rows above and below the line in turn: neither fits within 3 rows, and pooling can't straighten it
    const fit = fitRelative(samplesOf(v => 300 + 0.1 * v + (v % 2 ? 5 : -5), 0, 255));
    expect(fit).toMatchObject({ kind: 'line' });
    if (fit.kind === 'line') expect(Math.abs(fit.b - 0.1)).toBeLessThan(0.01);
  });

  it('hides nothing when there is too little floor to fit', () => {
    const three = Array.from({ length: 30 }, (_, i) => ({ v: i % 3, row: 300 + (i % 3) }));
    for (const samples of [[], [{ v: 5, row: 300 }], Array.from({ length: 50 }, () => ({ v: 5, row: 300 })), three]) {
      const fit = fitRelative(samples);
      expect(applyFit(fit, 5)).toBe(0);
      expect(applyFit(fit, 200)).toBe(0);
    }
  });
});

describe('applyFit', () => {
  it('evaluates a line and a curve', () => {
    expect(applyFit({ kind: 'line', a: 100, b: 2 }, 10)).toBe(120);
    expect(applyFit({ kind: 'curve', a: 470, b: -9000, c: 40 }, 50)).toBe(370);
  });

  it("gives a curve's limit past its pole", () => {
    expect(applyFit({ kind: 'curve', a: 470, b: -9000, c: 40 }, -40)).toBe(-Infinity);
    expect(applyFit({ kind: 'curve', a: 470, b: -9000, c: 40 }, -100)).toBe(-Infinity);
    expect(applyFit({ kind: 'curve', a: 150, b: 20000, c: 60 }, -70)).toBe(Infinity);
  });

  it('is linear between isotonic knots and clamped at the ends', () => {
    const fit = { kind: 'isotonic' as const, knots: [[10, 300], [20, 300], [30, 340], [50, 360]] as [number, number][] };
    expect(applyFit(fit, 0)).toBe(300);
    expect(applyFit(fit, 15)).toBe(300);
    expect(applyFit(fit, 25)).toBe(320);
    expect(applyFit(fit, 40)).toBe(350);
    expect(applyFit(fit, 50)).toBe(360);
    expect(applyFit(fit, 99)).toBe(360);
  });
});
