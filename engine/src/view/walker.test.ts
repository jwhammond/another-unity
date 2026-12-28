// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { Projection } from '../content/projection';
import { pitchedCamera } from '../testing/fixture';
import { strideFrame } from './actors';
import { HURRY, RouteFollower, STILL_SECONDS, WALK_SPEED, Walker } from './walker';

describe('RouteFollower', () => {
  it('follows the sim\'s positions, faces the way it goes, and is still only once it hasn\'t moved for a moment', () => {
    const f = new RouteFollower({ x: 0, z: 0 });
    f.follow({ x: 0.1, z: 0 }, 1 / 60);
    expect(f.position).toEqual({ x: 0.1, z: 0 });
    expect(f.heading).toBeCloseTo(Math.PI / 2);
    expect(f.done).toBe(false);
    f.follow({ x: 0.1, z: 0 }, 0.05);
    expect(f.done).toBe(false);
    f.follow({ x: 0.1, z: 0 }, STILL_SECONDS);
    expect(f.done).toBe(true);
  });

  it('counts still frames together: two of half the time make a stop', () => {
    const f = new RouteFollower({ x: 0, z: 0 });
    f.follow({ x: 0, z: 0.1 }, 1 / 60);
    f.follow({ x: 0, z: 0.1 }, STILL_SECONDS / 2);
    expect(f.done).toBe(false);
    f.follow({ x: 0, z: 0.1 }, STILL_SECONDS / 2);
    expect(f.done).toBe(true);
  });

  it('draws a frame between two sim ticks part way along the step between them, by the loop\'s alpha', () => {
    const f = new RouteFollower({ x: 0, z: 0 });
    f.sim({ x: 0, z: 0 }, 10);
    expect(f.between(0.5)).toEqual({ x: 0, z: 0 });
    f.sim({ x: 0.1, z: 0 }, 11);
    expect(f.between(0)).toEqual({ x: 0, z: 0 });
    expect(f.between(0.25)).toEqual({ x: 0.025, z: 0 });
    expect(f.between(1)).toEqual({ x: 0.1, z: 0 });
    // (an alpha out of range is held to the step)
    expect(f.between(2)).toEqual({ x: 0.1, z: 0 });
    // (the same tick again changes nothing)
    f.sim({ x: 0.1, z: 0 }, 11);
    expect(f.between(0.5)).toEqual({ x: 0.05, z: 0 });
  });

  it('draws only the last tick\'s step when a frame saw several, and no step for a move without a tick or a clock put back', () => {
    const f = new RouteFollower({ x: 0, z: 0 });
    f.sim({ x: 0, z: 0 }, 10);
    f.sim({ x: 0.3, z: 0 }, 13);
    expect(f.between(0).x).toBeCloseTo(0.2);
    expect(f.between(0.5).x).toBeCloseTo(0.25);
    // (alter at, or anything else that puts it somewhere between ticks: it is there)
    f.sim({ x: 5, z: 5 }, 13);
    expect(f.between(0)).toEqual({ x: 5, z: 5 });
    // (a load: the clock goes back)
    f.sim({ x: 1, z: 1 }, 4);
    expect(f.between(0)).toEqual({ x: 1, z: 1 });
  });
});

describe('distance walked', () => {
  // (a pitched camera, Plan 39's fixture: toWorld gives ground metres toward the camera as well as across)
  const cam = pitchedCamera({ height: 5, pitch: 20, focalPx: 500 });
  const p = new Projection(cam.metric);
  it('counts ground metres through the projection, the same frame at the same distance at either speed, on near and far rows', () => {
    for (const row of [280, 440]) {
      const from = p.toWorld(320, row);
      const to = p.toWorld(320, row + 12);
      const ground = Math.hypot(to.x - from.x, to.z - from.z);
      expect(ground).toBeGreaterThan(0.05);
      expect(ground).toBeCloseTo(Math.abs(cam.groundAt(row) - cam.groundAt(row + 12)), 2);
      for (const speed of [WALK_SPEED, WALK_SPEED * HURRY]) {
        const w = new Walker(from, [to], speed);
        w.advance(ground / 2 / speed);
        expect(w.travelled).toBeCloseTo(ground / 2, 6);
        expect(strideFrame(w.travelled, 1.6, 8)).toBe(strideFrame(ground / 2, 1.6, 8));
      }
      // (toward the camera a row is deeper than it is wide: the width-only measure would be wrong)
      expect(ground).not.toBeCloseTo(12 * p.unitsPerPixel(row), 2);
    }
  });

  it('counts a walk\'s metres round its corners, and none past its end', () => {
    const w = new Walker({ x: 0, z: 0 }, [{ x: 0.3, z: 0 }, { x: 0.3, z: 0.4 }], 1);
    w.advance(0.5);
    expect(w.travelled).toBeCloseTo(0.5, 6);
    w.advance(10);
    expect(w.travelled).toBeCloseTo(0.7, 6);
  });

  it('counts a route follower\'s metres from when it last set off', () => {
    const f = new RouteFollower({ x: 0, z: 0 });
    f.follow({ x: 0.3, z: 0 }, 1 / 60);
    f.follow({ x: 0.3, z: 0.4 }, 1 / 60);
    expect(f.travelled).toBeCloseTo(0.7, 6);
    f.follow({ x: 0.3, z: 0.4 }, STILL_SECONDS);
    f.follow({ x: 0.5, z: 0.4 }, 1 / 60);
    expect(f.travelled).toBeCloseTo(0.2, 6);
  });
});
