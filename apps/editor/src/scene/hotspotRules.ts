// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A hotspot's rules as the hotspot panel shows them (spec §6.2): its look text, the line each item used on it gets, where
 * it leads and the line while it's locked, who it talks as, and a ship station's placeholder; read from and written to
 * its object.
 */
import { NONE, type Condition, type Effect, type FlagTest, type Line, type ObjectDef, type RuleGroup, type TransitionKind } from '@another-unity/engine';
import { carryCheck, checkCarry, effectFx, fxEffect, type CarryTest, type EditorFx } from '../model/items';
import { diffInto, type YamlEdit } from '../model/yamlEdit';

/** A use with no item named: whatever is used on it (or nothing). */
export const ANYTHING = '$anything';

export const STATIONS = ['tactical', 'engineering', 'astrogation', 'transporter', 'computer'] as const;
export type Station = (typeof STATIONS)[number];

export interface HotspotUse { item: string | typeof ANYTHING; speaker: string; line: Line; effects: EditorFx[] }

export interface HotspotExit {
  to: string;
  entry: string;
  beam: boolean;
  onlyIf: FlagTest[];
  carrying: CarryTest[];
  /** The door's mask object, whose opening (its animation 1) plays to its end before the team goes. */
  door: string | null;
  locked: { speaker: string; line: Line } | null;
  /** How the view changes screen as the team goes (absent: a cut). A beam has its own effect, so never on a beam. */
  transition?: TransitionKind;
}

export interface HotspotRules {
  name: string;
  look: Line | null;
  uses: HotspotUse[];
  exit: HotspotExit | null;
  talk: { conversation: string; situation: number } | null;
  /** A placeholder until the ship's stations are built (project 2). */
  station: Station | null;
}

/** '@<conversation>,<situation>' (talkString.ts) with a fixed situation: the talk strings the panel writes. */
const TALK = /^@([^,]+),(\d+)$/;

/** An effect's own keys, `stop` aside. */
const keys = (fx: object): string[] => Object.keys(fx).filter(k => k !== 'stop');
const only = (o: object | undefined, allowed: string[]): boolean => o === undefined || keys(o).every(k => allowed.includes(k));

const sayOf = (fx: Effect | undefined): { speaker: string; line: Line } | null => {
  if (!fx || !('say' in fx) || !only(fx, ['say'])) return null;
  const { who, text, voice } = fx.say;
  return { speaker: who, line: { text, ...(voice !== undefined ? { voice } : {}) } };
};

/** A use with no item ('$none'): what walking through, a station or a locked line answer to (the map's exits have no `other`). */
const plain = (when: Condition | undefined, allowed: string[] = []): boolean =>
  only(when, ['other', ...allowed]) && (when?.other === undefined || when.other === NONE);

/** The effect that opens a door before the team goes through it: its mask object plays animation 1 to its end. */
const openDoor = (door: string): Effect => ({ alter: { object: door, anim: { play: 1, wait: true } } });

/** The door `fx` opens, if it is exactly openDoor's effect (with no `stop`, which would end the rule before the team goes). */
function doorOf(fx: Effect): string | null {
  if (!('alter' in fx) || Object.keys(fx).length !== 1 || !only(fx.alter, ['object', 'anim'])) return null;
  const anim = fx.alter.anim;
  return anim && 'play' in anim && only(anim, ['play', 'wait']) && anim.play === 1 && anim.wait === true ? fx.alter.object : null;
}

/**
 * `{ when: { other: $none, flags, checks }, do: [openDoor?, screen | react beamTo] }`: where the exit goes, through
 * which door, or null.
 */
function exitOf(g: RuleGroup): Omit<HotspotExit, 'locked'> | null {
  if (!plain(g.when, ['flags', 'checks']) || g.do.length < 1 || g.do.length > 2) return null;
  const door = g.do.length === 2 ? doorOf(g.do[0]) : null;
  if (g.do.length === 2 && door === null) return null;
  const fx = g.do[g.do.length - 1];
  const onlyIf = g.when?.flags ?? [];
  const carrying: CarryTest[] = [];
  for (const check of g.when?.checks ?? []) {
    const test = checkCarry(check);
    if (!test) return null;
    carrying.push(test);
  }
  if ('screen' in fx && only(fx, ['screen']) && only(fx.screen, ['to', 'entrance', 'transition']) && fx.screen.entrance !== undefined) {
    const { transition } = fx.screen;
    return { to: fx.screen.to, entry: fx.screen.entrance, beam: false, onlyIf, carrying, door, ...(transition !== undefined && transition !== 'cut' ? { transition } : {}) };
  }
  if ('react' in fx && only(fx, ['react']) && only(fx.react, ['who', 'do']) && fx.react.who === 'team'
    && typeof fx.react.do === 'object' && 'beamTo' in fx.react.do && fx.react.do.beamTo.screen !== undefined) {
    return { to: fx.react.do.beamTo.screen, entry: fx.react.do.beamTo.entrance, beam: true, onlyIf, carrying, door };
  }
  return null;
}

/**
 * `{ when: { other: $none }, do: [say] }`: the line while the exit is locked. (Only with `$none`: a say-only use with
 * no `when` after an exit is read as a use for anything.)
 */
const lockedOf = (g: RuleGroup): { speaker: string; line: Line } | null =>
  (g.when?.other !== NONE || !only(g.when, ['other']) || g.do.length !== 1 ? null : sayOf(g.do[0]));

/** `{ when: { other: $none }, do: [{ call: { hook: 'station.<name>' } }] }`. */
function stationOf(g: RuleGroup): Station | null {
  const fx = g.do[0];
  if (!plain(g.when) || g.do.length !== 1 || !('call' in fx) || !only(fx, ['call']) || fx.call.args !== undefined) return null;
  const name = fx.call.hook.startsWith('station.') ? fx.call.hook.slice('station.'.length) : '';
  return (STATIONS as readonly string[]).includes(name) ? (name as Station) : null;
}

/** `{ when: { other: item }, do: [say, ...flag, give and take effects] }`, or with no `when` for anything. */
function useOf(g: RuleGroup): HotspotUse | null {
  if (!only(g.when, ['other']) || (g.when?.other !== undefined && g.when.other.startsWith('$'))) return null;
  const said = sayOf(g.do[0]);
  if (!said) return null;
  const effects: EditorFx[] = [];
  for (const fx of g.do.slice(1)) {
    const read = effectFx(fx);
    if (!read) return null;
    effects.push(read);
  }
  return { item: g.when?.other ?? ANYTHING, ...said, effects };
}

/** The `use` rules the panel shows, and those it has no place for (kept as they are). */
function classify(groups: RuleGroup[]): Pick<HotspotRules, 'uses' | 'exit' | 'station'> & { kept: RuleGroup[] } {
  const out: ReturnType<typeof classify> = { uses: [], exit: null, station: null, kept: [] };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const exit = out.exit ? null : exitOf(g);
    if (exit) {
      // (the line said while it's locked follows the exit)
      const locked = i + 1 < groups.length ? lockedOf(groups[i + 1]) : null;
      if (locked) i++;
      out.exit = { ...exit, locked };
      continue;
    }
    const station = out.station ? null : stationOf(g);
    if (station) {
      out.station = station;
      continue;
    }
    const use = useOf(g);
    if (use) out.uses.push(use);
    else out.kept.push(g);
  }
  return out;
}

export function readHotspot(def: ObjectDef): HotspotRules {
  const { uses, exit, station } = classify(def.on?.use ?? []);
  const talk = def.talk !== undefined ? TALK.exec(def.talk) : null;
  return {
    name: def.name,
    look: def.description ?? null,
    uses,
    exit,
    talk: talk ? { conversation: talk[1], situation: Number(talk[2]) } : null,
    station,
  };
}

const say = (speaker: string, line: Line): Effect => ({ say: { who: speaker, text: line.text, ...(line.voice !== undefined ? { voice: line.voice } : {}) } });

/** The group with its last effect ending the list: the first of the hotspot's rules to run is the only one. */
const ending = (g: RuleGroup): RuleGroup => ({ ...g, do: g.do.map((fx, i) => (i === g.do.length - 1 ? { ...fx, stop: true } : fx)) });

const useGroup = (u: HotspotUse): RuleGroup => ending({
  ...(u.item !== ANYTHING ? { when: { other: u.item } } : {}),
  do: [say(u.speaker, u.line), ...u.effects.map(fxEffect)],
});

function exitGroups(e: HotspotExit): RuleGroup[] {
  const go: Effect = e.beam
    ? { react: { who: 'team', do: { beamTo: { screen: e.to, entrance: e.entry } } } }
    : { screen: { to: e.to, entrance: e.entry, ...(e.transition !== undefined && e.transition !== 'cut' ? { transition: e.transition } : {}) } };
  const when = {
    other: NONE,
    ...(e.onlyIf.length > 0 ? { flags: e.onlyIf } : {}),
    ...(e.carrying.length > 0 ? { checks: e.carrying.map(carryCheck) } : {}),
  };
  return [
    ending({ when, do: [...(e.door !== null ? [openDoor(e.door)] : []), go] }),
    ...(e.locked ? [ending({ when: { other: NONE }, do: [say(e.locked.speaker, e.locked.line)] })] : []),
  ];
}

/**
 * The object with the rules: its name, description, talk and `use` rules. What the rules can't hold stays as it was:
 * its other verbs, `use` rules of other shapes (first, before the panel's), and a talk string other than
 * '@<conversation>,<number>'. The `use` rules go items first, then the exit and its locked line, the station, and
 * anything else last; each ends the list, so only the first that runs does anything. The exit, its locked line and the
 * station answer only a use with no item (`other: $none`), so an item used on a door doesn't walk through it.
 */
export function writeHotspot(def: ObjectDef, rules: HotspotRules): ObjectDef {
  const { kept } = classify(def.on?.use ?? []);
  const use = [
    ...kept,
    ...rules.uses.filter(u => u.item !== ANYTHING).map(useGroup),
    ...(rules.exit ? exitGroups(rules.exit) : []),
    ...(rules.station ? [ending({ when: { other: NONE }, do: [{ call: { hook: `station.${rules.station}` } }] })] : []),
    ...rules.uses.filter(u => u.item === ANYTHING).map(useGroup),
  ];
  const { description: _d, talk: _t, on: _o, ...rest } = def;
  const talk = rules.talk ? `@${rules.talk.conversation},${rules.talk.situation}` : def.talk !== undefined && !TALK.test(def.talk) ? def.talk : undefined;
  const { use: _u, ...verbs } = def.on ?? {};
  const on = { ...verbs, ...(use.length > 0 ? { use } : {}) };
  return {
    ...rest,
    name: rules.name,
    ...(rules.look ? { description: rules.look } : {}),
    ...(talk !== undefined ? { talk } : {}),
    ...(Object.keys(on).length > 0 ? { on } : {}),
  };
}

/**
 * The edits that turn the object file's `before` into `after`, leaf by leaf within the keys the panel writes, so the rest
 * of the file, comments and layout inside a hand-written `on` included, stays as written.
 */
export function hotspotEdits(before: ObjectDef, after: ObjectDef): YamlEdit[] {
  const out: YamlEdit[] = [];
  for (const key of ['name', 'description', 'talk', 'on'] as const) diffInto([key], before[key], after[key], out);
  return out;
}
