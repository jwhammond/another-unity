// SPDX-License-Identifier: GPL-3.0-or-later
/** What the map and scene screens show of the game: its files with the unsaved changes, its scenes by place and its problems. */
import { useMemo } from 'preact/hooks';
import { parse } from 'yaml';
import type { RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { checkGame } from '../model/checks';
import { flagsIndex } from '../model/flagsIndex';
import { sceneGraph, type EditorLayout } from '../model/graph';
import { useEditor, type EditorState } from '../store';
import { placesOf } from './MapGraph';

export const LAYOUT = 'editor.yaml';

/** The game's files with the unsaved changes in them. */
function currentFiles(state: EditorState): Map<string, GameFile> {
  const files = new Map(state.files);
  for (const [path, text] of state.pending) {
    if (text === null) files.delete(path);
    else files.set(path, { path, text, hash: state.files.get(path)?.hash ?? '' });
  }
  return files;
}

/** A file's parsed YAML or JSON, or undefined while it doesn't parse. */
function read<T>(text: string | undefined, json = false): T | undefined {
  if (text === undefined) return undefined;
  try {
    return (json ? JSON.parse(text) : parse(text)) as T;
  } catch {
    return undefined;
  }
}

/** 'ready room' for 'ship.ready-room'. */
const sceneName = (id: string) => id.slice(id.indexOf('.') + 1).replace(/[-_]/g, ' ');

/** The editor, the game's current files, and what the screens show of it (null until the game has loaded). */
export function useGameView() {
  const editor = useEditor();
  const { state } = editor;
  const c = state.content;
  const files = useMemo(() => currentFiles(state), [state.files, state.pending]);
  const view = useMemo(() => {
    if (!c) return null;
    const rooms: Record<string, RoomFile> = {};
    for (const f of files.values()) {
      const room = f.path.startsWith('rooms/') && f.path.endsWith('.json') ? read<RoomFile>(f.text, true) : undefined;
      if (room?.screen) rooms[room.screen] = room;
    }
    const presentation = read<unknown>(files.get('presentation.yaml')?.text) ?? {};
    const saved = read<{ layout?: Partial<EditorLayout> }>(files.get(LAYOUT)?.text)?.layout;
    const layout: EditorLayout = { positions: saved?.positions ?? {}, places: saved?.places ?? {} };
    const graph = sceneGraph(c);
    graph.nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const problems = checkGame(c, state.media, rooms, presentation);
    return {
      c,
      presentation,
      layout,
      graph,
      problems,
      places: placesOf(graph.nodes, layout),
      names: Object.fromEntries(graph.nodes.map(n => [n.id, sceneName(n.id)])),
      flags: flagsIndex(c),
      unreachable: new Set(problems.filter(p => p.message === 'no way from the start reaches this scene').map(p => p.screen!)),
      /** The scene's picture under art/, if presentation.yaml names one the game has. */
      plate(scene: string): string | undefined {
        const p = (presentation as { art?: { rooms?: Record<string, { plate?: unknown }> } }).art?.rooms?.[scene]?.plate;
        return typeof p === 'string' && state.media.includes(p) ? p : undefined;
      },
    };
  }, [c, files, state.media]);
  return { ...editor, files, view };
}
