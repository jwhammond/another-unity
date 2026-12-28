// SPDX-License-Identifier: GPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gameFilesWatched, gameModuleStubs, watchedGameFolders } from './gamePlugin';

describe('the unity module a build leaves out', () => {
  it('a plain build stubs the sealed module, sealed files or not', () => {
    expect(gameModuleStubs(false, false)).toEqual(['./unitySealed']);
    expect(gameModuleStubs(false, true)).toEqual(['./unitySealed']);
  });
  it('a deploy build stubs the dev games and the plain module, and the sealed one too when gate:seal has not written it', () => {
    expect(gameModuleStubs(true, true)).toEqual(['./unity', './devPackages']);
    expect(gameModuleStubs(true, false)).toEqual(['./unity', './unitySealed', './devPackages']);
  });
});

describe('the game folders the dev server watches', () => {
  it('watches every game but unity, so a file new to one (its first cutscene, in a folder of its own) reaches the glob', () => {
    const dir = mkdtempSync(join(tmpdir(), 'au-games-'));
    try {
      for (const game of ['unity', 'e2e-editor', 'example-game']) mkdirSync(join(dir, game));
      writeFileSync(join(dir, 'README.md'), '');
      expect(watchedGameFolders(dir)).toEqual([join(dir, 'e2e-editor'), join(dir, 'example-game')]);
      const added: string[][] = [];
      const plugin = gameFilesWatched(dir);
      expect(plugin.apply).toBe('serve');
      (plugin.configureServer as (server: unknown) => void)({ watcher: { add: (paths: string[]) => added.push(paths) } });
      expect(added).toEqual([[join(dir, 'e2e-editor'), join(dir, 'example-game')]]);
      // (no games folder: nothing to watch)
      expect(watchedGameFolders(join(dir, 'none'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
