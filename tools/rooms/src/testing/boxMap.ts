// SPDX-License-Identifier: GPL-3.0-or-later
/** The box map on disk for tests (Node only): `maps/box.bsp`, and a flat-coloured picture for each of its shaders. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { encodePng } from '@another-unity/characters/pack';
import { BOX_SHADERS, boxBsp } from './writeBsp';

/** The side of each shader's picture, in px. */
const TEXTURE_SIZE = 8;

/** Writes the box map under `root` as a game's files are laid out, and returns the map's path. */
export function writeBoxMap(root: string): string {
  const map = join(root, 'maps', 'box.bsp');
  mkdirSync(dirname(map), { recursive: true });
  writeFileSync(map, boxBsp());
  for (const [shader, [r, g, b]] of Object.entries(BOX_SHADERS)) {
    const file = join(root, `${shader}.png`);
    mkdirSync(dirname(file), { recursive: true });
    const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4);
    for (let p = 0; p < TEXTURE_SIZE * TEXTURE_SIZE; p++) data.set([r, g, b, 255], 4 * p);
    writeFileSync(file, encodePng({ width: TEXTURE_SIZE, height: TEXTURE_SIZE, data }));
  }
  return map;
}
