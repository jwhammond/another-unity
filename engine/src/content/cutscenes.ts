// SPDX-License-Identifier: GPL-3.0-or-later
import type { CueDo, CueFx, Effect } from './types';

/** The kinds of cue that aren't rule effects (`beam` is both: see isCueFx). */
export const CUE_KINDS = ['walk', 'anim', 'fire', 'beam', 'caption', 'card', 'pan', 'fade'] as const;
export type CueKind = (typeof CUE_KINDS)[number];

/** How long a caption or card stays, and a pan takes, when the cue doesn't say. */
export const CAPTION_SECONDS = 3;
export const PAN_SECONDS = 1;

/** A cutscene's id, which is its file's name. */
export const CUTSCENE_ID = /^[a-z][a-z0-9_]*$/;

/** Whether this is a cue's own kind rather than a rule effect: a `beam` with `who` is the cue, with `to` the effect. */
export function isCueFx(d: CueDo): d is CueFx {
  if ('beam' in d) return 'who' in d.beam;
  return CUE_KINDS.some(kind => kind in d);
}

/** The rule effect a cue runs, or null for a cue's own kind. */
export function cueEffect(d: CueDo): Effect | null {
  return isCueFx(d) ? null : d;
}

/** The object a cue is about: a cue kind's `who`, a `say`'s speaker or an `alter`'s object. */
export function cueWho(d: CueDo): string | null {
  if ('walk' in d) return d.walk.who;
  if ('anim' in d) return d.anim.who;
  if ('fire' in d) return d.fire.who;
  if ('beam' in d) return 'who' in d.beam ? d.beam.who : null;
  if ('say' in d) return d.say.who;
  if ('alter' in d) return d.alter.object;
  return null;
}

/** What a cue does, by name: its one key besides `stop`. */
export function cueKey(d: CueDo): string {
  return Object.keys(d).find(k => k !== 'stop')!;
}
