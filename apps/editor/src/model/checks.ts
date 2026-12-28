// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What is wrong with a game that the engine's own parse lets through (spec §6.7). Errors are things that will not work
 * as drawn; warnings are unfinished or unused content.
 */
import { parseConversationString, type GameContent } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import { masksOf } from '../scene/mask';
import { flagsIndex } from './flagsIndex';
import { sceneGraph, type SceneEdge } from './graph';
import { itemRefs, items, itemState } from './items';
import { ruleGroups, ruleSources } from './rules';
import { onPolygon, readScene, type Px } from './scene';
import { responseVoices, voiceNames } from './voices';

export interface Problem {
  severity: 'error' | 'warning';
  message: string;
  screen?: string;
  object?: string;
  conversation?: string;
}

const PICTURE = /^art\/.*\.(webp|png|jpg)$/;

/**
 * `media` is the files under art/ (and audio/voice/); `rooms` are the room files by screen id (without one, a screen's
 * geometry is not checked); `presentation` is presentation.yaml as parsed, whose `art` names the pictures; `paths` is
 * object id → file path (objectPaths), which says what is an item by its folder.
 */
export function checkGame(
  c: GameContent, media: string[], rooms: Record<string, RoomFile> = {}, presentation: unknown = {}, paths: Record<string, string> = {},
): Problem[] {
  const { edges } = sceneGraph(c);
  return [
    ...checkReachable(c, edges),
    ...checkExits(c, edges),
    ...checkFlags(c),
    ...checkDialogue(c),
    ...checkPictures(c, new Set(media), presentation),
    ...checkVoices(c, media),
    ...checkGeometry(c, rooms),
    ...checkStations(c),
    ...itemChecks(c, media, presentation, paths),
  ];
}

function checkReachable(c: GameContent, edges: SceneEdge[]): Problem[] {
  const reached = new Set([c.start.screen]);
  // (a Set's iterator also visits what is added during the walk)
  for (const id of reached) for (const e of edges) if (e.from === id) reached.add(e.to);
  return Object.keys(c.screens).filter(id => !reached.has(id))
    .map(screen => ({ severity: 'warning', screen, message: 'no way from the start reaches this scene' }));
}

function checkExits(c: GameContent, edges: SceneEdge[]): Problem[] {
  return edges.flatMap((e): Problem[] => {
    const to = c.screens[e.to];
    if (to?.markers[e.entry]) return [];
    const why = to ? `it has no entry "${e.entry}"` : 'there is no such scene';
    return [{ severity: 'error', screen: e.from, object: e.via, message: `${e.kind} to ${e.to}: ${why}` }];
  });
}

function checkFlags(c: GameContent): Problem[] {
  return Object.values(flagsIndex(c)).flatMap(({ def, setBy, usedBy }): Problem[] => {
    if (setBy.length > 0 && usedBy.length === 0) return [{ severity: 'warning', message: `flag "${def.id}" is set but never used` }];
    if (usedBy.length === 0 || setBy.length > 0) return [];
    // (one that starts set may be meant as a constant)
    return [{ severity: def.start ? 'warning' : 'error', message: `flag "${def.id}" is used but never set` }];
  });
}

/** Choices that start off and stay off, and menus nothing opens. */
function checkDialogue(c: GameContent): Problem[] {
  const turnedOn = new Set<string>();
  /** By conversation: the menus something outside it opens; 'all' for those the engine picks by number. */
  const opened = new Map<string, Set<number> | 'all'>();
  const open = (conversation: string, situation: number) => {
    const menus = opened.get(conversation) ?? new Set<number>();
    if (menus !== 'all') opened.set(conversation, menus.add(situation));
  };
  const talk = (s: string | undefined) => {
    const ref = s === undefined ? null : parseConversationString(s.startsWith('1') ? s.slice(1) : s);
    if (!ref) return;
    // ("?n" is a random menu from 0 to n)
    if (!ref.situation.startsWith('?')) open(ref.conversation, Number(ref.situation));
    else for (let i = 0; i <= Number(ref.situation.slice(1)); i++) open(ref.conversation, i);
  };
  const change = (conversation: string, situation: number, key: number, to: string) => {
    if (to === 'enabled' || to === 'set') turnedOn.add(JSON.stringify([conversation, situation, key]));
  };

  for (const o of Object.values(c.objects)) talk(o.talk);
  for (const a of Object.values(c.advice)) for (const text of [...Object.values(a.easy ?? {}), ...Object.values(a.hard ?? {})]) talk(text);
  const { medical, ...lines } = c.rules.lines;
  for (const line of Object.values(lines)) if (line) open(line.conversation, line.situation);
  if (medical) opened.set(medical.conversation, 'all');

  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const fx of group.do) {
        if ('converse' in fx) change(fx.converse.conversation, fx.converse.situation, fx.converse.key, fx.converse.to);
        else if ('alter' in fx) {
          talk(fx.alter.talk);
          talk(fx.alter.converseNow);
        } else if ('communicate' in fx) {
          const { conversation, situation } = fx.communicate;
          if (conversation !== undefined && situation !== undefined) open(conversation, situation);
        }
      }
    }
  }

  const out: Problem[] = [];
  for (const conv of Object.values(c.conversations)) {
    for (const r of conv.responses) for (const ch of r.changes ?? []) change(conv.id, ch.situation, ch.key, ch.to);
  }
  for (const conv of Object.values(c.conversations)) {
    for (const r of conv.responses) {
      if (r.state === 'disabled' && !turnedOn.has(JSON.stringify([conv.id, r.situation, r.key]))) {
        out.push({ severity: 'warning', conversation: conv.id, message: `menu ${r.situation}, choice ${r.key} starts off and nothing turns it on` });
      }
    }
    const roots = opened.get(conv.id) ?? new Set<number>();
    if (roots === 'all') continue;
    const reached = new Set(roots);
    for (const menu of reached) {
      for (const r of conv.responses) if (r.situation === menu && r.next !== undefined) reached.add(r.next);
    }
    for (const menu of new Set(conv.responses.map(r => r.situation))) {
      if (!reached.has(menu)) out.push({ severity: 'warning', conversation: conv.id, message: `nothing leads to menu ${menu}` });
    }
  }
  return out;
}

/** Every picture path under presentation.art, with the screen it belongs to where art.rooms says. */
function checkPictures(c: GameContent, media: Set<string>, presentation: unknown): Problem[] {
  const named = new Map<string, string | undefined>();
  const walk = (value: unknown, path: string[]) => {
    if (typeof value === 'string') {
      const screen = path[0] === 'rooms' && c.screens[path[1]] ? path[1] : undefined;
      if (PICTURE.test(value)) named.set(value, screen);
    } else if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
    }
  };
  walk((presentation as { art?: unknown } | null)?.art, []);
  return [...named].filter(([path]) => !media.has(path))
    .map(([path, screen]) => ({ severity: 'error', ...(screen ? { screen } : {}), message: `missing picture ${path}` }));
}

function checkGeometry(c: GameContent, rooms: Record<string, RoomFile>): Problem[] {
  const out: Problem[] = [];
  for (const screen of Object.values(c.screens)) {
    const room = rooms[screen.id];
    if (!room) continue;
    const draft = readScene(screen, room);
    if (draft.kind === 'click') continue;
    const report = (severity: Problem['severity'], message: string, object?: string) =>
      out.push({ severity, screen: screen.id, ...(object ? { object } : {}), message });

    if (room.projection.capped) report('warning', 'the floor was too steep for the scale figures: the horizon was moved up');
    // (only figures someone drew: without the editor's notes they are read off the floor, which may well be flat)
    const figures = room.editor?.scale;
    if (figures && figures.far.scale >= figures.near.scale) report('error', 'the far scale figure must be smaller than the near one');
    if (figures && draft.floor.length === 0) {
      report('error', 'scale figures but no floor polygon: the scene plays flat');
      continue;
    }
    // (a line too shallow, or sloping the wrong way, is fitted as flat: fitProjection's MIN_SLOPE)
    if (figures && figures.far.scale < figures.near.scale && room.projection.kind === 'flat') {
      report('error', 'the scale figures give no perspective, so the scene plays flat: put the far one higher up and clearly smaller');
    }

    const open = draft.floor.filter(f => f.open).map(f => f.points);
    const topY = screen.pixelMetric?.topY ?? room.projection.topY;
    const check = (p: Px, what: string, object?: string) => {
      if (open.some(points => onPolygon(p, points))) return;
      const where = draft.floor.length > 0 && p.y < topY ? "above the floor's back edge: it is moved down onto it" : 'off the floor';
      report('error', `${what} is ${where}`, object);
    };
    for (const [name, p] of Object.entries(draft.entries)) check(p, `entry "${name}"`);
    for (const h of draft.hotspots) if (h.walkTo) check(h.walkTo, 'the walk-to point', h.object);
  }
  return out;
}

/** Each voice id the content names with no file under audio/voice/ (the choice panel's rule): the game shows the text alone. */
function checkVoices(c: GameContent, media: string[]): Problem[] {
  const have = voiceNames(media);
  const out: Problem[] = [];
  const seen = new Set<string>();
  const report = (voice: string, where: Pick<Problem, 'object' | 'conversation'>) => {
    const key = JSON.stringify([where, voice]);
    if (have.has(voice) || seen.has(key)) return;
    seen.add(key);
    out.push({ severity: 'warning', ...where, message: `voice "${voice}" has no file under audio/voice/: the game shows the text alone` });
  };
  for (const conv of Object.values(c.conversations)) for (const r of conv.responses) for (const v of responseVoices(r)) report(v, { conversation: conv.id });
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const fx of group.do) {
        if ('say' in fx && fx.say.voice) report(fx.say.voice, source.kind === 'object' ? { object: source.id } : { conversation: source.id });
      }
    }
  }
  return out;
}

/** The ship stations the engine has no screens for yet: a `station.*` hook holds each one's place. */
function checkStations(c: GameContent): Problem[] {
  const out: Problem[] = [];
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const fx of group.do) {
        if (!('call' in fx) || !fx.call.hook.startsWith('station.')) continue;
        const screen = source.kind === 'object' ? c.objects[source.id].screen : null;
        out.push({
          severity: 'warning',
          ...(screen ? { screen } : {}),
          ...(source.kind === 'object' ? { object: source.id } : { conversation: source.id }),
          message: `station placeholder "${fx.call.hook}"`,
        });
      }
    }
  }
  return out;
}

/**
 * Items with no icon, never to be had, invisible or not drawn where they lie, or given out of the scene they lie in. (What
 * is drawn is the layer's image, whichever picture it was placed with: nothing here reads editor.yaml.)
 */
export function itemChecks(c: GameContent, media: string[], presentation: unknown, paths: Record<string, string>): Problem[] {
  const have = new Set(media);
  const art = (presentation as { art?: { icons?: Record<string, unknown>; rooms?: Record<string, { plate?: unknown; gltf?: unknown }> } } | null)?.art;
  const icons = art?.icons ?? {};
  const rooms = art?.rooms;
  const inGame = (path: unknown) => typeof path === 'string' && have.has(path);
  // (an item's own rules don't count: once it lies nowhere, its pick-up rules can't run)
  const given = new Set<string>();
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const fx of group.do) {
        if ('alter' in fx && fx.alter.get && !(source.kind === 'object' && source.id === fx.alter.object)) given.add(fx.alter.object);
      }
    }
  }

  return items(c, paths).flatMap(id => {
    const def = c.objects[id];
    const state = itemState(def);
    const refs = itemRefs(c, id);
    const out: Problem[] = [];
    const report = (severity: Problem['severity'], message: string) =>
      out.push({ severity, ...(def.screen !== null ? { screen: def.screen } : {}), object: id, message });

    // (an icon naming a file the game hasn't is checkPictures's "missing picture")
    if (typeof icons[id] !== 'string') report('warning', `${def.name} has no icon`);
    if (state === 'none' && !given.has(id) && refs.length > 0) {
      report('warning', `${def.name} is used but the team can never get it: not carried at the start, lying nowhere, given by nothing`);
    }
    if (state !== 'placed') return out;
    // (the engine draws a room's picture layers only over a plate or an art model it could load: stage.ts artState().on)
    const room = rooms?.[def.screen!];
    if (!inGame(room?.plate) && !inGame(room?.gltf)) {
      report('warning', `${def.name} lies in ${def.screen}, which has no background picture yet: the game won't draw it until it has one`);
    }
    if (!inGame(masksOf(presentation, def.screen!).find(m => m.object === id)?.image)) {
      report('error', `${def.name} lies in ${def.screen} with no picture: it would be invisible`);
    }
    for (const ref of refs.filter(r => r.kind === 'give')) {
      report('warning', `${ref.label} gives ${def.name}, which lies in ${def.screen}: giving it takes it out of the scene`);
    }
    return out;
  });
}
