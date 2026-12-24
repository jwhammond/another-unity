// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The original set's rooms (Plan 36): each room's background as the original shows it, 640x480, and its occlusion layers cut from that
 * background 1:1, for the rooms presentation.yaml has.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { decodePng } from '../image';
import { cutOriginalMask, findMasks, maskFrame, type MaskRect } from '../masks';
import { originalBackground } from '../originals';
import { backgroundOf, parseRecipe, type CardRecipe } from '../recipe';
import { cardRecipes, originalPropMask, RECIPES, type PropMask } from './cards';
import { setOriginal, writeOriginal, type OriginalDeps } from './target';

/** A mask entry of presentation.yaml's room, as `art masks` wrote it (the keys this needs; the rest are copied as they are). */
interface MaskEntry {
  object: string;
  image: string;
  rect: MaskRect;
  card?: boolean;
  [key: string]: unknown;
}

export interface OriginalRoomDeps extends OriginalDeps {
  /** The images export (e.g. ~/pcode/unity-raw/runs/images/media): the backgrounds and the mask sprites' frames. */
  imagesDir: string;
  /** The raw export (e.g. ~/pcode/unity-raw/runs/export/raw): the objects the masks are. */
  rawDir: string;
  /** One screen (lab.s01), not every room. */
  only?: string;
  /** Default: the repo's art/recipes, where each room's recipe (<screen>.yaml) names its background and each prop's card recipe (card.<object>.yaml) its sprite. */
  recipes?: string;
}

/**
 * For each room in presentation.yaml's `art.rooms` (or `only`): writes art/original/rooms/<world>/<sNN>/plate.webp, the original's background
 * of the room's recipe as `art publish` reads it, and each of its masks cut from that background 1:1, then sets presentation.original.yaml's
 * `rooms.<screen>` to `{ plate, masks }`: the room's whole entry in ORIGINAL, so no depth, normal or glTF. Each mask is the main entry with its
 * `image` the original's; a prop's (`card`) has its pictures the sprite's own at 1x (`originalPropMask`), from the card recipe that draws it
 * there. Returns the screens written.
 */
export async function publishOriginalRooms(gameDir: string, deps: OriginalRoomDeps): Promise<string[]> {
  const main = parseYaml(await readFile(join(gameDir, 'presentation.yaml'), 'utf8')) as { art?: { rooms?: Record<string, { masks?: MaskEntry[] }> } } | null;
  const rooms = main?.art?.rooms ?? {};
  const screens = deps.only === undefined ? Object.keys(rooms) : [deps.only];
  if (deps.only !== undefined && !rooms[deps.only]) throw new Error(`${deps.only}: presentation.yaml has no room of that name (art publish it first)`);
  const written: string[] = [];
  let recipes: CardRecipe[] | undefined;
  for (const screen of screens) {
    const m = /^([a-z0-9]+)\.(s[0-9a-f]{2})$/.exec(screen);
    if (!m) throw new Error(`"${screen}" isn't a screen id like lab.s01`);
    const file = join(deps.recipes ?? RECIPES, `${screen}.yaml`);
    const recipe = parseRecipe(await readFile(file, 'utf8'), file);
    if (recipe.kind !== 'repaint') throw new Error(`${file} is a ${recipe.kind} recipe, not a room's plate`);
    const background = decodePng(await originalBackground(deps.imagesDir, backgroundOf(recipe)));
    const mains = rooms[screen]!.masks ?? [];
    // (the exports' masks, found as `art masks` finds them: a main entry they lack, or have somewhere else, was cut from what the game no longer has)
    const sources = mains.some(e => !e.card) ? await findMasks({ rawDir: deps.rawDir, imagesDir: deps.imagesDir, gameDir }, screen) : [];
    for (const e of mains.filter(e => !e.card)) {
      const source = sources.find(s => s.object === e.object);
      if (!source) throw new Error(`${screen}: the mask ${e.object} in presentation.yaml is not in the exports (art masks ${screen} again)`);
      if (source.rect.join() !== e.rect.join()) throw new Error(`${screen}: the mask ${e.object} is at ${e.rect.join(',')} in presentation.yaml but ${source.rect.join(',')} in the exports (art masks ${screen} again)`);
    }
    // (each prop's card recipe, found as `art masks` finds it: one that lists the object in this room)
    const props = new Map<string, CardRecipe>();
    for (const e of mains.filter(e => e.card)) {
      recipes ??= await cardRecipes(deps.recipes);
      const recipe = recipes.find(r => r.prop && [r.prop.screen, ...r.prop.screens].includes(screen) && r.prop.objects.includes(e.object));
      if (!recipe) throw new Error(`${screen}: no card recipe draws the prop ${e.object} in presentation.yaml there (art masks ${screen} again)`);
      props.set(e.object, recipe);
    }
    const plate = await writeOriginal(gameDir, `art/rooms/${m[1]}/${m[2]}/plate.webp`, background, deps);
    const masks: MaskEntry[] = [];
    for (const e of mains) {
      if (e.card) {
        masks.push(await originalPropMask(gameDir, e as PropMask, props.get(e.object)!, deps));
        continue;
      }
      const source = sources.find(s => s.object === e.object)!;
      const cut = cutOriginalMask(background, await maskFrame(source), e.rect);
      masks.push({ ...e, image: await writeOriginal(gameDir, e.image, cut, deps) });
    }
    await setOriginal(gameDir, ['rooms', screen], { plate, masks });
    written.push(screen);
  }
  return written;
}
