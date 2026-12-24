// SPDX-License-Identifier: GPL-3.0-or-later
import { isOwnGameId } from '@another-unity/engine/gameId';

/**
 * The games under games/ that the dev server offers, from their game.yaml glob keys: those with a game id (gameId.ts), less unity,
 * which has a module of its own, and demo, the built-in one.
 */
export function devGameIds(gameYamlKeys: string[]): string[] {
  return gameYamlKeys
    .map(key => /\/games\/([^/]+)\/game\.yaml$/.exec(key)?.[1])
    .filter((id): id is string => id !== undefined && isOwnGameId(id))
    .sort();
}
