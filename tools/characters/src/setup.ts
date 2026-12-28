// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `npm run characters -- setup`: Blender's MPFB extension and MakeHuman's CC0 system assets, which figure.py builds the crew from.
 * Both are downloaded once into a cache outside the repo, checked against the sha256 pinned here, and installed into Blender.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blenderBin } from './render';
import { loadMotion, type Motion } from './spec';

/** A download pinned by its sha256. */
export interface Pinned { file: string; url: string; sha256: string; licence: string }

export const MPFB: Pinned = {
  file: 'add-on-mpfb-v2.0.18.zip',
  url: 'https://extensions.blender.org/download/sha256:c075b3e9b94b8e5556a5f03f4653602d02ea306de08126e8f55ed6dee28a2dad/add-on-mpfb-v2.0.18.zip',
  sha256: 'c075b3e9b94b8e5556a5f03f4653602d02ea306de08126e8f55ed6dee28a2dad',
  licence: 'GPL-3.0-or-later',
};
export const SYSTEM_ASSETS: Pinned = {
  file: 'makehuman_system_assets_cc0.zip',
  url: 'https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip',
  sha256: 'b542127a8e25547c7c29c19f2d1d2adb9a664c80396ecd694095dbc8028a0107',
  licence: 'CC0-1.0',
};
export const INSTALL_SCRIPT = fileURLToPath(new URL('../../../art/blender/character/install_assets.py', import.meta.url));

/** Where the downloads are kept: `$CHARACTERS_CACHE`, else beside the art cache. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CHARACTERS_CACHE ?? join(homedir(), 'pcode', 'unity-art-cache', 'mpfb');
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The pinned file in the cache, downloaded if it isn't there; throws if its sha256 is not the pinned one. */
export async function fetchPinned(p: Pinned, dir: string, get: (url: string) => Promise<Uint8Array> = download): Promise<string> {
  const path = join(dir, p.file);
  if (!existsSync(path)) {
    await mkdir(dir, { recursive: true });
    await writeFile(path, await get(p.url));
  }
  const got = sha256(await readFile(path));
  if (got !== p.sha256) throw new Error(`${path}: sha256 ${got} is not the pinned ${p.sha256} (delete it to download again)`);
  return path;
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`);
  return new Uint8Array(await res.arrayBuffer());
}

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', d => (log += d));
    child.stderr.on('data', d => (log += d));
    child.on('error', e => reject(new Error(`${bin}: ${e.message}`)));
    child.on('close', code => (code === 0 ? resolve(log) : reject(new Error(`${bin} exited ${code}: ${log.trim().split('\n').slice(-4).join(' | ')}`))));
  });
}

/** Downloads (once), checks and installs MPFB and the system assets into Blender. */
/** The motion-capture clips motion.yaml names, pinned by its sha256s. */
export function mocapPins(m: Motion = loadMotion()): Pinned[] {
  const seen = new Set<string>();
  return Object.values(m.clips).filter(c => !seen.has(c.clip) && seen.add(c.clip)).map(c => ({
    file: `${c.clip}.bvh`, url: `${m.source}/${c.clip.split('_')[0]!.padStart(3, '0')}/${c.clip}.bvh`, sha256: c.sha256, licence: 'CMU Graphics Lab Motion Capture Database: free for all uses',
  }));
}

/** Where the clips are kept: beside MPFB's downloads. */
export function mocapDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(cacheDir(env), 'mocap');
}

export async function setup(log: (line: string) => void = console.log): Promise<void> {
  const dir = cacheDir();
  for (const p of mocapPins()) await fetchPinned(p, mocapDir());
  log(`motion capture: ${mocapPins().map(p => p.file).join(', ')} in ${mocapDir()}`);
  const mpfb = await fetchPinned(MPFB, dir);
  const assets = await fetchPinned(SYSTEM_ASSETS, dir);
  const bin = blenderBin();
  await run(bin, ['--command', 'extension', 'install-file', '-r', 'user_default', '--enable', mpfb]);
  log(`MPFB ${MPFB.file} installed (${MPFB.licence})`);
  const out = await run(bin, ['-b', '-noaudio', '--python-exit-code', '1', '-P', INSTALL_SCRIPT, '--', assets]);
  log(out.split('\n').find(l => l.startsWith('install_assets:')) ?? 'install_assets: done');
}
