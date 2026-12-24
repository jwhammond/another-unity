// SPDX-License-Identifier: GPL-3.0-or-later
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { withOriginalArt } from '../../../../engine/src/view/originalArt';
import { parsePresentation } from '../../../../engine/src/view/package';
import { decodePng, encodePng, type Rgba } from '../image';
import { cutOriginalMask } from '../masks';
import { publishOriginalRooms } from './rooms';
import { ORIGINAL_YAML } from './target';

let tmp = '';
afterEach(() => rm(tmp, { recursive: true, force: true }));

// (the "WebP" is the PNG's bytes)
const codec = { encode: (png: string, out: string) => copyFile(png, out), decode: async (webp: string) => decodePng(new Uint8Array(await readFile(webp))) };

/** A 640x480 background whose every pixel says where it is. */
function background(): Rgba {
  const data = new Uint8Array(640 * 480 * 4);
  for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) data.set([x & 0xff, y & 0xff, (x + y) & 0xff, 255], (y * 640 + x) * 4);
  return { width: 640, height: 480, data };
}

/** The mask sprite's first frame: 4x2, opaque but for one pixel. */
function frame(): Rgba {
  const data = new Uint8Array(4 * 2 * 4).fill(255);
  data[(1 * 4 + 3) * 4 + 3] = 0;
  return { width: 4, height: 2, data };
}

const MASK = { object: 'lab.mask.020d', image: 'art/rooms/lab/s02/mask.lab.mask.020d.webp', rect: [58, 322, 4, 2], depth: 330 };
const PROP = { object: 'lab.cable.0210', image: 'art/rooms/lab/s02/mask.lab.cable.0210.webp', rect: [10, 20, 8, 6], depth: 300, card: true, aim: [14, 22], anim: 0, strips: { 0: { image: 'art/cards/cable/0.webp', frames: 2, cell: [32, 24], rect: [10, 20, 8, 6], rects: [[10, 20, 8, 6], [10, 20, 8, 6]], delays: [100, 100], loop: true } } };

/** The cable's two 8x6 frames: frame `k`'s pixels say which it is. */
function cable(k: number): Rgba {
  const data = new Uint8Array(8 * 6 * 4);
  for (let i = 0; i < 8 * 6; i++) data.set([k * 100 + i, 50, 60, 255], i * 4);
  return { width: 8, height: 6, data };
}

/** A game with one room of lab (s02: background s_0402), its main presentation, and the exports its mask comes from. */
async function fixture(masks: object[] = [MASK]) {
  tmp = await mkdtemp(join(tmpdir(), 'original-rooms-'));
  const game = join(tmp, 'game');
  const raw = join(tmp, 'raw');
  const images = join(tmp, 'images');
  const recipes = join(tmp, 'recipes');
  for (const d of [game, join(raw, 'objects'), join(raw, 'maps'), join(images, 'images', 'backgrounds'), join(images, 'images', 'sprites', 'w4s2msk.spr'), recipes]) await mkdir(d, { recursive: true });
  await writeFile(join(game, 'presentation.yaml'), `# main\n${stringify({ art: { rooms: { 'lab.s02': { plate: 'art/rooms/lab/s02/plate.webp', depth: 'art/rooms/lab/s02/depth.png', normal: 'art/rooms/lab/s02/normal.png', masks } } } })}`);
  await writeFile(join(game, 'ids.yaml'), 'objects:\n  "04020d": lab.mask.020d\n');
  await writeFile(join(raw, 'maps', 'sprite.json'), JSON.stringify({ _spriteFilenames: ['PICARD', 'W4S2MSK'] }));
  await writeFile(join(raw, 'objects', 'o_04020d.json'), JSON.stringify({ id: '04020d', curr_screen: 2, x: 104, y: 324, y_adjust: 330, sprite_id: 1, objwalktype: 0 }));
  await writeFile(join(images, 'images', 'sprites', 'w4s2msk.spr', 'sprite.json'), JSON.stringify({ entries: [{ type: 'mask' }, { type: 'sprite', width: 4, height: 2, png: 'images/sprites/w4s2msk.spr/0001.png' }, { type: 'position', x: 60, y: 324 }, { type: 'exit' }] }));
  await writeFile(join(images, 'images', 'sprites', 'w4s2msk.spr', '0001.png'), encodePng(frame()));
  await writeFile(join(images, 'images', 'manifest.json'), JSON.stringify({ backgrounds: [{ screen: 's_0402', png: 'images/backgrounds/s_0402.png' }] }));
  await writeFile(join(images, 'images', 'backgrounds', 's_0402.png'), encodePng(background()));
  // (the prop: its card recipe and its sprite, two frames of a looping animation)
  await writeFile(join(recipes, 'card.cable.yaml'), 'id: card.cable\nkind: card\nobject: cable\nsprite: cable.spr\nsampling: { seed: 1, steps: 20, cfg: 5, sampler: dpmpp_2m, scheduler: karras }\nprompt: a cable\ndenoise: 0.5\nprop: { screen: lab.s02, objects: [lab.cable.0210], anim: 0, animate: [0] }\n');
  await mkdir(join(images, 'images', 'sprites', 'cable.spr'), { recursive: true });
  for (const k of [0, 1]) await writeFile(join(images, 'images', 'sprites', 'cable.spr', `${k}.png`), encodePng(cable(k)));
  await writeFile(join(images, 'images', 'sprites', 'cable.spr', 'sprite.json'), JSON.stringify({ anims: [0], entries: [...[0, 1].flatMap(k => [{ type: 'sprite', width: 8, height: 6, png: `images/sprites/cable.spr/${k}.png` }, { type: 'wait', wait: 160 }]), { type: 'jump', target: 0 }] }));
  await writeFile(join(recipes, 'lab.s02.yaml'), 'id: lab.s02\nkind: repaint\nsource: { background: s_0402 }\nsampling: { seed: 1, steps: 30, cfg: 4.5, sampler: dpmpp_2m, scheduler: karras }\nprompt: a room\ndenoise: 0.6\n');
  return { game, deps: { imagesDir: images, rawDir: raw, recipes, ...codec } };
}

const read = async (path: string): Promise<Rgba> => decodePng(new Uint8Array(await readFile(path)));

describe('publishOriginalRooms', () => {
  it('publishes a room\'s plate and layers at 1x', async () => {
    const { game, deps } = await fixture();
    expect(await publishOriginalRooms(game, deps)).toEqual(['lab.s02']);
    const plate = await read(join(game, 'art/original/rooms/lab/s02/plate.webp'));
    expect([plate.width, plate.height]).toEqual([640, 480]);
    expect([...plate.data]).toEqual([...background().data]);
    const mask = await read(join(game, 'art/original/rooms/lab/s02/mask.lab.mask.020d.webp'));
    expect([...mask.data]).toEqual([...cutOriginalMask(background(), frame(), [58, 322, 4, 2]).data]);
    const room = parse(await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.rooms['lab.s02'];
    expect(room.plate).toBe('art/original/rooms/lab/s02/plate.webp');
    expect(room.masks).toEqual([{ ...MASK, image: 'art/original/rooms/lab/s02/mask.lab.mask.020d.webp' }]);
    expect(room).not.toHaveProperty('depth');
    expect(room).not.toHaveProperty('normal');
    // (the main presentation is as it was)
    expect(parse(await readFile(join(game, 'presentation.yaml'), 'utf8')).art.rooms['lab.s02'].plate).toBe('art/rooms/lab/s02/plate.webp');
  });

  it('gives a prop\'s mask entry its 1x pictures, in its place, and keeps the rest of it', async () => {
    const { game, deps } = await fixture([PROP, MASK]);
    await publishOriginalRooms(game, deps);
    const masks = parse(await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.rooms['lab.s02'].masks;
    expect(masks).toEqual([
      { ...PROP, image: 'art/original/rooms/lab/s02/mask.lab.cable.0210.webp', strips: { 0: { ...PROP.strips[0], image: 'art/original/cards/cable/0.webp', cell: [8, 6] } } },
      { ...MASK, image: 'art/original/rooms/lab/s02/mask.lab.mask.020d.webp' },
    ]);
    expect([...(await read(join(game, 'art/original/rooms/lab/s02/mask.lab.cable.0210.webp'))).data]).toEqual([...cable(0).data]);
    const strip = await read(join(game, 'art/original/cards/cable/0.webp'));
    expect([strip.width, strip.height]).toEqual([16, 6]);
  });

  it('refuses a prop no card recipe draws in the room', async () => {
    const { game, deps } = await fixture([{ ...PROP, object: 'lab.cable.0299' }, MASK]);
    await expect(publishOriginalRooms(game, deps)).rejects.toThrow(/lab\.cable\.0299/);
  });

  it('writes what the engine overlays: the room whole, with no depth or normal', async () => {
    const { game, deps } = await fixture([PROP, MASK]);
    await publishOriginalRooms(game, deps);
    const main = parsePresentation(await readFile(join(game, 'presentation.yaml'), 'utf8'));
    const room = withOriginalArt(main, await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.rooms['lab.s02']!;
    expect(room.plate).toBe('art/original/rooms/lab/s02/plate.webp');
    expect(room.depth).toBeUndefined();
    expect(room.normal).toBeUndefined();
    expect(room.masks.map(m => m.image)).toEqual(['art/original/rooms/lab/s02/mask.lab.cable.0210.webp', 'art/original/rooms/lab/s02/mask.lab.mask.020d.webp']);
    expect(room.masks[0]!.strips![0]!.cell).toEqual([8, 6]);
  });

  it('publishes only the room asked for, and refuses one the main presentation lacks', async () => {
    const { game, deps } = await fixture();
    await expect(publishOriginalRooms(game, { ...deps, only: 'lab.s09' })).rejects.toThrow(/lab\.s09/);
    expect(await publishOriginalRooms(game, { ...deps, only: 'lab.s02' })).toEqual(['lab.s02']);
  });

  it('refuses a mask the exports no longer have, or have somewhere else (the main presentation is stale)', async () => {
    const gone = await fixture([{ ...MASK, object: 'lab.mask.0299', image: 'art/rooms/lab/s02/mask.lab.mask.0299.webp' }]);
    await expect(publishOriginalRooms(gone.game, gone.deps)).rejects.toThrow(/lab\.mask\.0299/);
    await rm(tmp, { recursive: true, force: true });
    const moved = await fixture([{ ...MASK, rect: [59, 322, 4, 2] }]);
    await expect(publishOriginalRooms(moved.game, moved.deps)).rejects.toThrow(/lab\.mask\.020d/);
    expect(existsSync(join(moved.game, ORIGINAL_YAML))).toBe(false);
  });
});
