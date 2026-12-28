// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `rooms render` (Node only): a .blend scene or a compiled .bsp map rendered by Blender (art/blender/rooms/
 * render_room.py) into a work directory, and the raw render there built into a room bundle.
 *
 * The work directory's raw render, which render_room.py writes and readRaw reads:
 * - `camera.json`: a BundleCamera.
 * - `plate.png`: the plate, every door shut.
 * - `depth.u16`: camera depth · 65535 / far per plate pixel, little-endian uint16, rows from the top, every door open.
 * - `floor.json`: `{ height, step, columns, rows, under }`, under a string of '0' and '1', one a cell, rows from the top.
 * - `doors/<id>/<k>.png`: door id's frame k of n (from 1, the last fully open), at full plate size.
 * - `warnings.json`, where the render leaves something out: a JSON array of strings, each what and why. The build passes
 *   them on as warnings.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { decodePng, encodePng } from '@another-unity/characters/pack';
import { BLENDER_SCRIPTS, runBlender } from '../../art/src/blender';
import { readBsp } from './bsp';
import { exportBspScene } from './bspScene';
import type { BundleCamera } from './bundle';
import { buildBundle, type RawRender } from './build';
import { checkBundleTarget, writeBundle } from './bundleFs';

export interface RenderOptions {
  /** The .blend or .bsp, absolute. */
  source: string;
  /** The camera object (.blend) or the camera entity's targetname (.bsp). */
  camera: string;
  /** The bundle's folder. */
  out: string;
  look: 'plain' | 'afu';
  /** The plate's width and height, px. */
  size: [number, number];
  /** A .bsp's textures and shader scripts: the folder its maps/ folder is in. */
  assets?: string;
  /** A .bsp's metres a map unit. */
  unit: number;
  /** The floor's height (world z, metres), when it isn't the first floor below the camera. */
  floorHeight?: number;
  /** Frames a door takes to open. */
  doorSteps: number;
  /** The depth's far distance, metres. */
  far: number;
}

const USAGE =
  'usage: npm run rooms -- render <scene.blend | map.bsp> --camera <name> [--out <dir.room>] [--look plain|afu] [--size WxH] ' +
  '[--assets <dir>] [--unit <m>] [--floor-height <m>] [--door-steps <n>] [--far <m>]';

/** A scene picture's height, px: a floor cell is 4 of its px. */
const SCENE_HEIGHT = 480;
const CELL_SCENE_PX = 4;
/** How long Blender may take over one room. */
const BLENDER_TIMEOUT_MS = 1_800_000;
/** What render_room.py prints for the user, in front of each line. */
const LOG_PREFIX = 'render_room: ';

/** The `rooms render` arguments, paths resolved against `cwd`. */
export function parseRenderArgs(argv: string[], cwd: string): RenderOptions {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  const known = new Set(['--camera', '--out', '--look', '--size', '--assets', '--unit', '--floor-height', '--door-steps', '--far']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    if (!known.has(arg)) throw new Error(`${arg}: not an option of rooms render`);
    if (flags.has(arg)) throw new Error(`${arg} is given twice`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${arg} needs a value`);
    flags.set(arg, value);
  }
  if (positional.length !== 1) throw new Error(USAGE);
  const given = positional[0]!;
  const kind = extname(given).toLowerCase();
  if (kind !== '.blend' && kind !== '.bsp') throw new Error(`${given}: render a .blend scene or a compiled .bsp map (compile a .map with q3map2 first)`);
  const source = resolve(cwd, given);

  const camera = flags.get('--camera');
  if (!camera) throw new Error('--camera names the camera to render from');

  const look = flags.get('--look') ?? 'plain';
  if (look !== 'plain' && look !== 'afu') throw new Error(`--look ${look}: plain or afu`);

  const sizeText = flags.get('--size') ?? '1280x960';
  const m = /^(\d+)x(\d+)$/.exec(sizeText);
  const size: [number, number] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  const [w, h] = size;
  if (!(h > 0 && w * 3 >= h * 4 && w % 2 === 0 && h % 2 === 0)) throw new Error(`--size ${sizeText}: at least 4:3, with an even width and height`);

  const number = (flag: string, fallback: number, ok: (v: number) => boolean, what: string): number => {
    const text = flags.get(flag);
    if (text === undefined) return fallback;
    const v = Number(text);
    if (text.trim() === '' || !Number.isFinite(v) || !ok(v)) throw new Error(`${flag} ${text}: ${what}`);
    return v;
  };
  const unit = number('--unit', 0.0254, v => v > 0, 'metres a map unit, more than 0');
  const doorSteps = number('--door-steps', 6, v => Number.isInteger(v) && v >= 1, 'a whole number, 1 or more');
  const far = number('--far', 80, v => v > 0, 'a distance in metres, more than 0');
  const floorHeight = flags.has('--floor-height') ? number('--floor-height', 0, () => true, 'a height in metres') : undefined;

  let assets: string | undefined;
  if (kind === '.bsp') {
    const named = flags.get('--assets');
    if (named !== undefined) assets = resolve(cwd, named);
    else if (basename(dirname(source)).toLowerCase() === 'maps') assets = dirname(dirname(source));
    else throw new Error(`${basename(source)} is not in a maps folder: say where its textures are with --assets`);
  } else if (flags.has('--assets')) {
    throw new Error('--assets is for a .bsp map');
  }

  const out = flags.has('--out') ? resolve(cwd, flags.get('--out')!) : join(dirname(source), `${basename(source, extname(source))}-${camera}.room`);
  return { source, camera, out, look, size, ...(assets !== undefined && { assets }), unit, ...(floorHeight !== undefined && { floorHeight }), doorSteps, far };
}

/** render_room.py's parameters. A .bsp's source is the scene exportBspScene wrote into the work directory. */
export function renderParams(o: RenderOptions, work: string): Record<string, unknown> {
  const input = inputOf(o);
  const [w, h] = o.size;
  const step = (CELL_SCENE_PX * h) / SCENE_HEIGHT;
  return {
    input,
    source: input === 'bsp' ? join(work, 'scene.json') : o.source,
    camera: o.camera,
    size: o.size,
    far: o.far,
    doorSteps: o.doorSteps,
    ...(o.floorHeight !== undefined && { floorHeight: o.floorHeight }),
    grid: { step, columns: Math.ceil(w / step), rows: Math.ceil(h / step) },
  };
}

const inputOf = (o: RenderOptions): 'blend' | 'bsp' => (extname(o.source).toLowerCase() === '.bsp' ? 'bsp' : 'blend');

const RAW = { camera: 'camera.json', plate: 'plate.png', depth: 'depth.u16', floor: 'floor.json', doors: 'doors', warnings: 'warnings.json' } as const;
const FRAME = /^(\d+)\.png$/;

/** The raw render render_room.py left in `work`. Throws when its files don't agree. */
export function readRaw(work: string, o: RenderOptions): RawRender {
  const camera = JSON.parse(readFileSync(join(work, RAW.camera), 'utf8')) as BundleCamera;
  const [w, h] = camera.size;
  const plate = decodePng(readFileSync(join(work, RAW.plate)));

  const bytes = readFileSync(join(work, RAW.depth));
  if (bytes.length !== w * h * 2) throw new Error(`${RAW.depth} is ${bytes.length} bytes: ${w}×${h} needs ${w * h * 2}`);
  const depth = new Uint16Array(w * h);
  for (let i = 0; i < depth.length; i++) depth[i] = bytes.readUInt16LE(2 * i);

  const floor = JSON.parse(readFileSync(join(work, RAW.floor), 'utf8')) as { height: number; step: number; columns: number; rows: number; under: string };
  if (floor.under.length !== floor.columns * floor.rows || /[^01]/.test(floor.under)) {
    throw new Error(`${RAW.floor}: under must be ${floor.columns}×${floor.rows} cells of 0 and 1`);
  }
  const under = Uint8Array.from(floor.under, ch => (ch === '1' ? 1 : 0));

  const doorsDir = join(work, RAW.doors);
  const ids = existsSync(doorsDir) ? readdirSync(doorsDir).filter(id => statSync(join(doorsDir, id)).isDirectory()) : [];
  ids.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const doors = ids.map(id => {
    const ks = readdirSync(join(doorsDir, id)).flatMap(f => (FRAME.test(f) ? [Number(FRAME.exec(f)![1])] : [])).sort((a, b) => a - b);
    if (ks.some((k, i) => k !== i + 1)) throw new Error(`${RAW.doors}/${id} has frames ${ks.join(', ')}: they must run from 1 with none missing`);
    return { id, frames: ks.map(k => decodePng(readFileSync(join(doorsDir, id, `${k}.png`)))) };
  });

  const warningsFile = join(work, RAW.warnings);
  const warnings: unknown = existsSync(warningsFile) ? JSON.parse(readFileSync(warningsFile, 'utf8')) : [];
  if (!Array.isArray(warnings) || warnings.some(w => typeof w !== 'string')) throw new Error(`${RAW.warnings}: a list of strings`);

  return {
    source: inputOf(o),
    cameraName: o.camera,
    camera,
    plate,
    depth,
    floor: { height: floor.height, grid: { step: floor.step, columns: floor.columns, rows: floor.rows, under } },
    doors,
    warnings: warnings as string[],
  };
}

/** Writes a raw render into `work` as render_room.py does: readRaw's inverse. */
export function writeRaw(work: string, raw: RawRender): void {
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, RAW.camera), `${JSON.stringify(raw.camera, null, 1)}\n`);
  writeFileSync(join(work, RAW.plate), encodePng(raw.plate));
  const depth = Buffer.alloc(raw.depth.length * 2);
  raw.depth.forEach((v, i) => depth.writeUInt16LE(v, 2 * i));
  writeFileSync(join(work, RAW.depth), depth);
  const { step, columns, rows, under } = raw.floor.grid;
  writeFileSync(join(work, RAW.floor), `${JSON.stringify({ height: raw.floor.height, step, columns, rows, under: Array.from(under, v => (v ? '1' : '0')).join('') })}\n`);
  for (const { id, frames } of raw.doors) {
    mkdirSync(join(work, RAW.doors, id), { recursive: true });
    frames.forEach((frame, k) => writeFileSync(join(work, RAW.doors, id, `${k + 1}.png`), encodePng(frame)));
  }
  if (raw.warnings?.length) writeFileSync(join(work, RAW.warnings), `${JSON.stringify(raw.warnings, null, 1)}\n`);
}

/**
 * Renders the room into its bundle at `o.out`: a .bsp exported into a work directory under the OS's temp folder,
 * Blender run into it, and the raw render built into the bundle. The work directory is removed after; on failure it is
 * kept, and the error names it. A missing source, or an out that writeBundle would refuse, is refused before any is made. `log` gets the lines render_room.py
 * prints for the user.
 */
export async function renderRoom(
  o: RenderOptions,
  deps: { run?: typeof runBlender; log?: (line: string) => void } = {},
): Promise<{ out: string; warnings: string[] }> {
  const run = deps.run ?? runBlender;
  const log = deps.log ?? (() => {});
  if (!existsSync(o.source)) throw new Error(`${o.source}: no such file`);
  checkBundleTarget(o.out);
  const work = mkdtempSync(join(tmpdir(), 'au-rooms-'));
  try {
    const warnings: string[] = [];
    if (inputOf(o) === 'bsp') {
      const map = readBsp(new Uint8Array(readFileSync(o.source)));
      warnings.push(...exportBspScene(map, { assets: o.assets!, unit: o.unit, out: work, camera: o.camera }).warnings);
    }
    await run(join(BLENDER_SCRIPTS, 'rooms', 'render_room.py'), work, renderParams(o, work), {
      timeoutMs: BLENDER_TIMEOUT_MS,
      log: line => line.startsWith(LOG_PREFIX) && log(line.slice(LOG_PREFIX.length)),
    });
    const built = buildBundle(readRaw(work, o), o.look);
    writeBundle(o.out, built.files);
    rmSync(work, { recursive: true, force: true });
    return { out: o.out, warnings: [...warnings, ...built.warnings] };
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : String(e)} (work files kept in ${work})`);
  }
}
