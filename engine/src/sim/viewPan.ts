// SPDX-License-Identifier: GPL-3.0-or-later
/** Where the view of a wide scene (Plan 43) is panned to keep the leader in it, and how it eases there: the stage's rule, and a cutscene preview's. */

/** The view's width in scene pixels: a wide scene pans it across. */
export const VIEW_WIDTH = 640;
/** The leader is kept this far inside either edge of the view. */
export const PAN_MARGIN = 160;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** The pan nearest `current` that keeps the leader inside the view's margins, within a scene `width` wide. */
export function panTarget(leaderX: number, current: number, width: number): number {
  const nearest = clamp(current, leaderX - (VIEW_WIDTH - PAN_MARGIN), leaderX - PAN_MARGIN);
  return clamp(nearest, 0, width - VIEW_WIDTH);
}

/** Per second: the gap to the target closes by 1 − e^(−PAN_RATE·dt). */
export const PAN_RATE = 4;

/** `current` moved toward `target` over `dt` seconds; within half a pixel it lands on it. */
export function easePan(current: number, target: number, dt: number): number {
  const next = current + (target - current) * (1 - Math.exp(-PAN_RATE * dt));
  return Math.abs(target - next) < 0.5 ? target : next;
}
