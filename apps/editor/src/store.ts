// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The open game, the unsaved changes and what is selected: one store for the whole editor, read with useEditor().
 * Changes stay in memory until save() sends them.
 */
import { ContentError, parseGame, type GameContent } from '@another-unity/engine';
import { useLayoutEffect, useState } from 'preact/hooks';
import { loadGame, saveFiles, type GameFile, type SaveResult } from './api';
import { editYaml, type YamlEdit } from './model/yamlEdit';

/** A build that shows the game and changes nothing (VITE_EDITOR_VIEW=1). */
export const VIEW_ONLY: boolean = import.meta.env.VITE_EDITOR_VIEW === '1';

export type Tab = 'map' | 'scene' | 'dialogue' | 'items' | 'stars' | 'hails' | 'battles';

export interface EditorState {
  id: string;
  /** As last loaded or saved. */
  files: Map<string, GameFile>;
  /** The files under art/ and audio/voice/. */
  media: string[];
  /** The files with the pending changes, as last parsed: while they don't parse, the content from before they broke. */
  content: GameContent | null;
  /** Why the files with the pending changes don't parse. */
  problems: string[];
  /** Why the game couldn't be loaded or the last save was refused or failed: kept until a load or save goes through. */
  serverErrors: string[];
  /** Path → new text, unsaved; null for a saved file to delete. */
  pending: Map<string, string | null>;
  /** `team`: the crew the Play buttons start the game with (playTeam); undefined for the start team. */
  selection: { tab: Tab; scene?: string; object?: string; conversation?: string; choice?: string; item?: string; team?: string[] };
}

const empty = (): EditorState => ({ id: '', files: new Map(), media: [], content: null, problems: [], serverErrors: [], pending: new Map(), selection: { tab: 'map' } });

let state = empty();
const listeners = new Set<() => void>();

function set(change: Partial<EditorState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

function parse(files: Map<string, GameFile>, pending: Map<string, string | null>): Pick<EditorState, 'content' | 'problems'> {
  const texts = new Map([...files.values()].map(f => [f.path, f.text]));
  for (const [path, text] of pending) {
    if (text === null) texts.delete(path);
    else texts.set(path, text);
  }
  try {
    const content = parseGame([...texts].filter(([path]) => path.endsWith('.yaml')).map(([path, text]) => ({ path, text })));
    return { content, problems: [] };
  } catch (e) {
    if (!(e instanceof ContentError)) throw e;
    return { content: state.content, problems: e.problems };
  }
}

/** Reads the game from the dev server (in the view build, from the files bundled into it: viewSource.ts), dropping anything unsaved. */
export async function load(): Promise<void> {
  state = empty();
  try {
    const game = await loadGame();
    const files = new Map(game.files.map(f => [f.path, f]));
    set({ id: game.id, files, media: game.media, ...parse(files, state.pending) });
  } catch (e) {
    set({ serverErrors: [(e as Error).message] });
  }
}

/** Replaces a file's text (or adds the file), unsaved. */
function write(path: string, text: string): void {
  const pending = new Map(state.pending).set(path, text);
  set({ pending, ...parse(state.files, pending) });
}

/** Deletes a file, unsaved (a file never saved is just dropped). */
function remove(path: string): void {
  const pending = new Map(state.pending);
  if (state.files.has(path)) pending.set(path, null);
  else pending.delete(path);
  set({ pending, ...parse(state.files, pending) });
}

/** Changes values in a YAML file, keeping the rest of its text. */
function edit(path: string, edits: YamlEdit[]): void {
  const text = state.pending.has(path) ? state.pending.get(path) : state.files.get(path)?.text;
  if (text === undefined || text === null) throw new Error(`no file ${path} in the game`);
  write(path, editYaml(text, edits));
}

/** A save's outcome: the server's answer, or why it never gave one (a network error, a 403 or a 500). */
export type SaveOutcome = SaveResult | { ok: false; status: 'failed'; problems: string[] };

let saving: Promise<SaveOutcome> | null = null;

/**
 * Ends typing in the field that has the focus, and gives the focus back: fields commit their text on change, which leaving
 * them fires and a key press inside them (Cmd+S) doesn't.
 */
function commitTyping(): void {
  if (typeof document === 'undefined') return;
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || field === document.body) return;
  field.blur();
  field.focus();
}

/**
 * Sends the unsaved files, the field being typed in included; a refused or failed save keeps them unsaved and shows why. A
 * save asked for while one is running starts when it ends, with whatever is still unsaved then.
 */
function save(): Promise<SaveOutcome> {
  commitTyping();
  return queueSave();
}

function queueSave(): Promise<SaveOutcome> {
  if (saving) return saving.then(() => queueSave());
  const run: Promise<SaveOutcome> = send().finally(() => {
    if (saving === run) saving = null;
  });
  saving = run;
  return run;
}

async function send(): Promise<SaveOutcome> {
  const changes = [...state.pending].map(([path, text]) => ({ path, text, baseHash: state.files.get(path)?.hash ?? null }));
  if (changes.length === 0) return { ok: true, hashes: {} };
  let result: SaveResult;
  try {
    result = await saveFiles(changes);
  } catch (e) {
    const problems = [(e as Error).message];
    set({ serverErrors: problems });
    return { ok: false, status: 'failed', problems };
  }
  if (!result.ok) {
    set({ serverErrors: result.problems });
    return result;
  }
  const files = new Map(state.files);
  const pending = new Map(state.pending);
  for (const { path, text } of changes) {
    if (text === null) files.delete(path);
    else files.set(path, { path, text, hash: result.hashes[path]! });
    // (changed again since it was sent: still unsaved)
    if (pending.get(path) === text) pending.delete(path);
  }
  set({ files, pending, serverErrors: [], ...parse(files, pending) });
  return result;
}

/**
 * Saves, then opens the game at `url` in a new tab: the game reads the files on disk, so it can play only what is saved. The
 * tab opens at once (a browser lets a click open one, not the end of a save) and closes again if the save doesn't go
 * through, whose problems show as any save's do.
 */
async function play(url: string): Promise<SaveOutcome> {
  const tab = window.open('', '_blank');
  const outcome = await save();
  if (!outcome.ok) tab?.close();
  else if (tab) tab.location.href = url;
  // (the browser blocked the blank tab)
  else window.open(url, '_blank');
  return outcome;
}

/** How many files have unsaved changes, as of now. */
export function unsavedCount(): number {
  return state.pending.size;
}

/** Notes a picture just copied into the game's art/ (it is there already: nothing to save). */
function addMedia(path: string): void {
  if (!state.media.includes(path)) set({ media: [...state.media, path].sort() });
}

/** A file's text as it is now, unsaved changes and all (undefined if the game has no such file): for code that waited, whose render's files may be old. */
function textOf(path: string): string | undefined {
  const text = state.pending.has(path) ? state.pending.get(path) : state.files.get(path)?.text;
  return text ?? undefined;
}

function select(selection: Partial<EditorState['selection']>): void {
  set({ selection: { ...state.selection, ...selection } });
}

export function useEditor(): {
  state: EditorState;
  edit(path: string, edits: YamlEdit[]): void;
  write(path: string, text: string): void;
  remove(path: string): void;
  save(): Promise<SaveOutcome>;
  play(url: string): Promise<SaveOutcome>;
  addMedia(path: string): void;
  textOf(path: string): string | undefined;
  select(s: Partial<EditorState['selection']>): void;
} {
  const [, setSeen] = useState(state);
  useLayoutEffect(() => {
    const listener = () => setSeen(state);
    listeners.add(listener);
    // (it may have changed between the render and now)
    listener();
    return () => { listeners.delete(listener); };
  }, []);
  return { state, edit, write, remove, save, play, addMedia, textOf, select };
}
