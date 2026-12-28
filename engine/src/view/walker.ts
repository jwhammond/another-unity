// SPDX-License-Identifier: GPL-3.0-or-later
import type { Vec2 } from '../content/types';
import { DEFAULT_WALK_SPEED } from '../content/walking';

/** The default walking pace (DEFAULT_WALK_SPEED), in metres a second; Stage.walk uses walkSpeedOf(rules), the game's own if set. */
export const WALK_SPEED = DEFAULT_WALK_SPEED;

/** How many times faster a walk goes while the player holds Shift to hurry. */
export const HURRY = 2.5;

/** Moves along a route's corners as presentation time passes. */
export class Walker {
  /** The direction of travel, as a rotation about y (0 faces +z). */
  heading = 0;
  private pos: Vec2;
  private next = 0;
  private metres = 0;

  constructor(from: Vec2, private readonly points: Vec2[], private readonly speed = WALK_SPEED) {
    this.pos = { ...from };
  }

  get position(): Vec2 {
    return { ...this.pos };
  }

  /** Metres of ground (world x/z) it has moved since it was made: what a strided card's walk is stepped by. */
  get travelled(): number {
    return this.metres;
  }

  get done(): boolean {
    return this.next >= this.points.length;
  }

  advance(dt: number): void {
    let left = this.speed * Math.max(0, dt);
    while (left > 0 && !this.done) {
      const target = this.points[this.next];
      const dx = target.x - this.pos.x;
      const dz = target.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 1e-9) this.heading = Math.atan2(dx, dz);
      if (d <= left) {
        this.pos = { ...target };
        this.next++;
        this.metres += d;
        left -= d;
      } else {
        this.pos = { x: this.pos.x + (dx / d) * left, z: this.pos.z + (dz / d) * left };
        this.metres += left;
        left = 0;
      }
    }
  }
}

/** Seconds a routed character has to stay put to count as stopped: a frame drawn between two sim ticks is not a stop. */
export const STILL_SECONDS = 0.1;

/**
 * Follows a routed character where the simulation has it, frame by frame: which way it went, and whether it has stopped. The sim
 * moves it a tick at a time; a frame drawn between ticks puts it part way along the last tick's step (`sim`, `between`), so it
 * glides as a Walker does rather than stepping at the tick rate.
 */
export class RouteFollower {
  /** The direction of its last step, as a rotation about y (0 faces +z), as Walker's. */
  heading = 0;
  private pos: Vec2;
  /** Seconds since it last moved; one just put down is standing. */
  private still = STILL_SECONDS;
  private metres = 0;
  /** Where the sim had it as its last tick began and ended, and that tick; null until `sim` is first told. */
  private from: Vec2;
  private to: Vec2;
  private tick: number | null = null;

  constructor(at: Vec2) {
    this.pos = { ...at };
    this.from = { ...at };
    this.to = { ...at };
  }

  /** The sim has it at `at` as of tick `tick`. */
  sim(at: Vec2, tick: number): void {
    const last = this.tick;
    this.tick = tick;
    if (last !== null && tick > last) {
      // (several ticks since the last frame: the step drawn is the last of them, along the line from where it was)
      const k = (tick - last - 1) / (tick - last);
      this.from = lerp(this.to, at, k);
      this.to = { ...at };
    } else if (last === null || tick < last || at.x !== this.to.x || at.z !== this.to.z) {
      // (the first it hears, a load that put the clock back, or a move between ticks (alter at): it is just there)
      this.from = { ...at };
      this.to = { ...at };
    }
  }

  /** Where to draw it `alpha` (0 to 1, FixedLoop's) of a tick after the sim's last tick: that far along the tick's step. */
  between(alpha: number): Vec2 {
    return lerp(this.from, this.to, Math.min(1, Math.max(0, alpha)));
  }

  get position(): Vec2 {
    return { ...this.pos };
  }

  get done(): boolean {
    return this.still >= STILL_SECONDS;
  }

  /** Metres of ground (world x/z) it has moved since it last set off: a stop (done), or `restart`, starts the count again. */
  get travelled(): number {
    return this.metres;
  }

  /** Counts `travelled` from here: the walk cycle of one that has just stood up starts at its beginning. */
  restart(): void {
    this.metres = 0;
  }

  follow(to: Vec2, dt: number): void {
    const dx = to.x - this.pos.x;
    const dz = to.z - this.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > 1e-9) {
      if (this.done) this.metres = 0;
      this.metres += d;
      this.heading = Math.atan2(dx, dz);
      this.pos = { ...to };
      this.still = 0;
    } else {
      this.still += Math.max(0, dt);
    }
  }
}

function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}
