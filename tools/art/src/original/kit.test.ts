// SPDX-License-Identifier: GPL-3.0-or-later
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { withOriginalArt } from '../../../../engine/src/view/originalArt';
import { parsePresentation } from '../../../../engine/src/view/package';
import { decodePng, encodePng, type Rgba } from '../image';
import { publishOriginalKit } from './kit';
import { ORIGINAL_YAML } from './target';

let tmp = '';
afterEach(() => rm(tmp, { recursive: true, force: true }));

// (the "WebP" is the PNG's bytes)
const codec = { encode: (png: string, out: string) => copyFile(png, out), decode: async (webp: string) => decodePng(new Uint8Array(await readFile(webp))) };
const read = async (path: string): Promise<Rgba> => decodePng(new Uint8Array(await readFile(path)));

/** A `w`x`h` picture whose every pixel says where it is (`k` tells pictures apart), its first pixel half clear. */
function picture(w: number, h: number, k: number): Rgba {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([(i * 7 + k * 40) & 255, (i * 3) & 255, k * 60, 255], i * 4);
  data[3] = 128;
  return { width: w, height: h, data };
}

/** A one-frame sprite `<name>.spr` of the images export. */
async function writeSprite(images: string, name: string, img: Rgba): Promise<void> {
  const dir = join(images, 'images', 'sprites', `${name}.spr`);
  await mkdir(dir, { recursive: true });
  const png = `images/sprites/${name}.spr/0001.png`;
  await writeFile(join(images, png), encodePng(img));
  await writeFile(join(dir, 'sprite.json'), JSON.stringify({ anims: [0], entries: [{ type: 'sprite', width: img.width, height: img.height, png }] }));
}

const variant = '[{ name: a, sampling: { seed: 1, steps: 2, cfg: 1, sampler: euler, scheduler: normal }, prompt: p, denoise: 0.5 }]';

async function fixture(art: object) {
  tmp = await mkdtemp(join(tmpdir(), 'original-kit-'));
  const game = join(tmp, 'game');
  const images = join(tmp, 'images');
  const recipes = join(tmp, 'recipes');
  for (const d of [game, images, recipes]) await mkdir(d, { recursive: true });
  await writeSprite(images, 'rikhead', picture(6, 5, 1));
  await writeSprite(images, 'tricord', picture(4, 3, 2));
  await writeFile(join(recipes, 'avatar.riker.yaml'), `id: avatar.riker\nkind: avatar\nobject: riker\nbase: { sprite: rikhead.spr }\nvariants: ${variant}\n`);
  await writeFile(join(recipes, 'icon.tricorder.yaml'), `id: icon.tricorder\nkind: icon\nobject: tricorder\nsource: { sprite: tricord.spr }\nvariants: ${variant}\n`);
  await writeFile(join(game, 'presentation.yaml'), stringify({ art }));
  return { game, images, deps: { imagesDir: images, recipes, ...codec } };
}

describe('publishOriginalKit', () => {
  it('aliases share one original', async () => {
    const { game, deps } = await fixture({
      portraits: { riker: 'art/avatars/riker.webp', 'lab.riker.0101': 'art/avatars/riker.webp' },
      icons: { tricorder: 'art/icons/tricorder.webp' },
    });
    const r = await publishOriginalKit(game, deps);
    expect(r.files).toEqual(['art/original/avatars/riker.webp', 'art/original/icons/tricorder.webp']);
    expect(await readdir(join(game, 'art', 'original', 'avatars'))).toEqual(['riker.webp']);
    const art = parse(await readFile(join(game, ORIGINAL_YAML), 'utf8')).art;
    expect(art.portraits).toEqual({ riker: 'art/original/avatars/riker.webp', 'lab.riker.0101': 'art/original/avatars/riker.webp' });
    expect(art.icons).toEqual({ tricorder: 'art/original/icons/tricorder.webp' });
    // (the portrait is the game's head with its clear edge flattened to black; the icon its own pixels, alpha and all)
    const head = await read(join(game, 'art', 'original', 'avatars', 'riker.webp'));
    expect([head.width, head.height]).toEqual([6, 5]);
    expect([...head.data.subarray(0, 4)]).toEqual([Math.round(40 * 128 / 255), 0, Math.round(60 * 128 / 255), 255]);
    expect(await read(join(game, 'art', 'original', 'icons', 'tricorder.webp'))).toEqual(picture(4, 3, 2));
    // (and the engine takes it)
    const main = parsePresentation(await readFile(join(game, 'presentation.yaml'), 'utf8'));
    expect(withOriginalArt(main, await readFile(join(game, ORIGINAL_YAML), 'utf8')).art.portraits!['lab.riker.0101']).toBe('art/original/avatars/riker.webp');
  });

  it('refuses a picture no recipe makes', async () => {
    const { game, deps } = await fixture({ portraits: { worf: 'art/avatars/worf.webp' } });
    await expect(publishOriginalKit(game, deps)).rejects.toThrow(/avatar\.worf\.yaml/);
  });
});
