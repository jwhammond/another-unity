// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor e2e's game, games/e2e-editor: `tsx e2e/setup.ts` makes it with editor:new's skeleton before the editor's dev server
 * starts (Playwright starts its web servers before any global setup, and the editor needs the game to open), and this module's
 * default export, the run's global teardown, removes it however the run went. A game left by a run that was killed goes first.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const GAME = 'e2e-editor';
export const REPO = fileURLToPath(new URL('../../..', import.meta.url));
export const GAME_DIR = join(REPO, 'games', GAME);

/** A 4×3 grey PNG: the landing's background picture. */
const PLATE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAADklEQVR4nGNIQAIMODkAB3YNgVYutE8AAAAASUVORK5CYII=', 'base64');

/** The bridge's picture's one colour, #3366cc: a blue the film filter draws grey. */
const BRIDGE_RGB = [0x33, 0x66, 0xcc];

/**
 * Makes the game afresh, with its rooms' models built. The landing is walkable and scaled as editor:new makes it, and given a
 * background picture here: the game draws an item lying in a scene only over one. The bridge gets a 4×3 blue one.
 */
async function create(): Promise<void> {
  rmSync(GAME_DIR, { recursive: true, force: true });
  // (imported here: the teardown needs none of it)
  const { newGame } = await import('../scripts/newGame');
  const { openGame } = await import('../src/server/gameApi');
  const { PNG } = await import('pngjs');
  newGame(REPO, GAME);
  mkdirSync(join(GAME_DIR, 'art/rooms/away/landing'), { recursive: true });
  writeFileSync(join(GAME_DIR, 'art/rooms/away/landing/plate.png'), PLATE);
  const bridge = new PNG({ width: 4, height: 3 });
  for (let i = 0; i < 4 * 3; i++) bridge.data.set([...BRIDGE_RGB, 255], 4 * i);
  mkdirSync(join(GAME_DIR, 'art/rooms/ship/bridge'), { recursive: true });
  writeFileSync(join(GAME_DIR, 'art/rooms/ship/bridge/plate.png'), PNG.sync.write(bridge, { colorType: 2 }));
  writeFileSync(join(GAME_DIR, 'presentation.yaml'), [
    'art:',
    '  rooms:',
    '    away.landing:',
    '      plate: art/rooms/away/landing/plate.png',
    '    ship.bridge:',
    '      plate: art/rooms/ship/bridge/plate.png',
    '',
  ].join('\n'));
  await openGame(REPO, GAME).ready;
}

export default function teardown(): void {
  rmSync(GAME_DIR, { recursive: true, force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  create().catch((e: unknown) => {
    console.error(`e2e setup: ${(e as Error).message}`);
    process.exit(1);
  });
}
