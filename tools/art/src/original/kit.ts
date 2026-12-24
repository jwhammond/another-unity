// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The original set's kit (Plan 36): the away team's portraits and the items' icons as the game draws them, at their own pixels, for every key
 * `art publish-kit` recorded.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { avatarRecipe, gamePortrait } from '../avatar';
import { iconRecipe, iconSource } from '../icon';
import type { Rgba } from '../image';
import { RECIPES } from './cards';
import { setOriginal, writeOriginal, type OriginalDeps } from './target';

export interface OriginalKitDeps extends OriginalDeps {
  /** The images export (e.g. ~/pcode/unity-raw/runs/images/media): the heads' and the sprite icons' frames. */
  imagesDir: string;
  /** For an icon cut from an MRG picture: reads a member of the game zip. */
  readGame?: (member: string) => Promise<Uint8Array>;
  /** Default: the repo's art/recipes, where avatar.<id>.yaml names each portrait's head and icon.<id>.yaml each icon's source. */
  recipes?: string;
}

/** The kit's two sections: where publish-kit writes each one's files, and the recipe that names the original of `art/<dir>/<id>.webp`. */
const SECTIONS = [
  { section: 'portraits', dir: 'avatars', recipe: 'avatar' },
  { section: 'icons', dir: 'icons', recipe: 'icon' },
] as const;

/**
 * For every key of presentation.yaml's `art.portraits` and `art.icons` (each speaker and object alias included): the original of the file it
 * names, written at art/original/avatars/<id>.webp or art/original/icons/<id>.webp, then the section set whole in presentation.original.yaml.
 * A portrait's original is the game's head (`gamePortrait`, its clear edge flattened to black, as the repaint was made from), an icon's the game's
 * icon (`iconSource`), each named by the recipe of the file's id. Keys that share a file share the one original. Returns the files written.
 */
export async function publishOriginalKit(gameDir: string, deps: OriginalKitDeps): Promise<{ portraits: string[]; icons: string[]; files: string[] }> {
  const main = parseYaml(await readFile(join(gameDir, 'presentation.yaml'), 'utf8')) as { art?: { portraits?: Record<string, string>; icons?: Record<string, string> } } | null;
  const recipes = deps.recipes ?? RECIPES;
  const files: string[] = [];
  const keys = { portraits: [] as string[], icons: [] as string[] };
  for (const { section, dir, recipe } of SECTIONS) {
    const entries = Object.entries(main?.art?.[section] ?? {});
    if (entries.length === 0) continue;
    const made = new Map<string, string>();
    const out: Record<string, string> = {};
    for (const [key, file] of entries) {
      let rel = made.get(file);
      if (rel === undefined) {
        const m = new RegExp(`^art/${dir}/([a-z0-9_]+)\\.webp$`).exec(file);
        if (!m) throw new Error(`${section}.${key}: ${file} isn't art/${dir}/<id>.webp, which art publish-kit writes`);
        const path = join(recipes, `${recipe}.${m[1]}.yaml`);
        const text = await readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => {
          throw e.code === 'ENOENT' ? new Error(`${section}.${key}: no recipe ${path} names the original of ${file}`) : e;
        });
        rel = await writeOriginal(gameDir, file, await kitOriginal(section, parseYaml(text), deps), deps);
        made.set(file, rel);
        files.push(rel);
      }
      out[key] = rel;
    }
    await setOriginal(gameDir, [section], out);
    keys[section] = Object.keys(out);
  }
  return { ...keys, files };
}

/** The game's own picture a portrait or icon recipe (parsed YAML) names. */
async function kitOriginal(section: 'portraits' | 'icons', recipe: unknown, deps: OriginalKitDeps): Promise<Rgba> {
  if (section === 'portraits') return gamePortrait(deps.imagesDir, avatarRecipe.parse(recipe).base);
  return iconSource(iconRecipe.parse(recipe), deps);
}
