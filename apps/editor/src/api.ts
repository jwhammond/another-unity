// SPDX-License-Identifier: GPL-3.0-or-later
/** The editor's side of the dev server's game API (server/plugin.ts). */
import type { GameFile, SaveResult } from './server/gameApi';

export type { GameFile, SaveResult };

async function problemOf(res: Response): Promise<string> {
  const text = await res.text();
  try {
    return (JSON.parse(text) as { problems?: string[] }).problems?.join('\n') ?? text;
  } catch {
    return text;
  }
}

export async function loadGame(): Promise<{ id: string; files: GameFile[]; media: string[] }> {
  const res = await fetch('/api/game');
  if (!res.ok) throw new Error(`loading the game failed (${res.status}): ${await problemOf(res)}`);
  return res.json() as Promise<{ id: string; files: GameFile[]; media: string[] }>;
}

/** Saves the files (a null text deletes one); a refusal (bad path, invalid game, stale base) comes back as a result, anything else throws. */
export async function saveFiles(changes: { path: string; text: string | null; baseHash: string | null }[]): Promise<SaveResult> {
  const res = await fetch('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }) });
  if (res.ok || res.status === 400 || res.status === 409 || res.status === 422) return res.json() as Promise<SaveResult>;
  throw new Error(`saving failed (${res.status}): ${await problemOf(res)}`);
}

/** Copies a picture into the game at path (under art/). */
export async function importMedia(path: string, file: Blob): Promise<{ ok: boolean; problems: string[] }> {
  const res = await fetch(`/api/import?path=${encodeURIComponent(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  if (res.ok || res.status === 400) {
    const r = (await res.json()) as { ok: boolean; problems?: string[] };
    return { ok: r.ok, problems: r.problems ?? [] };
  }
  throw new Error(`importing ${path} failed (${res.status}): ${await problemOf(res)}`);
}
