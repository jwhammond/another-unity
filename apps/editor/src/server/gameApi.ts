// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * One game directory as the editor reads and writes it (spec §5.2): its YAML and room files, saved only after the engine's
 * own parse accepts the whole game, only over the text the editor last read, and atomically (write, then rename). A room
 * file's greybox model is rebuilt with it, so a saved scene plays with no build step.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { ContentError, parseGame } from '@another-unity/engine';
import { parsePresentation } from '@another-unity/engine/view/package';
import { VoiceTable } from '@another-unity/engine/view/voices';
import { buildRoom, writeRoom } from '@another-unity/greybox';
import type { RoomFile } from '@another-unity/lift/room';
import { gameDir } from './gameDir';

export interface GameFile {
  /** Relative to the game directory, with '/' separators. */
  path: string;
  text: string;
  /** sha256 (hex) of the text: a save's base hash. */
  hash: string;
}

export interface SaveChange {
  path: string;
  /** The file's new text, or null to delete the (YAML) file. */
  text: string | null;
  /** The hash of the text the change was made over; null for a file that must not exist yet. */
  baseHash: string | null;
}

export type SaveResult = { ok: true; hashes: Record<string, string> } | { ok: false; status: 400 | 409 | 422; problems: string[] };

export interface GameDir {
  dir: string;
  /** The rooms opening the game rebuilt (their models' paths): those whose model was missing or older than the room. */
  ready: Promise<string[]>;
  /** media: the files under art/ and audio/voice/. */
  load(): { id: string; files: GameFile[]; media: string[] };
  save(changes: SaveChange[]): Promise<SaveResult>;
  importMedia(path: string, bytes: Uint8Array): { ok: true } | { ok: false; problems: string[] };
  /** Builds rooms/<world>/<s>.json into models/rooms/<world>/<s>.glb: the given rooms, or else the stale ones. Returns the models written. */
  buildRooms(paths?: string[]): Promise<string[]>;
}

const PATH = /^[a-z0-9_./-]+$/;
const MEDIA = /\.(webp|png|jpg)$/;
const ROOM = /^rooms\/.+\.json$/;

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Why a relative, '/'-separated path can't be written, or undefined. */
function pathProblem(path: unknown): string | undefined {
  if (typeof path !== 'string' || path === '') return `${JSON.stringify(path)}: not a path`;
  if (!PATH.test(path)) return `${path}: only a-z, 0-9, '_', '.', '-' and '/' may be in a path`;
  if (path.includes('..')) return `${path}: may not contain ".."`;
  if (path.split('/').some(part => part === '' || part === '.')) return `${path}: not a relative path inside the game`;
  return undefined;
}

/** Why a room file's text isn't one greybox can build, naming its path, or undefined. */
export function roomProblem(path: string, text: string): string | undefined {
  try {
    buildRoom(JSON.parse(text) as RoomFile);
    return undefined;
  } catch (e) {
    return `${path}: ${e instanceof SyntaxError ? 'JSON error: ' : 'not a room: '}${(e as Error).message}`;
  }
}

/** The files the game app reads beside the engine's content, each with its own parse: what a save must leave readable. */
const VIEW_FILES: Record<string, (text: string) => unknown> = {
  'presentation.yaml': parsePresentation,
  'voices.yaml': text => VoiceTable.parse(text),
};

/** Why the game app couldn't read the file, if it is one of VIEW_FILES: a problem per line, naming the file. */
export function viewFileProblems(path: string, text: string): string[] {
  if (!Object.hasOwn(VIEW_FILES, path)) return [];
  try {
    VIEW_FILES[path]!(text);
    return [];
  } catch (e) {
    const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues;
    if (issues) return issues.map(i => `${path}: ${i.path.length > 0 ? `${i.path.join('.')}: ` : ''}${i.message}`);
    return [`${path}: YAML error: ${(e as Error).message}`];
  }
}

/** The model the engine reads for a room file: rooms/<world>/<s>.json → models/rooms/<world>/<s>.glb (assets.ts `room()`). */
const modelOf = (room: string): string => `models/${room.replace(/\.json$/, '.glb')}`;

/** Writes a file beside its final path, then renames it over: a reader sees the old file or the new one, never part of one. */
function writeAtomic(file: string, data: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, data);
  renameSync(`${file}.tmp`, file);
}

/** Every file under dir (relative to root, '/'-separated), leaving out hidden ones and half-written `.tmp`s. */
function walk(root: string, dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(root, p, out);
    else if (e.isFile() && !e.name.endsWith('.tmp')) out.push(relative(root, p).split('\\').join('/'));
  }
  return out;
}

/**
 * games/<id> under the repo; throws for games/unity (the lifted game, which the editor never opens) or a missing directory.
 * Opening it builds its stale rooms' models (`ready`), unless `build` is false (editor:check, which only reads).
 */
export function openGame(repo: string, id: string, { build = true }: { build?: boolean } = {}): GameDir {
  const dir = gameDir(repo, id, 'the editor never opens games/unity');

  const at = (path: string) => join(dir, path);
  const textAt = (path: string) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : undefined);
  const gameFiles = () => walk(dir, dir).filter(p => p.endsWith('.yaml') || ROOM.test(p)).sort();

  const buildRooms = async (paths?: string[]): Promise<string[]> => {
    const rooms = paths ?? gameFiles().filter(p => {
      if (!ROOM.test(p)) return false;
      const model = at(modelOf(p));
      return !existsSync(model) || statSync(model).mtimeMs < statSync(at(p)).mtimeMs;
    });
    const written: string[] = [];
    for (const room of rooms) {
      if (!ROOM.test(room) || pathProblem(room)) throw new Error(`${room}: not a room file`);
      const model = modelOf(room);
      writeAtomic(at(model), await writeRoom(JSON.parse(readFileSync(at(room), 'utf8')) as RoomFile));
      written.push(model);
    }
    return written;
  };

  const game: GameDir = {
    dir,
    ready: Promise.resolve([]),

    load() {
      const files = gameFiles().map(path => {
        const text = readFileSync(at(path), 'utf8');
        return { path, text, hash: hashOf(text) };
      });
      // (the pictures, and the voice files the dialogue screen checks voice ids against)
      return { id, files, media: [...walk(dir, at('art')), ...walk(dir, at('audio/voice'))].sort() };
    },

    // (synchronous up to the writes, so two saves can't interleave their checks and writes)
    async save(changes) {
      if (!Array.isArray(changes) || changes.length === 0) return { ok: false, status: 400, problems: ['changes: a list of files to save'] };
      const bad: string[] = [];
      const seen = new Set<string>();
      for (const c of changes as unknown[]) {
        const { path, text, baseHash } = (c ?? {}) as Partial<SaveChange>;
        const problem = pathProblem(path);
        if (problem) bad.push(problem);
        else if (!path!.endsWith('.yaml') && !path!.endsWith('.json')) bad.push(`${path}: only .yaml and .json files are saved`);
        else if (seen.has(path!)) bad.push(`${path}: given twice`);
        else if (typeof text !== 'string' && text !== null) bad.push(`${path}: text is not a string or null`);
        else if (baseHash !== null && typeof baseHash !== 'string') bad.push(`${path}: baseHash is not a string or null`);
        else if (text === null && !path!.endsWith('.yaml')) bad.push(`${path}: only .yaml files are deleted`);
        else if (text === null && baseHash === null) bad.push(`${path}: a deletion needs the hash of the text it deletes`);
        if (typeof path === 'string') seen.add(path);
      }
      if (bad.length > 0) return { ok: false, status: 400, problems: bad };

      // the game as it would be: the engine's parse of its YAML, and the room files greybox would build
      const merged = new Map(gameFiles().filter(p => p.endsWith('.yaml')).map(p => [p, readFileSync(at(p), 'utf8')]));
      const invalid: string[] = [];
      for (const { path, text } of changes) {
        if (text === null) merged.delete(path);
        else if (path.endsWith('.yaml')) merged.set(path, text);
        else {
          const problem = roomProblem(path, text);
          if (problem) invalid.push(problem);
        }
      }
      for (const [path, text] of merged) invalid.push(...viewFileProblems(path, text));
      try {
        parseGame([...merged].map(([path, text]) => ({ path, text })));
      } catch (e) {
        if (!(e instanceof ContentError)) throw e;
        invalid.push(...e.problems);
      }
      if (invalid.length > 0) return { ok: false, status: 422, problems: invalid };

      const stale = changes.flatMap(({ path, baseHash }) => {
        const disk = textAt(path);
        const hash = disk === undefined ? null : hashOf(disk);
        if (hash === baseHash) return [];
        return [hash === null ? `${path}: deleted since it was read` : baseHash === null ? `${path}: already exists` : `${path}: changed since it was read`];
      });
      if (stale.length > 0) return { ok: false, status: 409, problems: stale };

      // (every file written before any is renamed into place, and deletions last)
      const writes = changes.filter((c): c is SaveChange & { text: string } => c.text !== null);
      for (const { path, text } of writes) {
        mkdirSync(dirname(at(path)), { recursive: true });
        writeFileSync(`${at(path)}.tmp`, text);
      }
      for (const { path } of writes) renameSync(`${at(path)}.tmp`, at(path));
      for (const { path, text } of changes) if (text === null) unlinkSync(at(path));
      await buildRooms(writes.map(c => c.path).filter(p => ROOM.test(p)));
      return { ok: true, hashes: Object.fromEntries(writes.map(({ path, text }) => [path, hashOf(text)])) };
    },

    importMedia(path, bytes) {
      const problem = pathProblem(path);
      if (problem) return { ok: false, problems: [problem] };
      if (!path.startsWith('art/') || !MEDIA.test(path)) return { ok: false, problems: [`${path}: pictures go under art/ as .webp, .png or .jpg`] };
      writeAtomic(at(path), bytes);
      return { ok: true };
    },

    buildRooms,
  };
  if (build) {
    game.ready = buildRooms();
    // (whoever awaits ready sees a failure; nobody awaiting it is no crash)
    game.ready.catch(() => {});
  }
  return game;
}
