// SPDX-License-Identifier: GPL-3.0-or-later
/** Voice ids and the voice files under audio/voice/: what the choice panel and the checks call missing. */
import type { ResponseDef } from '@another-unity/engine';

/** The names a voice id may match among the game's media: each file under audio/voice/, with and without its extension. */
export function voiceNames(media: string[]): Set<string> {
  const names = new Set<string>();
  for (const path of media) {
    if (!path.startsWith('audio/voice/')) continue;
    const base = path.slice(path.lastIndexOf('/') + 1);
    names.add(base);
    names.add(base.replace(/\.[^.]*$/, ''));
  }
  return names;
}

/** The voice ids a choice names: its own, its per-speaker ones, its variants', its replies' and its exchange's. */
export function responseVoices(r: ResponseDef): string[] {
  return [
    r.voice,
    ...Object.values(r.voices ?? {}),
    ...Object.values(r.variants ?? {}).map(l => l.voice),
    ...(r.replies ?? []).map(l => l.voice),
    ...(r.exchange ?? []).map(l => l.voice),
  ].filter((v): v is string => v !== undefined && v !== '');
}

/** The voice ids a choice names, and those with no file of that name under audio/voice/ (in `media`). */
export function missingVoices(r: ResponseDef, media: string[]): { voices: number; missing: string[] } {
  const names = voiceNames(media);
  const voices = responseVoices(r);
  return { voices: voices.length, missing: voices.filter(v => !names.has(v)) };
}
