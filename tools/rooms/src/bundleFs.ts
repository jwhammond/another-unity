// SPDX-License-Identifier: GPL-3.0-or-later
/** Bundle folders on disk (Node only): the CLI writes them, and tests read the committed fixture. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLE_FILES } from './bundle';

/**
 * The committed box room bundle, made by `npm run rooms -- fixture`. (Resolved from the module's path, not with `new URL`:
 * a happy-dom test's URL isn't Node's, and fileURLToPath refuses it.)
 */
export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '../testdata/box.room');

/** Files the OS leaves in folders it shows (macOS Finder's, Windows Explorer's): a folder of only these is empty. */
const OS_JUNK = new Set(['.DS_Store', 'Thumbs.db']);

/**
 * Writes the files (paths relative to the bundle, '/'-separated) as the folder `dir`, replacing what was there. The
 * bundle is written beside it first, in `<dir>.part`, and moved into place, so it is never left half written. Refuses
 * to replace a folder that has anything in it but no meta.json, which is something other than a bundle. Hidden files
 * count, but not the OS's .DS_Store and Thumbs.db. Refuses a `<dir>.part` that isn't a folder (a leftover part folder
 * is replaced).
 */
export function writeBundle(dir: string, files: Map<string, Uint8Array>): void {
  checkBundleTarget(dir);
  const part = `${dir}.part`;
  rmSync(part, { recursive: true, force: true });
  for (const [path, bytes] of files) {
    const file = join(part, ...path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(part, dir);
}

/** Throws what writeBundle would refuse `dir` for, so a caller can find out before it does the work of making a bundle. */
export function checkBundleTarget(dir: string): void {
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new Error(`${dir} is a file, not a room bundle: not replacing it`);
    const names = readdirSync(dir).filter(name => !OS_JUNK.has(name));
    if (names.length > 0 && !names.includes(BUNDLE_FILES.meta)) throw new Error(`${dir} is not a room bundle (it has no ${BUNDLE_FILES.meta}): not replacing it`);
  }
  const part = `${dir}.part`;
  if (existsSync(part) && !statSync(part).isDirectory()) throw new Error(`${part} is a file, not a part-written room bundle: not replacing it`);
}

/** Every file in the folder and below it, keyed by its '/'-separated path in it. Hidden files (.DS_Store…) are skipped. */
export function readBundleDir(dir: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const walk = (sub: string) => {
    for (const name of visible(join(dir, sub))) {
      const path = sub ? `${sub}/${name}` : name;
      const full = join(dir, path);
      if (statSync(full).isDirectory()) walk(path);
      else files.set(path, new Uint8Array(readFileSync(full)));
    }
  };
  walk('');
  return files;
}

/** The folder's entries but hidden ones, sorted. */
const visible = (dir: string) => readdirSync(dir).filter(name => !name.startsWith('.')).sort();
