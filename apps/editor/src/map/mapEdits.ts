// SPDX-License-Identifier: GPL-3.0-or-later
/** The map screen's changes to the game: where cards are, new scenes and the ways between them, each as the files it changes. */
import { isMap, parseDocument, stringify } from 'yaml';
import type { FlagDef, GameContent } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { buildScene, onPolygon, readScene, type Px, type SceneDraft } from '../model/scene';
import { editYaml, readYaml, type YamlEdit } from '../model/yamlEdit';
import { writeHotspot } from '../scene/hotspotRules';

export interface FileText {
  path: string;
  text: string;
}

/** A file's new text, or null to delete it. */
export interface FileChange {
  path: string;
  text: string | null;
}

const SCENE_ID = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/;
/** The picture's size, in the engine's pixels (a wide scene's is its draft's width). */
export const WIDTH = 640;
export const HEIGHT = 480;
/** A new exit's box: 40×60 at the picture's centre. */
const EXIT_RECT: [number, number, number, number] = [WIDTH / 2 - 20, HEIGHT / 2 - 30, WIDTH / 2 + 20, HEIGHT / 2 + 30];
/** A new walkable scene's floor and figures, as the new-game skeleton's landing has them. */
export const NEW_FLOOR: Pick<SceneDraft, 'scale' | 'floor'> = {
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
};

const FLAG_ID = /^[a-z][a-z0-9_]*$/;

/**
 * flags.yaml's text (undefined for none) with a new story flag declared, a line to a flag; its start only when it isn't
 * 0. A bool starts at 0 or 1, a counter at any whole number. A new game's empty `{}` becomes a block.
 */
export function addFlag(text: string | undefined, flags: Record<string, FlagDef>, id: string, kind: FlagDef['kind'], start: number): string {
  if (!FLAG_ID.test(id)) throw new Error(`a flag id is a lowercase letter, then lowercase letters, digits and _: "${id}"`);
  if (flags[id]) throw new Error(`there is already a flag ${id}`);
  if (!Number.isInteger(start)) throw new Error(`a flag starts at a whole number: ${start}`);
  if (kind === 'bool' && start !== 0 && start !== 1) throw new Error('a bool flag starts at 0 or 1');
  let doc = readYaml(text ?? '{}\n');
  let flagsMap = doc.contents;
  if (!isMap(flagsMap)) throw new Error('flags.yaml is not a map of flags');
  if (flagsMap.items.length === 0) {
    // (read afresh: the `{}`'s own padding, which readYaml keeps, would go to the flag written into it)
    doc = parseDocument(text ?? '{}\n');
    flagsMap = doc.contents as typeof flagsMap;
    flagsMap.flow = false;
  }
  const def = doc.createNode({ kind, ...(start !== 0 ? { start } : {}) });
  def.flow = true;
  flagsMap.set(id, def);
  return doc.toString({ lineWidth: 0 });
}

/** editor.yaml's text with the scene's card at `at` (layout.positions, a card to a line), in whole pixels. */
export function moveCard(layoutText: string, scene: string, at: { x: number; y: number }): string {
  const doc = parseDocument(layoutText);
  if (doc.errors.length > 0) throw doc.errors[0];
  const position = doc.createNode({ x: Math.round(at.x), y: Math.round(at.y) });
  position.flow = true;
  doc.setIn(['layout', 'positions', scene], position);
  // (the skeleton's `layout: {}` would otherwise keep every card on its one line)
  for (const path of [['layout'], ['layout', 'positions']]) {
    const map = doc.getIn(path, true);
    if (isMap(map)) map.flow = false;
  }
  return doc.toString({ lineWidth: 0 });
}

/**
 * A way from one scene to another: an exit object on `from` (a box at the picture's centre, walked to at its bottom's
 * middle on a walkable scene) whose use takes the team to entry `from_<scene>` on `to`, which is added at `to`'s first
 * floor polygon's centroid (the picture's centre on a click scene) if `to` hasn't one. `files` are the game's files
 * with any unsaved changes.
 */
export function linkScenes(c: GameContent, files: Map<string, GameFile>, from: string, to: string, kind: 'exit' | 'beam'): FileText[] {
  if (from === to) throw new Error(`${from} can't lead to itself`);
  for (const id of [from, to]) if (!c.screens[id]) throw new Error(`there is no scene ${id}`);
  const id = `${from}.to_${to}`;
  if (c.objects[id]) throw new Error(`${from} already has an exit ${id}`);
  const entry = `from_${nameOf(from)}`;

  const source = withRoom(files, from);
  const draft = readScene(c.screens[from], source.room);
  const walkable = draft.kind === 'walkable';
  // (the object stands at the walk-to marker named after it)
  const walkTo = ontoFloor(draft, { x: WIDTH / 2, y: EXIT_RECT[3] });
  draft.hotspots.push({ object: id, kind, rect: [...EXIT_RECT], ...(walkable ? { walkTo } : {}) });
  const out = writeScene(draft, source);

  if (!c.screens[to].markers[entry]) {
    const dest = withRoom(files, to);
    const there = readScene(c.screens[to], dest.room);
    placeEntry(there, entry, arrivalPoint(there));
    out.push(...writeScene(there, dest));
  }

  // (the same rules as the scene screen's hotspot panel writes for an exit)
  const name = `${kind === 'beam' ? 'Beam to' : 'To'} ${nameOf(to)}`;
  const object = writeHotspot(
    { id, name, screen: from, ...(walkable ? { at: id } : {}) },
    { name, look: null, uses: [], exit: { to, entry, beam: kind === 'beam', onlyIf: [], carrying: [], door: null, locked: null }, talk: null, station: null },
  );
  out.push({ path: `objects/${from.replace('.', '/')}/to_${to}.yaml`, text: stringify(object) });
  return out;
}

/** A new scene's screen and room: `id` is `<world>.<name>`; a walkable one starts with a floor across the picture's lower part. */
export function addScene(c: GameContent, id: string, kind: 'walkable' | 'click'): FileText[] {
  if (!SCENE_ID.test(id)) throw new Error(`a scene id is <world>.<name> (each a letter, then a-z, 0-9, '_' and '-'): not ${JSON.stringify(id)}`);
  if (c.screens[id]) throw new Error(`the game already has a scene ${id}`);
  const world = id.slice(0, id.indexOf('.'));
  const draft: SceneDraft = {
    id, world, kind,
    ...(kind === 'walkable' ? NEW_FLOOR : { scale: null, floor: [] }),
    entries: {},
    hotspots: [],
  };
  const { screen, room } = buildScene(draft);
  const path = id.replace('.', '/');
  return [{ path: `screens/${path}.yaml`, text: stringify(screen) }, { path: `rooms/${path}.json`, text: roomText(room) }];
}

/**
 * The game app, in dev mode, starting at a scene's entry; with `team`, that away team (the first leads: playTeam), with
 * `talkTo`, the leader then talks to that object, and with `cutscene`, that cutscene plays there. The game's dev server is at
 * http://localhost:5173 unless VITE_EDITOR_PLAY_URL says otherwise (the editor's e2e runs one elsewhere).
 */
export function playUrl(game: string, screen: string, entry: string, talkTo?: string, team?: string[], cutscene?: string): string {
  const q = (s: string) => encodeURIComponent(s);
  // (import.meta.env is Vite's: a script run by tsx has none)
  const base = (import.meta.env as ImportMetaEnv | undefined)?.VITE_EDITOR_PLAY_URL ?? 'http://localhost:5173';
  return `${base}/?game=${q(game)}&dev&start=${q(screen)}&entrance=${q(entry)}`
    + `${team?.length ? `&team=${team.map(q).join(',')}` : ''}${talkTo === undefined ? '' : `&talkTo=${q(talkTo)}`}`
    + `${cutscene === undefined ? '' : `&cutscene=${q(cutscene)}`}`;
}

/** Where a Play button starts a scene with no entry picked: the start's entrance on the start scene, else the first of its `entries`. */
export function playEntry(c: GameContent, scene: string, entries: string[]): string | undefined {
  return scene === c.start.screen ? c.start.entrance : entries[0];
}

/** The crew, in the order a team is led: the start's leader, the rest of the start team, then the others by id. */
export function crewOrder(c: GameContent): string[] {
  const first = [c.start.leader, ...c.start.awayTeam];
  const rank = (id: string) => (first.includes(id) ? first.indexOf(id) : first.length);
  return Object.values(c.objects).filter(o => o.crew).map(o => o.id).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * The team a Play button gives the game for the crew picked (in crewOrder, so the start's leader leads if picked):
 * undefined for none picked, or the start team itself, which the game starts with anyway, leader and all.
 */
export function playTeam(c: GameContent, picked: string[] | undefined): string[] | undefined {
  if (!picked) return undefined;
  const team = crewOrder(c).filter(id => picked.includes(id));
  const start = new Set(c.start.awayTeam);
  if (team.length === 0 || (team.length === start.size && team.every(id => start.has(id)))) return undefined;
  return team;
}

/** The scene's name within its world: 'landing' for 'away.landing'. */
const nameOf = (scene: string) => scene.slice(scene.indexOf('.') + 1);

/** A room file's text, as the editor writes one. */
export const roomText = (room: RoomFile) => `${JSON.stringify(room, null, 2)}\n`;

export interface SceneFiles {
  screenPath: string;
  screenText: string;
  /** Where the room is, or is to be written. */
  roomPath: string;
  /** Undefined for a scene the editor hasn't drawn yet (or whose room file doesn't parse). */
  room: RoomFile | undefined;
}

/**
 * Where a scene's screen and room are: screens/<world>/<name>.yaml and rooms/<world>/<name>.json, or wherever their ids
 * say. A scene without a room file gets rooms/<world>/<name>.json.
 */
export function locateScene(files: Map<string, GameFile>, scene: string): SceneFiles {
  const path = scene.replace('.', '/');
  const screen = files.get(`screens/${path}.yaml`) ?? [...files.values()].find(f => f.path.startsWith('screens/') && idOf(f.text) === scene);
  const roomFile = files.get(`rooms/${path}.json`) ?? [...files.values()].find(f => f.path.startsWith('rooms/') && f.path.endsWith('.json') && roomOf(f.text)?.screen === scene);
  if (!screen) throw new Error(`no screen file for ${scene}`);
  return { screenPath: screen.path, screenText: screen.text, roomPath: roomFile?.path ?? `rooms/${path}.json`, room: roomFile && roomOf(roomFile.text) };
}

function withRoom(files: Map<string, GameFile>, scene: string): SceneFiles & { room: RoomFile } {
  const at = locateScene(files, scene);
  if (!at.room) throw new Error(`${scene} has no room file (${at.roomPath}): draw it on the Scene screen first`);
  return { ...at, room: at.room };
}

/** A YAML file's top-level id, read without parsing it. */
export function idOf(text: string): string | undefined {
  return /^id:\s*['"]?([^'"\s#]+)/m.exec(text)?.[1];
}

function roomOf(text: string): RoomFile | undefined {
  try {
    return JSON.parse(text) as RoomFile;
  } catch {
    return undefined;
  }
}

/** The scene's screen (only what buildScene decides, keeping the rest of its text) and room, rebuilt from the draft. */
export function writeScene(draft: SceneDraft, at: Omit<SceneFiles, 'room'>): FileText[] {
  const { screen, room } = buildScene(draft);
  const edits: YamlEdit[] = [
    { path: ['markers'], value: screen.markers },
    { path: ['pixelMetric'], value: screen.pixelMetric },
    screen.regions ? { path: ['regions'], value: screen.regions } : { path: ['regions'], delete: true },
    screen.width !== undefined ? { path: ['width'], value: screen.width } : { path: ['width'], delete: true },
  ];
  return [{ path: at.screenPath, text: editYaml(at.screenText, edits) }, { path: at.roomPath, text: roomText(room) }];
}

/** Where a new entry goes: the first open floor polygon's centroid, or the picture's centre without a floor. */
function arrivalPoint(d: SceneDraft): Px {
  const points = (d.floor.find(f => f.open) ?? d.floor[0])?.points;
  if (!points) return { x: WIDTH / 2, y: HEIGHT / 2 };
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const cross = a.x * b.y - b.x * a.y;
    area += cross;
    x += (a.x + b.x) * cross;
    y += (a.y + b.y) * cross;
  }
  // (buildScene refuses a floor polygon without area)
  return { x: Math.round(x / (3 * area)), y: Math.round(y / (3 * area)) };
}

/** Where the rest of the team stands beside an entry (`<entry>.1` to `.3`), across from it in pixels. */
const SLOTS = [40, -40, 80];

/** A whole pixel within the picture, `width` pixels wide. */
export const pixel = (p: Px, width = WIDTH): Px => ({ x: Math.max(0, Math.min(width, Math.round(p.x))), y: Math.max(0, Math.min(HEIGHT, Math.round(p.y))) });

/**
 * Puts entry `name` at `at` in the draft, onto the floor, and on a walkable scene the team's places beside it, `<name>.1` to
 * `.3`: the Entry tool's entries and the map's links' alike.
 */
export function placeEntry(d: SceneDraft, name: string, at: Px): void {
  const width = d.width ?? WIDTH;
  const p = ontoFloor(d, pixel(at, width));
  d.entries[name] = p;
  if (d.kind === 'walkable') SLOTS.forEach((dx, i) => { d.entries[`${name}.${i + 1}`] = ontoFloor(d, pixel({ x: p.x + dx, y: p.y }, width)); });
}

/**
 * The point, if it is on an open floor polygon; otherwise the nearest whole-pixel point on one (the scene's checks
 * would report it off the floor). Unchanged on a scene without an open floor.
 */
export function ontoFloor(d: SceneDraft, p: Px): Px {
  const open = d.floor.filter(f => f.open).map(f => f.points);
  if (open.length === 0 || open.some(points => onPolygon(p, points))) return p;
  let best: Px | undefined;
  let bestDistance = Infinity;
  for (const points of open) {
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const near = { x: Math.round(a.x + t * dx), y: Math.round(a.y + t * dy) };
      // (rounding can step off a slanting edge: the whole pixels round it that are on the polygon)
      for (let ox = -2; ox <= 2; ox++) {
        for (let oy = -2; oy <= 2; oy++) {
          const q = { x: near.x + ox, y: near.y + oy };
          const distance = Math.hypot(q.x - p.x, q.y - p.y);
          if (distance < bestDistance && onPolygon(q, points)) {
            best = q;
            bestDistance = distance;
          }
        }
      }
    }
  }
  return best ?? p;
}
