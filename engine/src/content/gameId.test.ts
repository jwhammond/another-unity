// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { GAME_ID, isOwnGameId, newGameIdProblem } from './gameId';

describe('game ids', () => {
  it('a new game is a letter, then lowercase letters, digits and -; never unity or demo', () => {
    for (const id of ['mine', 'a', 'kessa-2', 'e2e-editor']) expect(newGameIdProblem(id), id).toBeUndefined();
    for (const id of ['', 'Big', '1st', '-a', 'a_b', '../x', 'a/b', 'a.b']) expect(newGameIdProblem(id), id).toMatch(/not a game id/);
    expect(newGameIdProblem('unity')).toMatch(/lifted game/);
    expect(newGameIdProblem('demo')).toMatch(/built-in demo/);
  });

  it('every new game is one of ours to open; unity, demo and paths are not', () => {
    for (const id of ['mine', 'a', 'kessa-2', 'e2e-editor', 'old_game', 'view-test-123']) expect(isOwnGameId(id), id).toBe(true);
    for (const id of ['unity', 'demo', '', '..', '../unity', 'a/b', 'a.b', 'Mine']) expect(isOwnGameId(id), id).toBe(false);
    expect(GAME_ID.test('demo')).toBe(true);
  });
});
