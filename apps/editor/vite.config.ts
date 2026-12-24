// SPDX-License-Identifier: GPL-3.0-or-later
import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig, type Plugin, type UserConfig } from 'vite';
import { tsImport } from 'tsx/esm/api';
import { viewGameDir, viewGameMedia } from './src/server/viewGame';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const src = fileURLToPath(new URL('./src/', import.meta.url));

/** In the view build, viewSource.ts in place of api.ts and media.ts: the game bundled in, and no request to the dev server's API. */
function viewSource(): Plugin {
  const swapped = new Set([`${src}api.ts`, `${src}media.ts`]);
  return {
    name: 'editor-view-source',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!/(^|\/)(api|media)(\.ts)?$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && swapped.has(resolved.id) ? `${src}viewSource.ts` : null;
    },
  };
}

/**
 * The dev server, with the game API over games/$AU_EDITOR_GAME; a build has no API and needs no game. With VITE_EDITOR_VIEW=1, the
 * view-only build for the site's /design (dist-view): games/$AU_EDITOR_GAME's files and pictures bundled in, if it is public.
 */
export default defineConfig(async ({ command, isPreview }): Promise<UserConfig> => {
  const game = process.env.AU_EDITOR_GAME;
  const dev = command === 'serve' && !isPreview;
  // (a build is always a production bundle: an inherited NODE_ENV (a test runner's, a shell's) would otherwise make a development one, its
  // JSX carrying the source files' local paths. Vite reads it after the config, so set here it holds)
  if (command === 'build') process.env.NODE_ENV = 'production';
  const view = process.env.VITE_EDITOR_VIEW === '1' && !dev;
  if (dev && !game) throw new Error('AU_EDITOR_GAME is not set: give the id of the game under games/ to edit (AU_EDITOR_GAME=<id> npm run editor)');
  // (refused before anything is bundled: games/unity, a missing game, one that isn't public)
  const viewDir = view && command === 'build' ? viewGameDir(repo, game) : undefined;
  // (through tsx: the API imports the engine's TypeScript, which Vite leaves to Node in a config, and Node can't resolve it)
  const api = dev ? (await tsImport('./src/server/plugin.ts', import.meta.url) as typeof import('./src/server/plugin')) : undefined;
  return {
    base: view ? '/design/' : '/',
    plugins: [preact(), ...(api ? [api.gameApi({ repo, game: game! })] : []), ...(viewDir ? [viewSource()] : [])],
    define: {
      // (where the game's pictures are served: Vite's /@fs/ path to games/<id>/, which fs.allow lets through)
      ...(dev ? { 'import.meta.env.VITE_EDITOR_MEDIA': JSON.stringify(`/@fs${repo}games/${game}/`) } : {}),
      // (the view build's game, and the names of its media: viewSource.ts. Names only: the voice files and the pictures it can't show stay out)
      ...(viewDir ? { 'import.meta.env.VITE_EDITOR_GAME': JSON.stringify(game), 'import.meta.env.VITE_EDITOR_VIEW_MEDIA': JSON.stringify(JSON.stringify(viewGameMedia(viewDir))) } : {}),
    },
    resolve: {
      // (one copy of each, whether the engine or the editor imports it)
      dedupe: ['three', 'preact'],
      // (the game viewSource.ts bundles)
      alias: viewDir ? { '@view-game': viewDir } : {},
    },
    // (the games' content and media live outside this app)
    server: {
      port: 5180,
      // (allow takes in the repo, so A Final Unity's lifted files are denied by name; the first three are Vite's own, which deny replaces)
      fs: { allow: [repo], deny: ['.env', '.env.*', '*.{crt,pem}', `${repo}games/unity/**`, '**/games/unity/**'] },
    },
    build: { target: 'es2022', ...(view ? { outDir: 'dist-view' } : {}) },
  };
});
