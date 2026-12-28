// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const NO_GAME = '\0au-no-game';
const SEALED_DIR = fileURLToPath(new URL('../../games/unity/.sealed', import.meta.url));
const GAMES_DIR = fileURLToPath(new URL('../../games', import.meta.url));

/**
 * The modules games/index.ts imports that a build replaces with an empty one. A plain build never takes the sealed module; a
 * deploy build never takes the dev games, nor the plain unity one, nor the sealed one when `gate:seal` hasn't written games/unity/.sealed (a demo-only deploy):
 * its imports of the sealed files would not resolve.
 */
export function gameModuleStubs(deploy: boolean, sealedPresent: boolean): string[] {
  if (!deploy) return ['./unitySealed'];
  return sealedPresent ? ['./unity', './devPackages'] : ['./unity', './unitySealed', './devPackages'];
}

/**
 * Keeps a game module a build doesn't take out of it altogether. games/index.ts's choice is a constant, but Rollup still loads a
 * module behind a dead `import()`, and Vite emits that module's `?url` media as it loads it: without this, a deploy build would carry
 * the plain games/unity media beside the sealed copies. It also tells games/index.ts whether the sealed game is in the build
 * (import.meta.env.VITE_AU_SEALED). `sealedDir` is where the sealed files are looked for (AU_SEALED_DIR overrides it, for a test build).
 */
export function gameModules(deploy: boolean, sealedDir = process.env.AU_SEALED_DIR || SEALED_DIR): Plugin {
  const sealed = deploy && existsSync(`${sealedDir}/gate.json`);
  const stubs = gameModuleStubs(deploy, sealed);
  return {
    name: 'au-game-modules',
    enforce: 'pre',
    config() {
      return { define: { 'import.meta.env.VITE_AU_SEALED': JSON.stringify(sealed ? '1' : '') } };
    },
    resolveId(source, importer) {
      if (stubs.includes(source) && importer?.replace(/\\/g, '/').endsWith('/src/games/index.ts')) return NO_GAME;
      return null;
    },
    load(id) {
      return id === NO_GAME ? 'export {};' : null;
    },
  };
}

/** The game folders under `gamesDir` the dev server watches: every one but unity's (unity.ts loads it; its files are many). */
export function watchedGameFolders(gamesDir: string): string[] {
  if (!existsSync(gamesDir)) return [];
  return readdirSync(gamesDir, { withFileTypes: true })
    .filter(e => e.isDirectory() && e.name !== 'unity')
    .map(e => join(gamesDir, e.name))
    .sort();
}

/**
 * Lets the dev server see a file new to a game (or gone from it), as it sees a changed one. games/ is outside the app's root, so
 * its watcher knows only the files a page has loaded, and devPackages.ts's glob would not take a new one in until another of the
 * game's files changed: a save that only adds a file (a game's first cutscene, in a folder of its own) would play without it. The
 * games there as the server starts are watched.
 */
export function gameFilesWatched(gamesDir = GAMES_DIR): Plugin {
  return {
    name: 'au-game-files-watched',
    apply: 'serve',
    configureServer(server) {
      const folders = watchedGameFolders(gamesDir);
      if (folders.length > 0) server.watcher.add(folders);
    },
  };
}
