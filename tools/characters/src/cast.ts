// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The example crew in a game: copies each rendered card into games/<id>/art/cards/<crew id>/ and writes its entry into the game's
 * presentation.yaml (art.cards), keeping the rest of the file and its comments. `editor:new` uses it; so does `npm run characters -- apply`.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, parseDocument } from 'yaml';
import { CAST_DIR, loadCast } from './spec';
import type { CardEntry } from './render';

export const RENDERS_DIR = fileURLToPath(new URL('../../../art/characters/renders/', import.meta.url));

/** The example crew's ids and names, in the cast's order (art/characters/*.yaml). */
export function exampleCrew(dir: string = fileURLToPath(CAST_DIR)): { id: string; name: string }[] {
  return loadCast(dir).map(c => ({ id: c.id, name: c.name }));
}

/** A rendered card's directory (writeCard's output): renders/<character>/card. */
export function cardDir(renders: string, character: string): string {
  return join(renders, character, 'card');
}

/** Whether every one of these characters has a rendered card. */
export function haveCards(renders: string, characters: string[]): boolean {
  return characters.every(c => existsSync(join(cardDir(renders, c), 'card.json')));
}

/** An entry's images moved from the card's own directory ('./x.webp') to `prefix` ('art/cards/captain/x.webp'). */
export function rebase(entry: CardEntry, prefix: string): CardEntry {
  const at = (p: string) => `${prefix}/${p.replace(/^\.\//, '')}`;
  return { ...entry, image: at(entry.image), anims: Object.fromEntries(Object.entries(entry.anims).map(([k, a]) => [k, { ...a, image: at(a.image) }])) };
}

/** presentation.yaml's text with art.cards[crew] set to each entry; the rest of the document (comments, order) is kept. */
export function withCards(text: string, cards: Record<string, CardEntry>): string {
  const doc = parseDocument(text.trim() === '' ? '{}' : text);
  if (doc.errors.length > 0) throw new Error(`presentation.yaml: ${doc.errors[0]!.message}`);
  // (a new game's file is `{}`: written into as it is, the whole document would stay one flow map)
  if (isMap(doc.contents) && doc.contents.items.length === 0) doc.contents.flow = false;
  for (const [crew, entry] of Object.entries(cards)) {
    const node = doc.createNode(entry);
    // (cell, anchor and delays stay short lists on one line)
    const lists = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      const o = n as { items?: unknown[]; flow?: boolean; value?: unknown };
      if (Array.isArray(o.items)) {
        if (o.items.every(i => typeof i === 'object' && i !== null && 'value' in i && typeof (i as { value: unknown }).value === 'number')) o.flow = true;
        o.items.forEach(i => lists((i as { value?: unknown }).value ?? i));
      }
    };
    lists(node);
    doc.setIn(['art', 'cards', crew], node);
  }
  return doc.toString({ lineWidth: 0 });
}

/**
 * Puts the characters' cards into games/<id>: `crew` maps a crew member's id to the character whose card it gets. Returns the
 * files written, relative to the game. Throws, writing nothing, when a card has not been rendered.
 */
export function applyCast(gameDir: string, crew: Record<string, string>, renders: string = RENDERS_DIR): string[] {
  const missing = Object.values(crew).filter(c => !haveCards(renders, [c]));
  if (missing.length > 0) throw new Error(`no rendered card for ${missing.join(', ')}: run npm run characters -- render`);
  const written: string[] = [];
  const entries: Record<string, CardEntry> = {};
  for (const [member, character] of Object.entries(crew)) {
    const from = cardDir(renders, character);
    const rel = `art/cards/${member}`;
    const to = join(gameDir, rel);
    rmSync(to, { recursive: true, force: true });
    mkdirSync(to, { recursive: true });
    for (const f of readdirSync(from).filter(f => f.endsWith('.webp')).sort()) {
      copyFileSync(join(from, f), join(to, f));
      written.push(`${rel}/${f}`);
    }
    entries[member] = rebase(JSON.parse(readFileSync(join(from, 'card.json'), 'utf8')) as CardEntry, rel);
  }
  const presentation = join(gameDir, 'presentation.yaml');
  writeFileSync(presentation, withCards(existsSync(presentation) ? readFileSync(presentation, 'utf8') : '{}\n', entries));
  written.push('presentation.yaml');
  return written;
}
