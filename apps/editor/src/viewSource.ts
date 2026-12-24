// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The game as the view-only build (VITE_EDITOR_VIEW=1, the site's /design) has it: its files and pictures bundled in, where the dev
 * editor asks the dev server. vite.config.ts puts this file in place of api.ts and media.ts in that build, so their requests to the
 * server are never in it; it has the same exports. `@view-game` is the build's alias for games/<id>, which vite.config.ts has checked
 * is public (and not games/unity).
 */
import type { GameFile, SaveResult } from './server/gameApi';

export type { GameFile, SaveResult };

/** What the dev server's load reads: the yaml and the rooms' JSON (server/gameApi.ts `openGame`). */
const TEXTS = import.meta.glob<string>(['@view-game/**/*.yaml', '@view-game/rooms/**/*.json'], { query: '?raw', import: 'default', eager: true });
/** The pictures it shows (no audio: the view plays nothing). */
const ART = import.meta.glob<string>('@view-game/art/**/*.{webp,png,jpg}', { query: '?url', import: 'default', eager: true });

const ID = import.meta.env.VITE_EDITOR_GAME as string;
/** A glob's key (games/<id>/'s file, relative to this one) as a path in the game. */
const pathOf = (key: string): string => key.slice(key.indexOf(`games/${ID}/`) + `games/${ID}/`.length);

const files: GameFile[] = Object.entries(TEXTS).map(([key, text]) => ({ path: pathOf(key), text, hash: '' })).sort((a, b) => (a.path < b.path ? -1 : 1));
const art = new Map(Object.entries(ART).map(([key, url]) => [pathOf(key), url]));

/** The names of every file under art/ and audio/voice/ (vite.config.ts), as the dev server lists them, so the checks find each voice file. */
const MEDIA = JSON.parse(import.meta.env.VITE_EDITOR_VIEW_MEDIA as string) as string[];

export async function loadGame(): Promise<{ id: string; files: GameFile[]; media: string[] }> {
  return { id: ID, files, media: MEDIA };
}

const READ_ONLY = 'the view build changes nothing';

export async function saveFiles(_changes: { path: string; text: string | null; baseHash: string | null }[]): Promise<SaveResult> {
  throw new Error(READ_ONLY);
}

export async function importMedia(_path: string, _file: Blob): Promise<{ ok: boolean; problems: string[] }> {
  throw new Error(READ_ONLY);
}

export function mediaUrl(path: string): string | undefined {
  return art.get(path);
}
