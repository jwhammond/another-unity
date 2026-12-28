// SPDX-License-Identifier: GPL-3.0-or-later
/** A cutscene as the Timeline shows it: a track per actor, then sound, captions, camera and story, each with its cues as keys. */
import { cueKey, cueWho, type CueDo, type CutsceneDef, type CutsceneRecording, type GameContent } from '@another-unity/engine';

export type TrackId = `actor:${string}` | 'sound' | 'caption' | 'camera' | 'story';

/** A cue on its track: its index in the file, its time, how long it runs (0 for an instant one, or before a recording) and what it does. */
export interface Key {
  index: number;
  t: number;
  seconds: number;
  label: string;
}

export interface Track {
  id: TrackId;
  label: string;
  keys: Key[];
}

/** The track a cue goes on: its actor's, or by what it does. */
export function trackOf(d: CueDo): TrackId {
  const who = cueWho(d);
  if (who !== null) return `actor:${who}`;
  if ('play' in d) return 'sound';
  if ('caption' in d || 'card' in d) return 'caption';
  if ('pan' in d || 'fade' in d) return 'camera';
  return 'story';
}

/** The tracks that are always there, after the actors', with their labels. */
const FIXED: [TrackId, string][] = [['sound', 'Sound'], ['caption', 'Captions'], ['camera', 'Camera'], ['story', 'Story']];

/**
 * The cutscene's tracks: the actors' (the away team's members with cues first, in team order; then the others by their first
 * cue; then any of `actors` without a track, empty), then sound, captions, camera and story. The away team is `team`, the one
 * the Timeline's picker has (the start's without one). Each key's length comes from the recording, if it is this cutscene's.
 */
export function tracksOf(def: CutsceneDef, c: GameContent, rec: CutsceneRecording | null, actors: string[] = [], team: string[] = c.start.awayTeam): Track[] {
  const seconds = new Map(rec?.id === def.id ? rec.cues.map(q => [q.index, q.seconds]) : []);
  const keys = new Map<TrackId, Key[]>();
  const first = new Map<string, number>();
  def.cues.forEach((cue, index) => {
    const id = trackOf(cue.do);
    keys.set(id, [...(keys.get(id) ?? []), { index, t: cue.t, seconds: seconds.get(index) ?? 0, label: keyLabel(cue.do, c) }]);
    const who = cueWho(cue.do);
    const was = who === null ? undefined : first.get(who);
    if (who !== null && (was === undefined || cue.t < was)) first.set(who, cue.t);
  });
  const members = team.filter(who => first.has(who));
  // (a stable sort: a tie keeps the file's order)
  const others = [...first.keys()].filter(who => !members.includes(who)).sort((a, b) => first.get(a)! - first.get(b)!);
  const empty = actors.filter(who => !first.has(who));
  const track = (id: TrackId, label: string): Track => ({
    id, label, keys: (keys.get(id) ?? []).sort((a, b) => a.t - b.t || a.index - b.index),
  });
  return [
    ...[...new Set([...members, ...others, ...empty])].map(who => track(`actor:${who}`, c.objects[who]?.name ?? who)),
    ...FIXED.map(([id, label]) => track(id, label)),
  ];
}

/** What a cue does, in a few words for its key: `walk → panel`, `"Stardate"`, `pan → 200`, `set met`. */
export function keyLabel(d: CueDo, c: GameContent): string {
  const name = (id: string) => c.objects[id]?.name ?? id;
  if ('walk' in d) return `walk → ${typeof d.walk.to === 'string' ? d.walk.to : `${d.walk.to.x}, ${d.walk.to.y}`}`;
  if ('anim' in d) return `anim ${d.anim.play}`;
  if ('fire' in d) return `fire → ${name(d.fire.at)}`;
  if ('beam' in d && 'who' in d.beam) return d.beam.in ? `beam in${d.beam.at ? ` → ${d.beam.at}` : ''}` : 'beam out';
  if ('say' in d) return `"${d.say.text}"`;
  if ('caption' in d) return `"${d.caption.text}"`;
  if ('card' in d) return `"${d.card.lines.join(' / ')}"`;
  if ('pan' in d) return `pan → ${d.pan.x}`;
  if ('fade' in d) return `fade → ${d.fade.to}`;
  if ('play' in d && d.play.sound !== undefined) return `sound ${d.play.sound}`;
  if ('screen' in d) return `screen → ${d.screen.to}`;
  if ('flag' in d) {
    const f = d.flag;
    if ('set' in f) return `set ${f.set}`;
    if ('clear' in f) return `clear ${f.clear}`;
    return `add ${f.add.by} to ${f.add.flag}`;
  }
  return cueKey(d);
}

/** A time on the ruler, to the nearest tenth of a second, within the cutscene. */
export function snapTime(t: number, length: number): number {
  return Math.min(length, Math.max(0, Math.round(t * 10) / 10));
}
