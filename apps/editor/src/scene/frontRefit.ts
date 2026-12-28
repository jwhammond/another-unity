// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Making a scene's front map again on save (Plan 39) once the floor, scale or camera it was made for has changed: from the depth
 * map's original in the game, by the kind its room's notes say (a rendered map at their `far`), through the scene as it is now.
 * The new front.png is sent at once, as an import's is; the room, with the notes' new fit and basis, is saved with the rest.
 */
import type { GameContent } from '@another-unity/engine';
import { greyFromFront, type FrontMap } from '@another-unity/engine/view/frontRows';
import { decodeGrey16, encodeGrey16, type Grey16 } from '@another-unity/engine/view/grey16';
import type { DepthNotes, RoomFile } from '@another-unity/lift/room';
import { parse } from 'yaml';
import type { GameFile } from '../api';
import { currentFiles } from '../map/gameView';
import { locateScene, roomText, type FileChange } from '../map/mapEdits';
import { readScene } from '../model/scene';
import { editorState, frontMade, textOf, write } from '../store';
import { depthProjection, depthSizeMessage, floorReport, frontBasis, frontIsStale, metricFront, metricGrid, relativeFront, relativeGrid } from './frontMap';
import { readDepthOriginal } from './importDepth';
import { withChanges } from './sceneEdit';

export interface RefitDeps {
  /** The game's files, unsaved changes and all. */
  files: Map<string, GameFile>;
  c: GameContent;
  /** A media file's bytes (it throws if the game hasn't the file). */
  load(path: string): Promise<Uint8Array>;
  /** A picture as the browser decodes it (DepthIO's), for an estimate that isn't a grey PNG. */
  pixels(file: Blob): Promise<Grey16>;
  /** Copies a file into the game's art/. */
  send(path: string, file: Blob): Promise<{ ok: boolean; problems: string[] }>;
}

/** The scene's room file and where it is, if it has one. */
function roomAt(files: Map<string, GameFile>, scene: string): { path: string; room: RoomFile } | undefined {
  try {
    const at = locateScene(files, scene);
    return at.room ? { path: at.roomPath, room: at.room } : undefined;
  } catch {
    return undefined;
  }
}

/** The scenes whose front map is out of date with their floor, scale or camera (frontIsStale), in the content's order. */
export function staleFronts(files: Map<string, GameFile>, c: GameContent): string[] {
  return Object.values(c.screens).filter(screen => {
    const room = roomAt(files, screen.id)?.room;
    return room !== undefined && frontIsStale(screen, room);
  }).map(screen => screen.id);
}

/** An error's message, for a problem. */
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** presentation.yaml's art.rooms.<scene>, as the files have it. */
function artOf(files: Map<string, GameFile>, scene: string): { depth?: unknown; front?: unknown } {
  try {
    const presentation = parse(files.get('presentation.yaml')?.text ?? '') as { art?: { rooms?: Record<string, { depth?: unknown; front?: unknown }> } } | null;
    return presentation?.art?.rooms?.[scene] ?? {};
  } catch {
    return {};
  }
}

/**
 * Makes the scene's front map again from its depth map's original (presentation.yaml's art.rooms.<scene>.depth), sends it as its
 * front map (art.rooms.<scene>.front), and returns its room file with the notes' new size, fit (p90, samples) and basis. Never throws: what goes wrong is a
 * problem, with no changes, so the scene stays stale and the save goes on; a scene with no per-pixel depth gets depthProjection's
 * refusal, and an original the scene can't use at its width (one made before the scene was widened) the checks' size error.
 */
export async function refitFront(scene: string, deps: RefitDeps): Promise<{ changes: FileChange[]; problems: string[] }> {
  const failed = (problems: string[]) => ({ changes: [], problems });
  const cant = (why: string) => failed([`can't refit the front map of ${scene}: ${why}`]);
  const screen = deps.c.screens[scene];
  const at = roomAt(deps.files, scene);
  const notes = at?.room.editor?.depth;
  if (!screen || !at || !notes) return cant('it has no depth map');
  const d = readScene(screen, at.room);
  const fit = depthProjection(d);
  if ('refusal' in fit) return failed([fit.refusal]);
  const art = artOf(deps.files, scene);
  if (typeof art.depth !== 'string') return cant('presentation.yaml names no depth map');
  // (the import names both: a front map sent where nothing names it would never be used)
  if (typeof art.front !== 'string') return cant('presentation.yaml names no front map');
  const path = art.depth;
  const frontPath = art.front;

  let bytes: Uint8Array;
  try {
    bytes = await deps.load(path);
  } catch {
    return cant(`${path} is not there`);
  }
  let made: { front: FrontMap; p90: number; samples: number };
  let png: Blob;
  // (a scene widened since its depth map was made: that map would be stretched across the new width)
  const misfit = (width: number, height: number) => depthSizeMessage(width, height, d.width ?? 640);
  try {
    if (notes.kind === 'metric') {
      if (notes.far === undefined) return cant('its notes have no far distance for the rendered depth');
      // (the import keeps a rendered map as a 16-bit grey PNG)
      const raw = await decodeGrey16(bytes);
      const size = misfit(raw.width, raw.height);
      if (size) return cant(size);
      const front = metricFront(metricGrid(raw.data, raw.width, raw.height, notes.far), notes.far, fit.projection);
      made = { front, ...floorReport(front, d) };
    } else {
      const original = await readDepthOriginal(bytes, path, deps.pixels);
      const size = misfit(original.width, original.height);
      if (size) return cant(size);
      const { map, p90, samples } = relativeFront(relativeGrid(original), d);
      made = { front: map, p90, samples };
    }
    png = new Blob([new Uint8Array(await encodeGrey16(greyFromFront(made.front)))], { type: 'image/png' });
  } catch (e) {
    return cant(`${path}: ${messageOf(e)}`);
  }

  let sent: { ok: boolean; problems: string[] };
  try {
    sent = await deps.send(frontPath, png);
  } catch (e) {
    return cant(messageOf(e));
  }
  if (!sent.ok) return failed(sent.problems.map(p => `can't refit the front map of ${scene}: ${p}`));

  const depth: DepthNotes = {
    ...notes,
    size: [made.front.width, made.front.height],
    p90: made.p90,
    samples: made.samples,
    basis: frontBasis(d),
  };
  return { changes: [{ path: at.path, text: roomText({ ...at.room, editor: { ...at.room.editor!, depth } }) }], problems: [] };
}

/** Refits each of the stale scenes' front maps (staleFronts), one after another: all their changes and all their problems. */
export async function refitStaleFronts(deps: RefitDeps): Promise<{ changes: FileChange[]; problems: string[] }> {
  const changes: FileChange[] = [];
  const problems: string[] = [];
  for (const scene of staleFronts(deps.files, deps.c)) {
    const r = await refitFront(scene, { ...deps, files: withChanges(deps.files, changes) });
    changes.push(...r.changes);
    problems.push(...r.problems);
  }
  return { changes, problems };
}

/** A room file's text parsed, or undefined for none or one that doesn't parse. */
function roomOfText(text: string | undefined): RoomFile | undefined {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as RoomFile;
  } catch {
    return undefined;
  }
}

/**
 * The room's text as it is now with a refit's depth notes put in: the refitted text itself while the room is as the refit read it
 * (`was`), else the room now with only its editor.depth replaced, so an edit made while the refit ran is kept. The notes say what
 * front map was sent (their basis is the scene the refit read): if the edit moved the floor, the scene is stale again and the next
 * save refits it. If the room's own notes changed meanwhile (the depth map was imported again), they are kept, never the refit's,
 * with their basis blanked: the front map the refit sent may have landed after the import's, so the next save makes it again from
 * the original as it is now. Undefined, writing nothing, for a room gone or no longer readable.
 */
export function withRefitNotes(now: string | undefined, was: string | undefined, refitted: string): string | undefined {
  if (now === undefined) return undefined;
  if (now === was) return refitted;
  const room = roomOfText(now);
  const depth = (JSON.parse(refitted) as RoomFile).editor?.depth;
  if (!room?.editor || !depth) return undefined;
  const current = room.editor.depth;
  if (JSON.stringify(current) !== JSON.stringify(roomOfText(was)?.editor?.depth)) {
    return current ? roomText({ ...room, editor: { ...room.editor, depth: { ...current, basis: '' } } }) : undefined;
  }
  return roomText({ ...room, editor: { ...room.editor, depth } });
}

/**
 * The editor's save step (store.addSaveStep): refits the stale front maps of the files as they are when the save starts, then
 * writes each refitted room into the store (withRefitNotes: edits made meanwhile are kept) and notes the front maps made. Nothing
 * while the files don't parse, whose content is from before they broke. Its problems are the refits'.
 */
export function refitSaveStep(io: Pick<RefitDeps, 'load' | 'pixels' | 'send'>): () => Promise<string[]> {
  return async () => {
    const state = editorState();
    if (!state.content || state.problems.length > 0) return [];
    const files = currentFiles(state);
    const { changes, problems } = await refitStaleFronts({ ...io, files, c: state.content });
    for (const change of changes) {
      const text = change.text === null ? undefined : withRefitNotes(textOf(change.path), files.get(change.path)?.text, change.text);
      if (text !== undefined && text !== textOf(change.path)) write(change.path, text);
    }
    if (changes.length > 0) frontMade();
    return problems;
  };
}
