// SPDX-License-Identifier: GPL-3.0-or-later
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { withOriginalArt } from '../../../../engine/src/view/originalArt';
import { parsePresentation } from '../../../../engine/src/view/package';
import { unpackCell } from '../atlas';
import { CARD_SCALE, MAX_STRIP_WIDTH } from '../card';
import { cells } from '../cardrun';
import { decodePng, encodePng, type Rgba } from '../image';
import { parseRecipe, type CardRecipe } from '../recipe';
import type { SpriteJson } from '../sprites';
import { cardSpriteFile, originalPropMask, originalStrip, publishOriginalCards, type PropMask } from './cards';
import { ORIGINAL_YAML } from './target';

let tmp = '';
afterEach(() => rm(tmp, { recursive: true, force: true }));

// (the "WebP" is the PNG's bytes)
const codec = { encode: (png: string, out: string) => copyFile(png, out), decode: async (webp: string) => decodePng(new Uint8Array(await readFile(webp))) };
const read = async (path: string): Promise<Rgba> => decodePng(new Uint8Array(await readFile(path)));

/** A 10x20 sprite frame whose every pixel says which frame (`k`) and where it is; opaque. */
function frame(k: number): Rgba {
  const data = new Uint8Array(10 * 20 * 4);
  for (let y = 0; y < 20; y++) for (let x = 0; x < 10; x++) data.set([k * 60 + x, y * 12, 200 - k * 50, 255], (y * 10 + x) * 4);
  return { width: 10, height: 20, data };
}

/** `img` at `n` times its size, nearest neighbour (what a repainted card's size is). */
function nearest(img: Rgba, n: number): Rgba {
  const out: Rgba = { width: img.width * n, height: img.height * n, data: new Uint8Array(img.width * n * img.height * n * 4) };
  for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) out.data.set(img.data.subarray((Math.floor(y / n) * img.width + Math.floor(x / n)) * 4, (Math.floor(y / n) * img.width + Math.floor(x / n)) * 4 + 4), (y * out.width + x) * 4);
  return out;
}

/**
 * A sprite of three 10x20 frames (`kinds`: which picture each is) in one looping animation, the frames `step` original pixels apart (relPos), written to
 * the images export as `<name>.spr`.
 */
async function writeSprite(images: string, name: string, kinds: number[], step: number): Promise<void> {
  const dir = join(images, 'images', 'sprites', `${name}.spr`);
  await mkdir(dir, { recursive: true });
  const entries: object[] = [];
  for (const [i, k] of kinds.entries()) {
    const png = `images/sprites/${name}.spr/${String(i + 1).padStart(4, '0')}.png`;
    await writeFile(join(images, png), encodePng(frame(k)));
    entries.push({ type: 'relPos', x: i * step, y: 0 }, { type: 'sprite', width: 10, height: 20, png }, { type: 'wait', wait: 160 });
  }
  entries.push({ type: 'jump', target: 0 });
  await writeFile(join(dir, 'sprite.json'), JSON.stringify({ anims: [0], entries }));
}

const recipeText = (object: string, extra = ''): string =>
  `id: card.${object}\nkind: card\nobject: ${object}\nsprite: ${object}.spr\nsampling: { seed: 1, steps: 20, cfg: 5, sampler: dpmpp_2m, scheduler: karras }\nprompt: a figure\ndenoise: 0.5\n${extra}`;

/** The 4x anim entry art publishes for the ensign's walk: three frames 200 px apart, so the 410-pixel cell wraps into rows of 2. */
const WALK = { image: 'art/cards/ensign/0.webp', frames: 3, columns: 2, cell: [1640, 80], anchor: [0.0122, 1], delays: [100, 120, 140], loop: true };

/** A game with the card recipe of `ensign` (and of the prop `light`), the images export of their sprites, and a main presentation of `cards`. */
async function fixture(cards: Record<string, object>) {
  tmp = await mkdtemp(join(tmpdir(), 'original-cards-'));
  const game = join(tmp, 'game');
  const images = join(tmp, 'images');
  const recipes = join(tmp, 'recipes');
  for (const d of [game, images, recipes, join(game, 'art', 'cards')]) await mkdir(d, { recursive: true });
  await writeSprite(images, 'ensign', [0, 1, 2], 200);
  await writeSprite(images, 'light', [0, 0, 3], 0);
  await writeFile(join(recipes, 'card.ensign.yaml'), recipeText('ensign'));
  await writeFile(join(recipes, 'card.light.yaml'), recipeText('light', 'prop: { screen: lab.s02, objects: [lab.light.0210], anim: 0, animate: [0] }\n'));
  // (the repainted still: the middle frame at 4x)
  await writeFile(join(game, 'art', 'cards', 'ensign.png'), encodePng(nearest(frame(1), CARD_SCALE)));
  await writeFile(join(game, 'presentation.yaml'), `# main\n${stringify({ art: { rooms: {}, cards } })}`);
  return { game, images, recipes, deps: { imagesDir: images, recipes, ...codec } };
}

const original = async (game: string) => parse(await readFile(join(game, ORIGINAL_YAML), 'utf8')).art;

describe('originalStrip', () => {
  it('the 1x strip has the repainted strip\'s columns and order', async () => {
    const { images } = await fixture({});
    const sprite = JSON.parse(await readFile(join(images, 'images', 'sprites', 'ensign.spr', 'sprite.json'), 'utf8')) as SpriteJson;
    const strip = originalStrip([frame(0), frame(1), frame(2)], sprite, 0);
    expect(strip.cell).toEqual([410, 20]);
    expect(strip.columns).toBe(Math.floor(MAX_STRIP_WIDTH / (CARD_SCALE * strip.cell[0])));
    expect(strip.columns).toBe(2);
    // (each frame in its cell, in the sprite's order, 200 px further right than the one before)
    cells(strip.strip, 3, strip.cell, strip.columns).forEach((c, i) => {
      const at = (x: number, y: number) => [...c.data.subarray((y * c.width + x) * 4, (y * c.width + x) * 4 + 4)];
      expect(at(i * 200, 0)).toEqual([...frame(i).data.subarray(0, 4)]);
      expect(at(i * 200 + 9, 19)).toEqual([...frame(i).data.subarray((19 * 10 + 9) * 4, (19 * 10 + 9) * 4 + 4)]);
    });
  });

  it('refuses frames that are not the animation\'s', async () => {
    const { images } = await fixture({});
    const sprite = JSON.parse(await readFile(join(images, 'images', 'sprites', 'ensign.spr', 'sprite.json'), 'utf8')) as SpriteJson;
    expect(() => originalStrip([frame(0)], sprite, 0)).toThrow(/3 frames/);
  });
});

describe('publishOriginalCards', () => {
  it('publishes an animated card at scale 1', async () => {
    const { game, deps } = await fixture({ ensign: { image: 'art/cards/ensign.png', frames: 1, anchor: [0.5, 1], pixelHeight: 20, anims: { 0: WALK, 5: WALK } } });
    expect(await publishOriginalCards(game, deps)).toEqual(['ensign']);
    const card = (await original(game)).cards.ensign;
    const anim = card.anims[0];
    expect(anim.scale).toBe(1);
    expect(anim.image).toBe('art/original/cards/ensign/0.webp');
    expect(anim.delays).toEqual(WALK.delays);
    expect(anim.cell).toEqual([410, 20]);
    expect(anim.anchor).toEqual([0.0122, 1]);
    expect(anim.columns).toBe(2);
    // (an alias is the same entry)
    expect(card.anims[5]).toEqual(anim);
    const strip = await read(join(game, anim.image));
    expect([strip.width, strip.height]).toEqual([820, 40]);
    expect(cells(strip, 3, [410, 20], 2).map(c => c.data[(0 * 410 + 200) * 4])).toEqual([0, 60, 0]);
  });

  it('a still prop card keeps its pixelHeight', async () => {
    const { game, deps } = await fixture({ ensign: { image: 'art/cards/ensign.png', frames: 1, anchor: [0.5, 1], pixelHeight: 20 } });
    await publishOriginalCards(game, deps);
    const card = (await original(game)).cards.ensign;
    expect(card).toEqual({ image: 'art/original/cards/ensign.webp', frames: 1, anchor: [0.5, 1], pixelHeight: 20 });
    // (the frame the repainted still was made from: the middle one, not the first)
    expect([...(await read(join(game, card.image))).data]).toEqual([...frame(1).data]);
  });

  it('writes what the engine overlays, and leaves the bridge, and a card with neither a recipe nor animations, to others', async () => {
    const { game, deps } = await fixture({ ensign: { image: 'art/cards/ensign.png', frames: 1, anchor: [0.5, 1], pixelHeight: 20, anims: { 0: WALK } }, picard: { image: 'art/cards/picard.png', frames: 1, anchor: [0.5, 1] }, 'bridge.worf': { image: 'art/ship/crew/brdgworf.webp', frames: 1, anchor: [0.5, 1] } });
    expect(await publishOriginalCards(game, deps)).toEqual(['ensign']);
    const main = parsePresentation(await readFile(join(game, 'presentation.yaml'), 'utf8'));
    const cards = withOriginalArt(main, await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.cards;
    expect(cards.ensign!.anims[0]!.scale).toBe(1);
    expect(cards.picard!.image).toBe('art/cards/picard.png');
    expect(Object.keys((await original(game)).cards)).toEqual(['ensign']);
  });

  it('finds the sprite of a card no recipe makes by its id without underscores, or the exceptions', async () => {
    expect(cardSpriteFile('la_forge')).toBe('laforge.spr');
    expect(cardSpriteFile('picard')).toBe('picard.spr');
    expect(cardSpriteFile('beam_effect')).toBe('teffect.spr');
    expect(cardSpriteFile('beam_chodak')).toBe('chodbeam.spr');
    expect(cardSpriteFile('carlstrom')).toBe('fedmale.spr');
    expect(cardSpriteFile('butler')).toBe('fedfmale.spr');
    // (an upscaled-only card, `art strips second_ensign --upscale-only`: its still is its first strip, and that strip's original)
    const strip = { ...WALK, image: 'art/cards/second_ensign/0.webp' };
    const { game, images, deps } = await fixture({ second_ensign: { image: strip.image, frames: 1, anchor: [0.5, 1], pixelHeight: 20, anims: { 0: strip } } });
    await writeSprite(images, 'secondensign', [2, 1, 0], 200);
    expect(await publishOriginalCards(game, deps)).toEqual(['second_ensign']);
    const card = (await original(game)).cards.second_ensign;
    expect(card.image).toBe('art/original/cards/second_ensign/0.webp');
    expect(card.anims[0]).toMatchObject({ image: card.image, scale: 1, cell: [410, 20] });
    const img = await read(join(game, card.image));
    expect(cells(img, 3, [410, 20], 2).map(c => c.data[(0 * 410 + 200) * 4])).toEqual([0, 60, 0]);
    expect(cells(img, 3, [410, 20], 2)[0]!.data[0]).toBe(120);
  });

  it('publishes only the card asked for, and refuses one with no recipe or a stale main entry', async () => {
    const { game, deps } = await fixture({ ensign: { image: 'art/cards/ensign.png', frames: 1, anchor: [0.5, 1], anims: { 0: WALK } } });
    await expect(publishOriginalCards(game, { ...deps, only: 'picard' })).rejects.toThrow(/picard/);
    expect(await publishOriginalCards(game, { ...deps, only: 'ensign' })).toEqual(['ensign']);
    await writeFile(join(game, 'presentation.yaml'), stringify({ art: { rooms: {}, cards: { ensign: { image: 'art/cards/ensign.png', frames: 1, anchor: [0.5, 1], anims: { 0: { ...WALK, cell: [1600, 80] } } } } } }));
    await expect(publishOriginalCards(game, deps)).rejects.toThrow(/ensign.*animation 0/);
  });
});

describe('originalPropMask', () => {
  const LIGHT = {
    object: 'lab.light.0210', image: 'art/rooms/lab/s02/mask.lab.light.0210.webp', rect: [10, 20, 10, 20], depth: 300, card: true, aim: [14, 22], home: [null, 40], anim: 0,
    strips: { 0: { images: ['art/cards/light/0.0.webp'], pages: [[81, 80]], cells: [[0, 0, 0, 40, 80, 0, 0], [0, 41, 0, 40, 80, 0, 0]], frames: 3, of: [0, 0, 1], cell: [40, 80], rect: [10, 20, 10, 20], rects: [[10, 20, 10, 20], [10, 20, 10, 20], [10, 20, 10, 20]], delays: [3, 3, 3], loop: true } },
  };
  // (the entries as YAML gives them: plain arrays)
  const prop = (e: object): PropMask => e as PropMask;
  const lightRecipe = async (recipes: string): Promise<CardRecipe> => parseRecipe(await readFile(join(recipes, 'card.light.yaml'), 'utf8'), 'card.light.yaml') as CardRecipe;

  it('a prop\'s atlas keeps the repainted dedupe', async () => {
    const { game, recipes, deps } = await fixture({});
    const out = await originalPropMask(game, prop(LIGHT), await lightRecipe(recipes), deps);
    const strip = (out.strips as unknown as Record<string, { images: string[]; pages: [number, number][]; cells: [number, number, number, number, number, number, number][]; of: number[]; cell: [number, number] }>)['0']!;
    expect(strip.of).toEqual([0, 0, 1]);
    expect(strip.cells).toHaveLength(2);
    expect(strip.cell).toEqual([10, 20]);
    expect(strip.images).toEqual(['art/original/cards/light/0.0.webp']);
    const pages = [await read(join(game, strip.images[0]!))];
    expect([pages[0]!.width, pages[0]!.height]).toEqual(strip.pages[0]);
    const atlas = { pages: strip.pages, cells: strip.cells };
    expect([...unpackCell(pages, atlas, 0, [10, 20]).data]).toEqual([...frame(0).data]);
    expect([...unpackCell(pages, atlas, 1, [10, 20]).data]).toEqual([...frame(3).data]);
    // (the rest is the main entry's: where it is drawn, its timing, how it is aimed at and moved)
    expect(out).toMatchObject({ object: LIGHT.object, rect: LIGHT.rect, depth: 300, card: true, aim: LIGHT.aim, home: LIGHT.home, anim: 0 });
    expect(strip).toMatchObject({ frames: 3, rect: LIGHT.strips[0].rect, rects: LIGHT.strips[0].rects, delays: LIGHT.strips[0].delays, loop: true });
    // (the still is the first frame of the animation it starts on)
    expect(out.image).toBe('art/original/rooms/lab/s02/mask.lab.light.0210.webp');
    expect([...(await read(join(game, out.image))).data]).toEqual([...frame(0).data]);
  });

  it('repacks a grid strip at 1x, and a still prop as its frame', async () => {
    const { game, recipes, deps } = await fixture({});
    const recipe = await lightRecipe(recipes);
    const grid = { ...LIGHT, strips: { 0: { image: 'art/cards/light/0.webp', frames: 3, cell: [40, 80], rect: LIGHT.rect, rects: LIGHT.strips[0].rects, delays: [3, 3, 3], loop: true } } };
    const out = await originalPropMask(game, prop(grid), recipe, deps);
    const strip = (out.strips as unknown as Record<string, { image: string; cell: [number, number] }>)['0']!;
    expect(strip).toMatchObject({ image: 'art/original/cards/light/0.webp', cell: [10, 20] });
    const img = await read(join(game, strip.image));
    expect(cells(img, 3, [10, 20], 3).map(c => [...c.data])).toEqual([0, 0, 3].map(k => [...frame(k).data]));
    // (a prop that is not animated: its still, the frame its animation starts on)
    const still = { object: 'lab.light.0210', image: 'art/rooms/lab/s02/mask.lab.light.0210.webp', rect: [10, 20, 10, 20], depth: 300, card: true };
    const plain = await originalPropMask(game, prop(still), { ...recipe, prop: { ...recipe.prop!, animate: [] } }, deps);
    expect(plain).toEqual({ ...still, image: 'art/original/rooms/lab/s02/mask.lab.light.0210.webp' });
    expect([...(await read(join(game, plain.image))).data]).toEqual([...frame(0).data]);
  });

  it('a still prop is its first frame itself, wherever that sits in the animation\'s cell, and only ever resized nearest', async () => {
    const { game, images, deps } = await fixture({});
    // (its frames 5 pixels apart, leftwards: the packed cell is 20 wide, and the first frame is at its right, not its top-left. Animated by its
    // recipe, so the whole animation is packed, but still in this room: its layer has no strips)
    await writeSprite(images, 'lamp', [0, 1, 2], -5);
    const recipe = parseRecipe(recipeText('lamp', 'prop: { screen: lab.s02, objects: [lab.lamp.0300], anim: 0, animate: [0] }\n'), 'card.lamp.yaml') as CardRecipe;
    const still = { object: 'lab.lamp.0300', image: 'art/rooms/lab/s02/mask.lab.lamp.0300.webp', rect: [10, 20, 10, 20], depth: 300, card: true };
    const out = await originalPropMask(game, prop(still), recipe, deps);
    expect([...(await read(join(game, out.image))).data]).toEqual([...frame(0).data]);
    // (drawn at half its size: every other pixel of it, none blended)
    const small = await originalPropMask(game, prop({ ...still, rect: [10, 20, 5, 10] }), recipe, deps);
    const img = await read(join(game, small.image));
    const f = frame(0);
    const want = new Uint8Array(5 * 10 * 4);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 5; x++) want.set(f.data.subarray(((2 * y) * 10 + 2 * x) * 4, ((2 * y) * 10 + 2 * x) * 4 + 4), (y * 5 + x) * 4);
    expect([img.width, img.height]).toEqual([5, 10]);
    expect([...img.data]).toEqual([...want]);
  });
});
