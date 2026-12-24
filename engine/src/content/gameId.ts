// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The ids of the games under games/, one rule for every tool that names one (editor:new, the editor's dev server, its view
 * build, the game app's dev list). Dependency-free: Node scripts, vite configs and the browser all import it.
 */

/** games/unity: the lifted A Final Unity, which the editor never makes, opens or shows. */
export const LIFTED_GAME = 'unity';
/** The game app's built-in demo, which a games/demo would be shadowed by. */
export const DEMO_GAME = 'demo';

/** A new game's id (editor:new): a letter, then lowercase letters, digits and '-'. */
export const NEW_GAME_ID = /^[a-z][a-z0-9-]*$/;
/** An id a game directory may have: lowercase letters, digits, '_' and '-' (every new game's id, and never a path). */
export const GAME_ID = /^[a-z0-9_-]+$/;

/** Why `id` can't be a new game's id, or undefined. */
export function newGameIdProblem(id: string): string | undefined {
  if (!NEW_GAME_ID.test(id)) return `not a game id: ${JSON.stringify(id)} (a letter, then a-z, 0-9 and '-')`;
  if (id === LIFTED_GAME) return 'games/unity is the lifted game: pick another id';
  if (id === DEMO_GAME) return 'demo is the game app\'s built-in demo: pick another id';
  return undefined;
}

/** Whether `id` names a game of ours under games/: a game id, and neither unity nor demo. */
export const isOwnGameId = (id: string): boolean => GAME_ID.test(id) && id !== LIFTED_GAME && id !== DEMO_GAME;
