// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { devGameIds } from './devGames';

describe('devGameIds', () => {
  it('devGameIds drops unity and sorts', () => {
    const keys = ['zeta', 'unity', 'alpha-2'].map(id => `../../../../games/${id}/game.yaml`);
    expect(devGameIds(keys)).toEqual(['alpha-2', 'zeta']);
    expect(devGameIds([])).toEqual([]);
  });

  it('drops demo (the built-in one shadows it) and folders without a game id', () => {
    const keys = ['mine', 'demo', 'Upper', 'with.dot', 'old_game'].map(id => `../../../../games/${id}/game.yaml`);
    expect(devGameIds(keys)).toEqual(['mine', 'old_game']);
  });
});
