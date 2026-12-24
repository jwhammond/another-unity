// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * games/<id>'s directory, for the editor's dev server and its view build alike: refused when the id isn't one of ours, or the
 * directory is games/unity, or reaches into it, through a symbolic link.
 */
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { DEMO_GAME, GAME_ID, LIFTED_GAME } from '@another-unity/engine/gameId';

/** Whether `path` is `root` or inside it. */
const within = (path: string, root: string): boolean => {
  const r = relative(root, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/**
 * The path with every link followed, in the letters' case the file system has: realpathSync keeps a link's own spelling (a
 * link to ../Unity/art on a case-insensitive disk), which relative() would then take for another folder.
 */
const real = (path: string): string => realpathSync.native(path);

/**
 * Throws if `dir`, or anything in it reached through a symbolic link, is really under games/unity (Vite's globs follow links,
 * and so do the dev server's reads and writes). Hidden files and node_modules are left out, as the globs leave them.
 */
function refuseUnity(dir: string, id: string, unity: string, never: string): void {
  const seen = new Set<string>();
  const visit = (path: string) => {
    // (a link to nothing reaches nowhere)
    if (!existsSync(path)) return;
    const at = real(path);
    if (within(at, unity)) {
      const where = path === dir ? `games/${id}` : `games/${id}/${relative(dir, path)}`;
      throw new Error(`${where} is games/unity's, through a link: ${never}`);
    }
    if (!statSync(at).isDirectory() || seen.has(at)) return;
    seen.add(at);
    for (const name of readdirSync(path)) if (!name.startsWith('.') && name !== 'node_modules') visit(join(path, name));
  };
  visit(dir);
}

/**
 * games/<id> under the repo. Throws for an id that isn't a game id, unity (`never` says why) or demo (the game app's own), a
 * missing directory, or one that is games/unity, or reaches into it, through a link.
 */
export function gameDir(repo: string, id: string, never: string): string {
  if (!GAME_ID.test(id)) throw new Error(`not a game id: ${JSON.stringify(id)}`);
  if (id === LIFTED_GAME) throw new Error(never);
  if (id === DEMO_GAME) throw new Error("demo is the game app's built-in demo, not a game under games/");
  const games = resolve(repo, 'games');
  const dir = resolve(games, id);
  if (relative(games, dir) !== id) throw new Error(`games/${id} is outside games/`);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`no game at games/${id}`);
  const unity = resolve(games, LIFTED_GAME);
  if (existsSync(unity)) refuseUnity(dir, id, real(unity), never);
  return dir;
}
