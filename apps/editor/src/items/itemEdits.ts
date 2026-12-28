// SPDX-License-Identifier: GPL-3.0-or-later
/** The Items screen's edits (spec 2026-12-26-editor-items): a new item's file, carried at the start, delete, and its height. */
import type { GameContent } from '@another-unity/engine';
import { isMap, parse, stringify } from 'yaml';
import { itemRefs } from '../model/items';
import { editYaml, readYaml } from '../model/yamlEdit';

export class ItemError extends Error {}

export const ITEM_ID = /^[a-z][a-z0-9_]*$/;

/** An id from the item's name ('Isolinear rod' → isolinear_rod), numbered from _2 past any taken. */
export function itemId(name: string, taken: (id: string) => boolean): string {
  return idFromName(name, taken, 'item');
}

/** An id (/^[a-z][a-z0-9_]*$/) from a name, `fallback` for a name without a letter, numbered from _2 past any taken. */
export function idFromName(name: string, taken: (id: string) => boolean, fallback: string): string {
  // (an accented letter splits into the letter and its mark)
  const base = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^[0-9_]+|_+$/g, '') || fallback;
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}_${n}`;
  return id;
}

/** A new item's file: neither carried nor lying anywhere. */
export function newItemFile(id: string, name: string): { path: string; text: string } {
  return { path: `objects/items/${id}.yaml`, text: stringify({ id, name, screen: null }, { lineWidth: 0 }) };
}

/** The item file's text, carried at the start or not. An item lying in a scene can't be either. */
export function setCarried(text: string, carried: boolean): string {
  const def = parse(text) as { id: string; screen: string | null };
  if (def.screen !== null) throw new ItemError(`${def.id} lies in ${def.screen}`);
  return editYaml(text, [carried ? { path: ['inventory'], value: true } : { path: ['inventory'], delete: true }]);
}

/** The most rules a refusal names. */
const LISTED = 5;

/** Why the item can't be deleted (it lies in a scene, or rules are about it), or null. */
export function deleteRefusal(c: GameContent, id: string): string | null {
  const refs = itemRefs(c, id);
  if (refs.length === 0) return null;
  const { name, screen } = c.objects[id] ?? { name: id, screen: null };
  if (refs.some(r => r.kind === 'placed')) return `${name} lies in ${screen}`;
  // (a rule list that both answers to the item and takes it is one rule to the reader)
  // (by id as well: two objects may share a name)
  const labels = [...new Map(refs.map(r => [JSON.stringify([r.source, r.id, r.label]), r.label])).values()];
  const more = labels.length > LISTED ? ` and ${labels.length - LISTED} more` : '';
  return `${name} is used by ${labels.length} rule${labels.length === 1 ? '' : 's'}: ${labels.slice(0, LISTED).join(', ')}${more}`;
}

/** How tall an item is drawn in a scene until it is given a height, in metres. */
export const ITEM_HEIGHT = 0.15;

/** The item's height from editor.yaml (its text, or undefined without one). */
export function itemHeight(layoutText: string | undefined, id: string): number {
  const layout = parse(layoutText ?? '') as { items?: Record<string, { height?: unknown }> } | null;
  const height = layout?.items?.[id]?.height;
  return typeof height === 'number' ? height : ITEM_HEIGHT;
}

/** editor.yaml's text with the item's height set, and the maps on the way to it in block style. */
export function setItemHeight(layoutText: string | undefined, id: string, metres: number): string {
  return setSetting(layoutText, id, 'height', metres);
}

/**
 * The item's own scene picture, a path under art/, or undefined where the icon is used: the one editor.yaml names (items.<id>.picture),
 * if the game has it. A picture left in art/ is not enough: the editor can't delete media, and one may be there per extension.
 */
export function itemPicture(media: string[], layoutText: string | undefined, id: string): string | undefined {
  const layout = parse(layoutText ?? '') as { items?: Record<string, { picture?: unknown }> } | null;
  const picture = layout?.items?.[id]?.picture;
  return typeof picture === 'string' && media.includes(picture) ? picture : undefined;
}

/** editor.yaml's text with the item's own scene picture named, or, for null, with the item back on its icon. */
export function setItemPicture(layoutText: string | undefined, id: string, picture: string | null): string {
  return setSetting(layoutText, id, 'picture', picture);
}

function setSetting(layoutText: string | undefined, id: string, key: 'height' | 'picture', value: number | string | null): string {
  const doc = readYaml(layoutText ?? '');
  const path = ['items', id, key];
  if (value === null) doc.deleteIn(path);
  else doc.setIn(path, value);
  for (let i = 0; i < path.length; i++) {
    const map = doc.getIn(path.slice(0, i), true);
    if (isMap(map)) map.flow = false;
  }
  return doc.toString({ lineWidth: 0 });
}
