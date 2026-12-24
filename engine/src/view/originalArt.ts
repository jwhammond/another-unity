// SPDX-License-Identifier: GPL-3.0-or-later
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { ArtSet } from '../web/settings';
import { artSchema, type GamePackage, type PresentationConfig } from './package';

/**
 * The original art set's presentation (Plan 36): an `art:` section of the original's own pictures, written by the art tools'
 * `original publish`, which ORIGINAL overlays on presentation.yaml's.
 */
export const ORIGINAL_PRESENTATION = 'presentation.original.yaml';

const stations = artSchema.shape.ship.removeDefault();

/**
 * What the file may hold: any of the `art` section's keys, each checked as presentation.yaml's is. A ship station's fields are all
 * optional, and take no defaults, as they go over the main station's one by one.
 */
const originalSchema = z.object({
  art: artSchema.partial().extend({
    ship: z.record(stations.keySchema, stations.valueSchema.innerType().partial()).optional(),
  }).optional(),
}).strict();

/** The `art` sections ORIGINAL puts over presentation.yaml's. */
const OVERLAID: ReadonlySet<string> = new Set(['rooms', 'cards', 'portraits', 'icons', 'ship']);

/** The game's presentation.original.yaml, where it was published. */
export function originalArtText(pkg: GamePackage): string | undefined {
  return pkg.files.find(f => f.path === ORIGINAL_PRESENTATION)?.text;
}

/**
 * `p` with the original art set over its art (spec §3.2): a room, card, portrait or icon the original file has replaces the main
 * one whole (a room loses its depth, normal and glTF); a ship station takes the original's fields one by one, its hails one by one;
 * combat's repaint (`space`) and the admin console's HD pictures go. An entry the file lacks keeps its repainted art.
 */
export function withOriginalArt(p: PresentationConfig, text: string): PresentationConfig {
  try {
    const original = originalSchema.parse(parseYaml(text) ?? {}).art ?? {};
    // (any other section is valid art but goes nowhere: said, so a publish that wrote one isn't silently lost)
    const unused = Object.entries(original).filter(([k, v]) => v !== undefined && !OVERLAID.has(k)).map(([k]) => k);
    if (unused.length) console.warn(`${ORIGINAL_PRESENTATION}: ORIGINAL uses only its ${[...OVERLAID].join(', ')}; it leaves out ${unused.join(', ')}`);
    const art = { ...p.art };
    delete art.space;
    if (art.admin) {
      art.admin = { ...art.admin };
      delete art.admin.hd;
    }
    if (original.rooms) art.rooms = { ...art.rooms, ...original.rooms };
    if (original.cards) art.cards = { ...art.cards, ...original.cards };
    if (original.portraits) art.portraits = { ...art.portraits, ...original.portraits };
    if (original.icons) art.icons = { ...art.icons, ...original.icons };
    if (original.ship) {
      art.ship = { ...art.ship };
      for (const [station, entry] of Object.entries(original.ship) as [keyof typeof art.ship, NonNullable<(typeof original.ship)[keyof typeof art.ship]>][]) {
        const main = art.ship[station];
        // (a station only the original has is checked whole, as presentation.yaml's are)
        if (!main) {
          art.ship[station] = stations.valueSchema.parse(entry);
          continue;
        }
        const merged = { ...main, ...entry };
        if (main.hails && entry.hails) merged.hails = { ...main.hails, ...entry.hails };
        art.ship[station] = merged;
      }
    }
    return { ...p, art };
  } catch (err) {
    throw new Error(`${ORIGINAL_PRESENTATION}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** `?artset=`: a set for this page load, or nothing (absent, or neither word). */
export function artSetParam(value: string | null): ArtSet | undefined {
  return value === 'original' || value === 'repainted' ? value : undefined;
}

/** The package to start with the set `wanted`, and the set it has: ORIGINAL only where the game has the original's file. */
export function withArtSet(pkg: GamePackage, wanted: ArtSet): { pkg: GamePackage; artSet: ArtSet } {
  const text = wanted === 'original' ? originalArtText(pkg) : undefined;
  if (text === undefined) return { pkg, artSet: 'repainted' };
  return { pkg: { ...pkg, presentation: withOriginalArt(pkg.presentation, text) }, artSet: 'original' };
}

/**
 * The page's start (Plan 36): the package with the set `wanted`, the set it has, and whether ORIGINAL can be offered, which needs the
 * game's original file to read. One that doesn't is warned about, naming it, and the game starts in the repainted art with no ORIGINAL
 * (a hot reload's withArtSet throws instead, for the dev tools to list).
 */
export function startingArt(pkg: GamePackage, wanted: ArtSet, warn: (message: string) => void = m => console.warn(m)): { pkg: GamePackage; artSet: ArtSet; originalArt: boolean } {
  const text = originalArtText(pkg);
  if (text === undefined) return { pkg, artSet: 'repainted', originalArt: false };
  let presentation: PresentationConfig;
  try {
    presentation = withOriginalArt(pkg.presentation, text);
  } catch (err) {
    warn(`${err instanceof Error ? err.message : String(err)} (the repainted art is shown, and ORIGINAL isn't offered)`);
    return { pkg, artSet: 'repainted', originalArt: false };
  }
  return wanted === 'original' ? { pkg: { ...pkg, presentation }, artSet: 'original', originalArt: true } : { pkg, artSet: 'repainted', originalArt: true };
}
