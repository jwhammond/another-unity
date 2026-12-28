// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What is wrong with a game that the engine's own parse lets through (spec §6.7). Errors are things that will not work
 * as drawn; warnings are unfinished or unused content.
 */
import {
  cueOrder, cueWho, MAX_SCALE, nextPoint, parseConversationString, readingTime, waitTicks, type Cue, type ActFx, type CutsceneDef, type Effect, type GameContent,
} from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import { depthProjection, depthSizeMessage, fitWarning, frontIsStale, NO_DEPTH_SCENE } from '../scene/frontMap';
import { masksOf, type MaskStrip } from '../scene/mask';
import { sceneLook } from '../scene/sceneLook';
import { flagsIndex } from './flagsIndex';
import { sceneGraph, type SceneEdge } from './graph';
import { itemRefs, items, itemState } from './items';
import { ruleGroups, ruleSources, type RuleSource } from './rules';
import { figureScaleAt, onPolygon, readScene, type Px } from './scene';
import { responseVoices, voiceNames } from './voices';

export interface Problem {
  severity: 'error' | 'warning';
  message: string;
  screen?: string;
  object?: string;
  conversation?: string;
  cutscene?: string;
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
    ...checkGeometry(c, rooms, presentation),
    ...depthChecks(c, rooms, presentation),
    ...checkRoutes(c, rooms, presentation),
    ...checkStations(c),
    ...itemChecks(c, media, presentation, paths),
    ...cutsceneChecks(c),
    ...lookChecks(c, presentation),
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

/** A thing past a scene's width, which the view never pans to. */
const beyond = (what: string, width: number) => `${what} lies beyond the scene's width (${width})`;

function checkGeometry(c: GameContent, rooms: Record<string, RoomFile>, presentation: unknown): Problem[] {
  const out: Problem[] = [];
  for (const screen of Object.values(c.screens)) {
    const room = rooms[screen.id];
    if (!room) continue;
    const draft = readScene(screen, room);
    if (draft.kind === 'click') continue;
    const report = (severity: Problem['severity'], message: string, object?: string) =>
      out.push({ severity, screen: screen.id, ...(object ? { object } : {}), message });

    // (the engine refuses a wide screen without a floor in perspective; said here too, as the scene's own problem. The room
    // is counted as well as the screen: with the screen refused, the content is from before the floor was taken away, or
    // before a floorless scene was widened, whose room alone is wide)
    const wide = (draft.width ?? 640) > 640 || (room.projection.centerX ?? 320) > 320;
    if (wide && (draft.floor.length === 0 || room.regions.length === 0)) {
      report('error', 'a wide scene needs a floor');
      continue;
    }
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
    const lowest = Math.round(Math.max(...open.flat().map(p => p.y)));
    const needed = open.length > 0 ? Math.round(figureScaleAt(draft, lowest) ?? 0) : 0;
    if (needed > MAX_SCALE) {
      // (rounded up, so a need just over the most never reads as the most itself)
      const percent = (scale: number) => Math.ceil((scale * 100) / 256);
      report('warning', `the floor at row ${lowest} needs figures drawn at ${percent(needed)}% of full size: the engine draws at most ${percent(MAX_SCALE)}%, so they stop growing there`);
    }
    // (the editor keeps what it draws within the width: a file edited by hand, or a mask left out east of a scene since
    // narrowed, can lie past it. A box reaching past the edge can still be clicked where it is in the scene, so only one
    // wholly past it is reported)
    const width = draft.width ?? 640;
    for (const f of draft.floor) if (f.points.some(p => p.x > width)) report('error', beyond(`floor polygon ${f.region}`, width));
    for (const h of draft.hotspots) if (Math.min(h.rect[0], h.rect[2]) > width) report('error', beyond('the hotspot', width), h.object);
    // (a mask's rect, as its strips', is x, y, w, h: one wholly past the width starts past it)
    for (const m of masksOf(presentation, screen.id)) {
      if (m.rect[0] > width) report('error', beyond('the mask', width), m.object);
      for (const [n, strip] of Object.entries(m.strips ?? {})) {
        const x = (strip as Partial<MaskStrip> | null)?.rect?.[0];
        if (typeof x === 'number' && x > width) report('error', beyond(`the mask's strip ${n}`, width), m.object);
      }
    }

    const topY = screen.pixelMetric?.topY ?? room.projection.topY;
    const check = (p: Px, what: string, object?: string) => {
      if (p.x > width) {
        report('error', beyond(what, width), object);
        return;
      }
      if (open.some(points => onPolygon(p, points))) return;
      const where = draft.floor.length > 0 && p.y < topY ? "above the floor's back edge: it is moved down onto it" : 'off the floor';
      report('error', `${what} is ${where}`, object);
    };
    for (const [name, p] of Object.entries(draft.entries)) check(p, `entry "${name}"`);
    for (const h of draft.hotspots) if (h.walkTo) check(h.walkTo, 'the walk-to point', h.object);
  }
  return out;
}

/**
 * What is off about each scene's depth map (Plan 39), by the notes its room keeps of it (editor.depth) and the front map
 * presentation.yaml names: a size the import wouldn't take (only a room edited by hand has one), a poor fit on the floor (fitWarning),
 * a front map made for the floor, scale or camera as they were (frontIsStale: a save makes it again), and a front map on a scene
 * without per-pixel depth, which the engine doesn't use. A scene with neither notes nor a front map has nothing to check.
 */
export function depthChecks(c: GameContent, rooms: Record<string, RoomFile>, presentation: unknown): Problem[] {
  const art = (presentation as { art?: { rooms?: Record<string, { front?: unknown } | undefined> } } | null)?.art?.rooms;
  const out: Problem[] = [];
  for (const screen of Object.values(c.screens)) {
    const room = rooms[screen.id];
    const notes = room?.editor?.depth;
    if (!notes && typeof art?.[screen.id]?.front !== 'string') continue;
    const report = (severity: Problem['severity'], message: string) => out.push({ severity, screen: screen.id, message });

    // (as readScene tells a click scene)
    if (screen.startup?.closeup === true) {
      report('warning', 'a click-only scene has no per-pixel depth: its front map is not used');
      continue;
    }
    if (!room) continue;
    if (notes) {
      const size = depthSizeMessage(notes.size[0], notes.size[1], screen.width ?? 640);
      if (size) report('error', size);
    }
    if ('refusal' in depthProjection(readScene(screen, room))) {
      report('warning', `${NO_DEPTH_SCENE}: its front map is not used`);
      continue;
    }
    if (!notes) continue;
    const fit = fitWarning(notes);
    if (fit) report('warning', fit);
    if (frontIsStale(screen, room)) report('warning', 'the front map is out of date with the floor, scale or camera: saving makes it again');
  }
  return out;
}

/** Routes the game would not run, or not as drawn, and walkers with no card. */
export function checkRoutes(c: GameContent, rooms: Record<string, RoomFile>, presentation: unknown): Problem[] {
  const cards = (presentation as { art?: { cards?: Record<string, unknown> } } | null)?.art?.cards ?? {};
  return Object.values(c.objects).flatMap(({ id, name, screen: on, route }): Problem[] => {
    const screen = on === null ? undefined : c.screens[on];
    if (!route || !screen || !rooms[screen.id]) return [];
    const out: Problem[] = [];
    const report = (message: string) => out.push({ severity: 'warning', screen: screen.id, object: id, message });

    if (screen.startup?.closeup) {
      report(`${name} has a route on a click-only scene: the game ignores it`);
      return out;
    }
    // (the floor the engine starts the route on, walkFloorOf: a region the screen doesn't say is open is closed)
    const open = (screen.pixelMetric?.floor ?? []).filter(f => screen.regions?.[f.region] === true);
    const width = screen.width ?? 640;
    route.points.forEach((p, i) => {
      if (p.x > width) report(beyond(`${name}'s route point ${i + 1}`, width));
      else if (!open.some(f => onPolygon(p, f.points))) report(`${name}'s route point ${i + 1} is off the floor`);
    });
    // (the engine poses a character only at a point it waits at, or at the end of a route that doesn't loop: routeWaitingAt)
    route.points.forEach((p, i) => {
      if (waitTicks(p) > 0 || nextPoint(route, i) === null || (p.anim === undefined && p.face === undefined)) return;
      const both = p.anim !== undefined && p.face !== undefined;
      const what = both ? 'an animation and a facing' : p.anim !== undefined ? 'an animation' : 'a facing';
      report(`${name}'s route point ${i + 1} has ${what} but no wait: the game never shows ${both ? 'them' : 'it'}, as ${name} walks straight on`);
    });
    if (route.points.length === 1) report(`${name}'s route has a single point: it stands there`);
    if (!Object.hasOwn(cards, id)) report(`${name} walks a route but has no card: the game draws it as a capsule`);
    return out;
  });
}

/** Whose rules these are, as a problem says it. */
function sourceOf(c: GameContent, { kind, id }: RuleSource): Pick<Problem, 'screen' | 'object' | 'conversation' | 'cutscene'> {
  if (kind === 'object') return { object: id };
  if (kind === 'conversation') return { conversation: id };
  return { cutscene: id, screen: c.cutscenes![id].screen };
}

/** Each voice id the content names with no file under audio/voice/ (the choice panel's rule): the game shows the text alone. */
function checkVoices(c: GameContent, media: string[]): Problem[] {
  const have = voiceNames(media);
  const out: Problem[] = [];
  const seen = new Set<string>();
  const report = (voice: string, where: ReturnType<typeof sourceOf>) => {
    const key = JSON.stringify([where, voice]);
    if (have.has(voice) || seen.has(key)) return;
    seen.add(key);
    out.push({ severity: 'warning', ...where, message: `voice "${voice}" has no file under audio/voice/: the game shows the text alone` });
  };
  for (const conv of Object.values(c.conversations)) for (const r of conv.responses) for (const v of responseVoices(r)) report(v, { conversation: conv.id });
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      for (const fx of group.do) {
        if ('say' in fx && fx.say.voice) report(fx.say.voice, sourceOf(c, source));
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
          ...sourceOf(c, source),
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

/** Whether these effects take the team to the screen. */
const goesTo = (effects: Effect[], screen: string): boolean => effects.some(fx =>
  ('screen' in fx && fx.screen.to === screen)
  || ('react' in fx && typeof fx.react.do === 'object' && 'beamTo' in fx.react.do && fx.react.do.beamTo.screen === screen));

/** The cue's action, if it performs one the cutscene's end waits for (as the engine's startCue tells them). */
function actionOf({ do: d }: Cue): 'act' | 'react' | 'talkTo' | null {
  if ('act' in d) return 'act';
  if ('react' in d) return 'react';
  return 'alter' in d && d.alter.talkTo === true ? 'talkTo' : null;
}

/** The seconds of slack an act's estimate needs before the end (the walk to its object, say), and a react's action. */
const ACT_SLACK = 2;
const REACT_SECONDS = 3;

/** How long the longest of the object's rules for the act takes, in seconds; Infinity if one waits on the player or a hook. */
function actSeconds(c: GameContent, { verb, object }: ActFx): number {
  // (talking opens a conversation, which waits for the player; a walk has no rules)
  if (verb === 'talk') return Infinity;
  const groups = object === undefined || verb === 'walk' ? [] : c.objects[object]?.on?.[verb] ?? [];
  return Math.max(0, ...groups.map(group => group.do.reduce((seconds, fx) => {
    if ('choose' in fx || 'converse' in fx || 'call' in fx) return Infinity;
    return seconds + ('say' in fx ? readingTime(fx.say.text) : 'wait' in fx ? fx.wait.seconds : 0);
  }, 0)));
}

/** Whether the cue's action may still be going at `length`. */
function mayOutlast(c: GameContent, { t, do: d }: Cue, length: number): boolean {
  if ('act' in d) return t + actSeconds(c, d.act) + ACT_SLACK > length;
  if ('react' in d) return length - t < REACT_SECONDS;
  // (a talkTo: a conversation waits for the player)
  return true;
}

/**
 * Screen changes that close doors over a scene with no door panel: the engine draws plain panels. The doors close over the scene
 * left, before the next one's art is loaded, so only that scene's panel counts: an object's own, or a cutscene's. (A missing
 * panel file is checkPictures'.)
 */
export function lookChecks(c: GameContent, presentation: unknown): Problem[] {
  const out = new Map<string, Problem>();
  for (const source of ruleSources(c)) {
    const from = source.kind === 'object' ? c.objects[source.id]?.screen : source.kind === 'cutscene' ? c.cutscenes?.[source.id]?.screen : null;
    if (!from || sceneLook(presentation, from).doorPanel !== undefined) continue;
    for (const { group } of ruleGroups(source.groups)) {
      if (!group.do.some(fx => 'screen' in fx && fx.screen.transition === 'doors')) continue;
      const [who, named] = source.kind === 'object' ? [c.objects[source.id]!.name, { object: source.id }] : [`cutscene ${source.id}`, { cutscene: source.id }];
      out.set(`${source.kind} ${source.id}`, { severity: 'warning', screen: from, ...named, message: `${who} closes doors, but ${from} has no door panel: plain panels are drawn` });
    }
  }
  return [...out.values()];
}

/** Cutscenes nothing plays, and cues that would not work as drawn on their screen. */
export function cutsceneChecks(c: GameContent): Problem[] {
  /** By cutscene: whether some rule plays it, and whether one does on the way to its screen. */
  const played = new Map<string, { arrival: boolean }>();
  for (const source of ruleSources(c)) {
    for (const { group } of ruleGroups(source.groups)) {
      group.do.forEach((fx, i) => {
        if (!('cutscene' in fx)) return;
        const def = c.cutscenes?.[fx.cutscene];
        // (a screen change before it is pending as it starts: runCutscene keeps it for the arrival)
        const arrival = def !== undefined && goesTo(group.do.slice(0, i), def.screen);
        played.set(fx.cutscene, { arrival: arrival || played.get(fx.cutscene)?.arrival === true });
      });
    }
  }
  return Object.values(c.cutscenes ?? {}).flatMap(def => cueChecks(c, def, played.get(def.id)));
}

function cueChecks(c: GameContent, { id, screen: on, length, cues }: CutsceneDef, played: { arrival: boolean } | undefined): Problem[] {
  const messages = new Set<string>();
  if (!played) messages.add(`cutscene ${id} is never played`);
  const say = (message: string) => messages.add(`cutscene ${id}: ${message}`);
  const screen = c.screens[on];
  // (the floor a walk is planned on, as checkRoutes takes it)
  const open = (screen?.pixelMetric?.floor ?? []).filter(f => screen.regions?.[f.region] === true);
  const brought = new Set<string>();

  for (const i of cueOrder(cues)) {
    const { t, do: d } = cues[i];
    // (an alter changes an object wherever it is: it has no `who` to be seen)
    const who = 'alter' in d ? null : cueWho(d);
    if ('beam' in d && 'who' in d.beam && d.beam.in) brought.add(d.beam.who);
    const at = who === null ? undefined : c.objects[who];
    if (at && at.screen !== on && !c.start.awayTeam.includes(who!) && !brought.has(who!)) {
      say(`${who} isn't in ${on} and isn't on the away team`);
    }
    if ('walk' in d) {
      const { to } = d.walk;
      if (screen?.startup?.closeup === true) say(`the walk at ${t} s is on a click-only scene: there is no floor to walk on`);
      else if (typeof to !== 'string' && !open.some(f => onPolygon(to, f.points))) say(`the walk at ${t} s ends off the floor`);
    }
    const action = actionOf(cues[i]);
    if (action && mayOutlast(c, cues[i], length)) say(`the ${action} at ${t} s may outlast the length: input stays locked until it ends`);
    if (action === 'talkTo' && played?.arrival) say(`the talkTo at ${t} s has no one to talk to when it plays on arrival: it would be silent`);
  }
  return [...messages].map(message => ({ severity: 'warning', screen: on, cutscene: id, message }));
}
