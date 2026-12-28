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

export type Tab = 'map' | 'scene' | 'dialogue' | 'items' | 'timeline' | 'stars' | 'hails' | 'battles';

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
  /**
   * Front maps written into the game this session, by a depth import or made again on save: a front map's URL changes with it,
   * so the editor loads the new file and not the one it has (both are at the same path).
   */
  frontsMade: number;
  /** `team`: the crew the Play buttons start the game with (playTeam); undefined for the start team. `cutscene`: the Timeline's. */
  selection: { tab: Tab; scene?: string; object?: string; conversation?: string; choice?: string; item?: string; cutscene?: string; team?: string[] };
}

const empty = (): EditorState => ({ id: '', files: new Map(), media: [], content: null, problems: [], serverErrors: [], pending: new Map(), frontsMade: 0, selection: { tab: 'map' } });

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
  // (the front maps' URLs stay new: the browser may have the files they replaced)
  state = { ...empty(), frontsMade: state.frontsMade };
  try {
    const game = await loadGame();
    const files = new Map(game.files.map(f => [f.path, f]));
    set({ id: game.id, files, media: game.media, ...parse(files, state.pending) });
  } catch (e) {
    set({ serverErrors: [(e as Error).message] });
  }
}

/** The editor's state as it is now: for code outside the screens (a save step), which useEditor's render may not have. */
export function editorState(): EditorState {
  return state;
}

/** Replaces a file's text (or adds the file), unsaved. */
export function write(path: string, text: string): void {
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

/**
 * A save's outcome: the server's answer, or why it never gave one (a network error, a 403 or a 500). The save steps' problems
 * follow the server's, and are a save that went through's `problems`.
 */
export type SaveOutcome = (SaveResult & { problems?: string[] }) | { ok: false; status: 'failed'; problems: string[] };

let saving: Promise<SaveOutcome> | null = null;

/** What runs before each save is sent (addSaveStep), in the order added. */
const saveSteps = new Set<() => Promise<string[]>>();

/**
 * Adds work to do before each save is sent, such as files to write into it: the save sends what is unsaved once every step has
 * run. A step's problems (and a step that throws, its error) are shown with the save's, and never stop it. Returns what takes the
 * step away again.
 */
export function addSaveStep(step: () => Promise<string[]>): () => void {
  // (its own entry: the same step added twice runs twice, and each removal takes away one)
  const entry = () => step();
  saveSteps.add(entry);
  return () => { saveSteps.delete(entry); };
}

/** Runs the save steps one after another: all their problems. */
async function runSaveSteps(): Promise<string[]> {
  const problems: string[] = [];
  for (const step of [...saveSteps]) {
    try {
      problems.push(...(await step()));
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
    }
  }
  return problems;
}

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
 * Runs the save steps (addSaveStep), then sends the unsaved files, the field being typed in included; a refused or failed save
 * keeps them unsaved and shows why. A save asked for while one is running starts when it ends, with whatever is still unsaved
 * then.
 */
function save(): Promise<SaveOutcome> {
  commitTyping();
  return queueSave();
}

function queueSave(): Promise<SaveOutcome> {
  if (saving) return saving.then(() => queueSave());
  // (with no steps the files are sent at once, as they stand when save is called)
  const sent = saveSteps.size === 0 ? send([]) : runSaveSteps().then(send);
  const run: Promise<SaveOutcome> = sent.finally(() => {
    if (saving === run) saving = null;
  });
  saving = run;
  return run;
}

/** Sends the unsaved files, then shows the save steps' problems after the server's (a save that goes through clears the server's). */
async function send(stepProblems: string[]): Promise<SaveOutcome> {
  const outcome = await sendPending();
  if (stepProblems.length === 0) return outcome;
  const problems = [...(outcome.ok ? [] : outcome.problems), ...stepProblems];
  set({ serverErrors: problems });
  return { ...outcome, problems };
}

async function sendPending(): Promise<SaveOutcome> {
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

/** Notes a front map just written into the game (it is there already: nothing to save), so it is loaded afresh. */
export function frontMade(): void {
  set({ frontsMade: state.frontsMade + 1 });
}

/** A file's text as it is now, unsaved changes and all (undefined if the game has no such file): for code that waited, whose render's files may be old. */
export function textOf(path: string): string | undefined {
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
  frontMade(): void;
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
  return { state, edit, write, remove, save, play, addMedia, frontMade, textOf, select };
}
