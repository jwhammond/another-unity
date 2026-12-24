// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the original set covers (Plan 36): each entry of presentation.yaml the original set is meant to have its own of, and which of them
 * presentation.original.yaml still lacks (an entry it lacks keeps its repainted art in ORIGINAL).
 */
import type { PresentationConfig } from '../../../../engine/src/view/package';

type Art = PresentationConfig['art'];
type Station = NonNullable<Art['ship'][keyof Art['ship']]>;

/** presentation.original.yaml's `art`, as far as what it covers goes: which entries each section has (a ship station's fields each optional). */
export interface OriginalArt {
  rooms?: Record<string, unknown>;
  cards?: Record<string, unknown>;
  portraits?: Record<string, unknown>;
  icons?: Record<string, unknown>;
  ship?: Partial<Record<keyof Art['ship'], { plate?: string; window?: string; hails?: Record<string, unknown> }>>;
}

/** The categories `original status` counts, in its order: the bridge crew's cards (`bridge.<object>`) apart from the away team's. */
export const ORIGINAL_CATEGORIES = ['rooms', 'cards', 'bridge', 'portraits', 'icons', 'ship', 'hails'] as const;
export type OriginalCategory = (typeof ORIGINAL_CATEGORIES)[number];

interface Want {
  category: OriginalCategory;
  key: string;
  /** Whether `original` has its own. */
  has: (original: OriginalArt) => boolean;
}

function wants(main: PresentationConfig): Want[] {
  const art = main.art;
  const out: Want[] = [];
  for (const key of Object.keys(art.rooms)) out.push({ category: 'rooms', key, has: o => o.rooms?.[key] !== undefined });
  for (const key of Object.keys(art.cards)) out.push({ category: key.startsWith('bridge.') ? 'bridge' : 'cards', key, has: o => o.cards?.[key] !== undefined });
  for (const section of ['portraits', 'icons'] as const) for (const key of Object.keys(art[section] ?? {})) out.push({ category: section, key, has: o => o[section]?.[key] !== undefined });
  for (const [station, entry] of Object.entries(art.ship) as [keyof Art['ship'], Station][]) {
    for (const field of ['plate', 'window'] as const) if (entry[field] !== undefined) out.push({ category: 'ship', key: `${station}.${field}`, has: o => o.ship?.[station]?.[field] !== undefined });
  }
  for (const [station, entry] of Object.entries(art.ship) as [keyof Art['ship'], Station][]) {
    for (const stem of Object.keys(entry.hails ?? {})) out.push({ category: 'hails', key: stem, has: o => o.ship?.[station]?.hails?.[stem] !== undefined });
  }
  return out;
}

/** Every entry the original set is meant to cover, by category: the main's rooms, cards, portraits, icons, ship plates and window, and hails. */
export function originalWants(main: PresentationConfig): { category: OriginalCategory; key: string }[] {
  return wants(main).map(({ category, key }) => ({ category, key }));
}

/** The entries of `originalWants(main)` that `original` (presentation.original.yaml's `art`) has no picture of its own for. */
export function originalGaps(main: PresentationConfig, original: OriginalArt): { category: OriginalCategory; key: string }[] {
  return wants(main).filter(w => !w.has(original)).map(({ category, key }) => ({ category, key }));
}

/** `original status`'s lines: each category's covered and missing counts, then the missing keys by category (key names only). */
export function statusLines(main: PresentationConfig, original: OriginalArt): string[] {
  const all = originalWants(main);
  const gaps = originalGaps(main, original);
  const lines: string[] = [];
  for (const category of ORIGINAL_CATEGORIES) {
    const total = all.filter(w => w.category === category).length;
    const missing = gaps.filter(g => g.category === category).length;
    lines.push(`${category.padEnd(9)} ${String(total - missing).padStart(4)} covered ${String(missing).padStart(4)} missing`);
  }
  for (const category of ORIGINAL_CATEGORIES) {
    const keys = gaps.filter(g => g.category === category).map(g => g.key);
    if (keys.length > 0) lines.push(`missing ${category}: ${keys.join(', ')}`);
  }
  return lines;
}
