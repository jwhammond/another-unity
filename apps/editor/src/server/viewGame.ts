// SPDX-License-Identifier: GPL-3.0-or-later
/** Which game the view-only build (VITE_EDITOR_VIEW=1, the site's /design) may show: read by vite.config.ts before it bundles one. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { gameDir } from './gameDir';

/**
 * games/<id>'s directory, if the view build may bundle it: never games/unity (the lifted game, which is not ours to publish) or anything
 * in it reached through a link, a game that isn't there, or one whose game.yaml doesn't say `public: true`.
 */
export function viewGameDir(repo: string, id: string | undefined): string {
  if (!id) throw new Error('AU_EDITOR_GAME is not set: give the id of the game under games/ to show (AU_EDITOR_GAME=<id> VITE_EDITOR_VIEW=1 npm run editor:build)');
  const dir = gameDir(repo, id, 'the view build never shows games/unity');
  const yaml = resolve(dir, 'game.yaml');
  const game: unknown = existsSync(yaml) ? parse(readFileSync(yaml, 'utf8')) : undefined;
  if ((game as { public?: unknown } | undefined)?.public !== true) {
    throw new Error(`games/${id} is not public: the view build shows only a game whose game.yaml says public: true`);
  }
  return dir;
}

/** Every file under dir (relative to root, '/'-separated), leaving out hidden ones and half-written `.tmp`s (server/gameApi.ts's walk). */
function walk(root: string, dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (e.startsWith('.') || e === 'node_modules') continue;
    const p = join(dir, e);
    const stat = statSync(p);
    if (stat.isDirectory()) walk(root, p, out);
    else if (stat.isFile() && !e.endsWith('.tmp')) out.push(relative(root, p).split('\\').join('/'));
  }
  return out;
}

/**
 * The names of the game's media, as the dev server's load lists them (art/ and audio/voice/): the view build has the names alone, so its
 * checks see the voice files and every picture there, though it bundles only the pictures it can show.
 */
export function viewGameMedia(dir: string): string[] {
  return [...walk(dir, join(dir, 'art')), ...walk(dir, join(dir, 'audio/voice'))].sort();
}
