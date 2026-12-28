// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { DEEP_FLOOR, pitchedCamera } from '../testing/fixture';
import { FOCAL_PX, Projection } from './projection';

describe('Projection.toPixel', () => {
  it('inverts toWorld on a perspective floor, to well under a pixel', () => {
    const p = new Projection(DEEP_FLOOR);
    for (const [x, y] of [[559, 223], [596, 245], [0, 211], [639, 399], [320, 300]]) {
      const px = p.toPixel(p.toWorld(x, y));
      expect(px.x).toBeCloseTo(x, 0);
      expect(px.y).toBeCloseTo(y, 0);
      expect(Math.abs(px.x - x) + Math.abs(px.y - y)).toBeLessThan(0.2);
    }
  });

  it('inverts toWorld on a flat floor', () => {
    const p = new Projection({ ...DEEP_FLOOR, kind: 'flat', slope: 0, horizonY: 0, meanScale: 200, topY: 0 });
    for (const [x, y] of [[0, 0], [320, 399], [600, 123]]) {
      const px = p.toPixel(p.toWorld(x, y));
      expect(Math.round(px.x)).toBe(x);
      expect(Math.round(px.y)).toBe(y);
    }
  });

  it('gives a row above the floor\'s back edge back on that edge', () => {
    const p = new Projection(DEEP_FLOOR);
    expect(Math.round(p.toPixel(p.toWorld(320, 150)).y)).toBe(DEEP_FLOOR.topY);
  });

  it('fits Screen::scaleAt to the row', () => {
    const p = new Projection(DEEP_FLOOR);
    expect(p.scaleAt(230)).toBeCloseTo(92.59, 2);
    expect(new Projection({ ...DEEP_FLOOR, kind: 'flat' }).scaleAt(230)).toBe(DEEP_FLOOR.meanScale);
  });
});

describe('Projection\'s centre column', () => {
  it('centres a wide scene\'s projection on its middle column', () => {
    const p = new Projection({ ...DEEP_FLOOR, centerX: 512 });
    expect(p.centerX).toBe(512);
    expect(p.toWorld(512, 300).x).toBe(0);
    expect(p.toPixel(p.toWorld(900, 300)).x).toBeCloseTo(900, 1); // (toWorld rounds to a millimetre)
    const flat = new Projection({ ...DEEP_FLOOR, kind: 'flat', centerX: 512 });
    expect(flat.toWorld(512, 300).x).toBe(0);
    expect(flat.toPixel(flat.toWorld(900, 300)).x).toBeCloseTo(900, 1);
  });

  it('without centerX, maps every pixel as before', () => {
    const today: Record<string, { x: number; z: number }> = {
      '0,300': { x: -6.53, z: -4.147 }, '320,250': { x: 0, z: -8.822 }, '639,470': { x: 3.263, z: 1.491 },
    };
    const p = new Projection(DEEP_FLOOR);
    expect(p.centerX).toBe(320);
    for (const [x, y] of [[0, 300], [320, 250], [639, 470]]) expect(p.toWorld(x, y)).toEqual(today[`${x},${y}`]);
  });
});

describe('Projection\'s default projection, without centerX', () => {
  it('pins a perspective floor\'s toPixel', () => {
    const p = new Projection(DEEP_FLOOR);
    expect(p.toPixel({ x: 0, z: 0 })).toEqual({ x: 320, y: 399 });
    expect(p.toPixel({ x: -3, z: -4 })).toEqual({ x: 171.05272455876116, y: 302.2452120867207 });
    expect(p.toPixel({ x: 2.5, z: 1 })).toEqual({ x: 544.8993324926489, y: 442.82776486384716 });
  });

  it('pins a flat screen\'s toWorld and toPixel', () => {
    const p = new Projection({ ...DEEP_FLOOR, kind: 'flat', slope: 0, horizonY: 0, meanScale: 200, topY: 0 });
    expect(p.toWorld(100, 300)).toEqual({ x: -3.52, z: -3.168 });
    expect(p.toPixel({ x: 0, z: 0 })).toEqual({ x: 320, y: 399 });
    expect(p.toPixel({ x: -3, z: -4 })).toEqual({ x: 132.5, y: 274 });
    expect(p.toPixel({ x: 2.5, z: 1 })).toEqual({ x: 476.25, y: 430.25 });
  });
});

describe('Projection with a scene camera', () => {
  it('without a camera is the level camera it always was', () => {
    const p = new Projection(DEEP_FLOOR);
    expect(p.focal()).toBe(FOCAL_PX);
    expect(p.depthFactor(300)).toBeCloseTo(FOCAL_PX / (300 - DEEP_FLOOR.horizonY), 9);
    expect(p.groundDistance(300)).toBeCloseTo(FOCAL_PX * p.unitsPerPixel(300), 9);
    expect(p.groundOf(300, 7.5)).toBe(7.5);
  });

  it('with a pitched camera measures depth by focalPx / cos(pitch), and width as before', () => {
    const p = new Projection({ ...DEEP_FLOOR, camera: { focalPx: 514.7, pitch: 14 } });
    const F = 514.7 / Math.cos((14 * Math.PI) / 180);
    expect(p.focal()).toBeCloseTo(F, 9);
    expect(p.depthFactor(300)).toBeCloseTo(F / (300 - DEEP_FLOOR.horizonY), 9);
    expect(p.unitsPerPixel(300)).toBe(new Projection(DEEP_FLOOR).unitsPerPixel(300));
    for (const [x, y] of [[0, 211], [320, 300], [639, 399]]) expect(p.toPixel(p.toWorld(x, y)).y).toBeCloseTo(y, 0);
  });

  it('agrees with a true pitched pinhole camera on ground distance, rows and camera depth', () => {
    const cam = pitchedCamera({ height: 5, pitch: 20, focalPx: 500 });
    const p = new Projection(cam.metric);
    for (const y of [270, 330, 400, 470]) {
      expect(p.groundDistance(y)).toBeCloseTo(cam.groundAt(y), 6);
      expect(p.rowAtGround(cam.groundAt(y))).toBeCloseTo(y, 6);
      expect(p.groundOf(y, cam.depthAt(y))).toBeCloseTo(cam.groundAt(y), 6);
      expect(p.groundOf(y - 80, cam.wallDepth(y - 80, 4))).toBeCloseTo(4, 6); // a wall 4 m away, seen above the floor
    }
  });

  it('puts a ground distance behind the camera\'s horizon at no row, and a flat floor has none', () => {
    const p = new Projection(DEEP_FLOOR);
    expect(p.rowAtGround(0)).toBe(Infinity);
    const flat = new Projection({ ...DEEP_FLOOR, kind: 'flat' });
    for (const f of [() => flat.groundDistance(300), () => flat.groundOf(300, 1), () => flat.rowAtGround(1)]) {
      expect(f).toThrow('a flat floor has no ground distance');
    }
  });
});
