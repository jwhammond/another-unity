// SPDX-License-Identifier: GPL-3.0-or-later
import type { GameRules } from './types';

/** Metres a second a game's characters walk at when its rules set no walkSpeed. */
export const DEFAULT_WALK_SPEED = 2;

/** The game's walking speed, m/s. */
export function walkSpeedOf(rules: Pick<GameRules, 'walkSpeed'>): number {
  return rules.walkSpeed ?? DEFAULT_WALK_SPEED;
}
