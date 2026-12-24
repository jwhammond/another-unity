// SPDX-License-Identifier: GPL-3.0-or-later
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { withOriginalArt } from '../../../../engine/src/view/originalArt';
import { parsePresentation } from '../../../../engine/src/view/package';
import type { BridgeStrip } from '../bridgeanim';
import { artCache } from '../cache';
import { decodePng, encodePng, type Rgba } from '../image';
import { publishOriginalShip } from './ship';
import { ORIGINAL_YAML } from './target';

let tmp = '';
afterEach(() => rm(tmp, { recursive: true, force: true }));

// (the "WebP" is the PNG's bytes)
const codec = { encode: (png: string, out: string) => copyFile(png, out), decode: async (webp: string) => decodePng(new Uint8Array(await readFile(webp))) };
const read = async (path: string): Promise<Rgba> => decodePng(new Uint8Array(await readFile(path)));
const px = (img: Rgba, x: number, y: number): number[] => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

const KEY = [0, 255, 0, 255];
/** A 40x30 station picture whose every pixel says where it is (`k` tells pictures apart), with a flat key-coloured window over [10, 8, 10, 8] when `window`. */
function station(k: number, window = false): Rgba {
  const data = new Uint8Array(40 * 30 * 4);
  for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) data.set(window && x >= 10 && x < 20 && y >= 8 && y < 16 ? KEY : [x * 6, y * 8, k * 50, 255], (y * 40 + x) * 4);
  return { width: 40, height: 30, data };
}
/** The window's box: its 10x8 grown 3 original pixels each way (publish.ts' WINDOW_GROW), as `art ship publish viewscreen` records it. */
const WINDOW_BOX = [7, 5, 16, 14];

const RECIPE = 'id: plate.viewscreen\nkind: repaint\nsource: { ship: viewscr }\nsampling: { seed: 1, steps: 20, cfg: 5, sampler: dpmpp_2m, scheduler: karras }\nprompt: a screen\ndenoise: 0.5\nwindow: { at: [14, 11] }\nareas:\n  name: [1, 20, 30, 8]\n';

async function fixture(art: object) {
  tmp = await mkdtemp(join(tmpdir(), 'original-ship-'));
  const game = join(tmp, 'game');
  const root = join(tmp, 'cache');
  const recipes = join(tmp, 'recipes');
  for (const d of [game, recipes, join(root, 'originals', 'ship'), join(root, 'originals', 'view')]) await mkdir(d, { recursive: true });
  await writeFile(join(root, 'originals', 'ship', 'viewscr.png'), encodePng(station(1, true)));
  await writeFile(join(root, 'originals', 'ship', 'transp.png'), encodePng(station(2)));
  await writeFile(join(recipes, 'plate.viewscreen.yaml'), RECIPE);
  await writeFile(join(game, 'presentation.yaml'), stringify({ art }));
  return { game, root, deps: { cache: artCache({ ART_CACHE: root }), recipes, crew: [], ...codec } };
}

const original = async (game: string) => parse(await readFile(join(game, ORIGINAL_YAML), 'utf8')).art;
const VIEWSCREEN = { plate: 'art/ship/viewscreen/plate.webp', window: 'art/ship/viewscreen/window.webp', areas: { name: [1, 20, 30, 8], window: WINDOW_BOX } };
const TRANSPORTER = { plate: 'art/ship/transporter/plate.webp', areas: { crew: [2, 2, 10, 10] } };

describe('publishOriginalShip', () => {
  it('a station keeps its areas and swaps its plate', async () => {
    const { game, deps } = await fixture({ ship: { viewscreen: VIEWSCREEN, transporter: TRANSPORTER } });
    expect((await publishOriginalShip(game, deps)).stations).toEqual(['viewscreen', 'transporter']);
    const ship = (await original(game)).ship;
    expect(ship.viewscreen).toEqual({ plate: 'art/original/ship/viewscreen/plate.webp', window: 'art/original/ship/viewscreen/window.webp' });
    expect(ship.transporter).toEqual({ plate: 'art/original/ship/transporter/plate.webp' });
    // (the plate is the original's, its key-coloured window black as the repainted plate's is)
    const plate = await read(join(game, ship.viewscreen.plate));
    expect([plate.width, plate.height]).toEqual([40, 30]);
    expect(px(plate, 3, 4)).toEqual(px(station(1), 3, 4));
    expect(px(plate, 12, 10)).toEqual([0, 0, 0, 255]);
    expect(await read(join(game, ship.transporter.plate))).toEqual(station(2));
    // (the window layer at 1x over the box: opaque over the window, clear beyond the grown edge)
    const window = await read(join(game, ship.viewscreen.window));
    expect([window.width, window.height]).toEqual([16, 14]);
    // (the key colour is [10, 8, 10, 8] in the original, [3, 3, 10, 8] in the box: opaque to its edge, clear one pixel beyond, so none of the frame is covered)
    expect(px(window, 8, 7)[3]).toBe(255);
    expect(px(window, 3, 3)[3]).toBe(255);
    expect(px(window, 12, 10)[3]).toBe(255);
    expect(px(window, 2, 7)[3]).toBe(0);
    expect(px(window, 13, 7)[3]).toBe(0);
    expect(px(window, 8, 2)[3]).toBe(0);
    expect(px(window, 8, 11)[3]).toBe(0);
    expect(px(window, 0, 0)[3]).toBe(0);
    // (the engine merges the station field by field: the main areas stay)
    const main = parsePresentation(await readFile(join(game, 'presentation.yaml'), 'utf8'));
    const merged = withOriginalArt(main, await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.ship;
    expect(merged.viewscreen).toMatchObject({ plate: 'art/original/ship/viewscreen/plate.webp', areas: VIEWSCREEN.areas });
    expect(merged.transporter!.areas).toEqual(TRANSPORTER.areas);
  });

  it('refuses a window that is not where presentation.yaml has it', async () => {
    const { game, deps } = await fixture({ ship: { viewscreen: { ...VIEWSCREEN, areas: { ...VIEWSCREEN.areas, window: [6, 5, 16, 14] } } } });
    await expect(publishOriginalShip(game, deps)).rejects.toThrow(/window/);
  });

  it('hails keep their position', async () => {
    const { game, root, deps } = await fixture({ ship: { viewscreen: { ...VIEWSCREEN, hails: { vhail: { image: 'art/ship/view/vhail.still.webp', scale: 4, at: [320, 200] } } } } });
    const hail: Rgba = { width: 3, height: 2, data: new Uint8Array([0, 0, 0, 0, 10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 1, 2, 3, 255, 0, 0, 0, 0]) };
    await writeFile(join(root, 'originals', 'view', 'vhail.png'), encodePng(hail));
    expect((await publishOriginalShip(game, deps)).hails).toEqual(['vhail']);
    const ship = (await original(game)).ship;
    expect(ship.viewscreen.hails).toEqual({ vhail: { image: 'art/original/ship/view/vhail.still.webp', scale: 1, at: [320, 200] } });
    expect(await read(join(game, ship.viewscreen.hails.vhail.image))).toEqual(hail);
    const main = parsePresentation(await readFile(join(game, 'presentation.yaml'), 'utf8'));
    expect(withOriginalArt(main, await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.ship.viewscreen!.hails!.vhail!.scale).toBe(1);
  });

  it('gives the bridge crew their strips at 1x and keeps the rest of their cards', async () => {
    const card = {
      image: 'art/ship/crew/brdgworf.webp', frames: 1, anchor: [0.5, 1], pixelHeight: 20,
      anims: { 0: { image: 'art/ship/crew/brdgworf.0.webp', frames: 2, scale: 4, cell: [40, 80], anchor: [0.5, 1], delays: [100, 100], loop: true } },
    };
    const { game, deps } = await fixture({ ship: { bridge: { plate: 'art/ship/bridge/plate.webp' } }, cards: { 'bridge.worf': card } });
    await writeFile(join(tmp, 'cache', 'originals', 'ship', 'bridge.png'), encodePng(station(3)));
    const strip: BridgeStrip = { scale: 1, strip: { width: 10, height: 60, data: station(4).data.slice(0, 10 * 60 * 4) }, frames: 2, columns: 1, cell: [10, 30], anchor: [0.5, 1], delays: [100, 120], loop: false, next: 1 };
    const r = await publishOriginalShip(game, { ...deps, crew: [{ object: 'worf', file: 'BRDGWORF.SPR', strips: new Map([[0, strip]]) }] });
    expect(r.crew).toEqual(['bridge.worf']);
    const worf = (await original(game)).cards['bridge.worf'];
    expect(worf).toEqual({
      image: 'art/ship/crew/brdgworf.webp', frames: 1, anchor: [0.5, 1], pixelHeight: 20,
      anims: { 0: { image: 'art/original/ship/crew/brdgworf.0.webp', frames: 2, columns: 1, scale: 1, cell: [10, 30], anchor: [0.5, 1], delays: [100, 120], loop: false, next: 1 } },
    });
    expect(await read(join(game, worf.anims[0].image))).toEqual(strip.strip);
    const main = parsePresentation(await readFile(join(game, 'presentation.yaml'), 'utf8'));
    expect(withOriginalArt(main, await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.cards['bridge.worf']!.anims![0]!.scale).toBe(1);
  });
});
