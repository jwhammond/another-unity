// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A compiled map handed to Blender (Node only): its camera entity, its doors, and its drawn surfaces as meshes by
 * material, written as `scene.json`, `geometry.bin` and the lightmaps as PNG files, which render_room.py builds the
 * scene from. Blender is left nothing to work out about the map's format.
 */
import { encodePng } from '@another-unity/characters/pack';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BspError, LIGHTMAP_SIZE, SURFACE, surfaceTriangles, type Bsp } from './bsp';
import type { Vec3 } from './bundle';
import { leftOut, parseShaders, shaderInfo, usesLightmap, type RawShader, type ShaderInfo } from './q3shader';

/** A camera entity, in metres and degrees as Quake 3 has them: yaw anticlockwise from +x seen from above, pitch down. */
export interface BspCamera {
  name: string;
  position: Vec3;
  yaw: number;
  pitch: number;
  /** The vertical field of view. */
  yfov: number;
}

/** A door: the brush models that open together, and how far, in metres, each moves to stand fully open. */
export interface BspDoor {
  id: string;
  models: number[];
  /** One for each of `models`, in the same order: a team's doors can move different ways (a pair sliding apart). */
  moves: Vec3[];
}

/**
 * The classes whose brush models are drawn besides the world: Quake 3's movers. Other brush entities (triggers,
 * clips) are left out.
 */
export const SHOWN_CLASSES: ReadonlySet<string> = new Set(['func_door', 'func_static', 'func_plat', 'func_bobbing', 'func_rotating', 'func_train', 'func_pendulum', 'func_button']);

/** The most a camera may be rolled, in degrees: a scene's camera is level from side to side. */
const MAX_ROLL = 0.5;
/** A camera entity's field of view when it gives none. */
const DEFAULT_YFOV = 50;
/** A func_door's lip when it gives none: how much of it stays in the doorway when it's open, in map units. */
const DEFAULT_LIP = 8;
/** The lightmaps' brightness in the file is halved; the renderer doubles it (and the vertex colours'). */
const OVERBRIGHT = 2;

/** An entity's value as `count` numbers, or null when it isn't. */
function numbers(value: string, count: number): number[] | null {
  const words = value.trim().split(/\s+/);
  const parts = words.map(Number);
  return words.length === count && words.every(w => w !== '') && parts.every(Number.isFinite) ? parts : null;
}

/**
 * The camera entity whose targetname is `name`: its `origin` (map units, times `unit` to metres), its `angles`
 * (pitch yaw roll) or lone `angle` (the yaw), and its `fov` (vertical, default 50). Refuses a roll over half a
 * degree, which a scene's camera can't have.
 */
export function bspCamera(b: Bsp, name: string, unit: number): BspCamera {
  const found = b.entities.filter(e => e.targetname === name);
  if (found.length === 0) {
    const named = [...new Set(b.entities.map(e => e.targetname).filter((n): n is string => !!n))].sort();
    throw new BspError(`no entity named ${name} to render from (named: ${named.join(', ') || 'none'})`);
  }
  if (found.length > 1) throw new BspError(`${found.length} entities are named ${name}: name the camera uniquely`);
  const e = found[0]!;
  const read = (key: string, count: number, fallback: string): number[] => {
    const value = e[key] ?? fallback;
    const parts = numbers(value, count);
    if (!parts) throw new BspError(`camera ${name}'s ${key} "${value}" isn't ${count === 1 ? 'a number' : `${count} numbers`}`);
    return parts;
  };
  const origin = read('origin', 3, '0 0 0');
  const [pitch, yaw, roll] = e.angles !== undefined ? read('angles', 3, '') : [0, read('angle', 1, '0')[0]!, 0];
  if (Math.abs(roll!) > MAX_ROLL) throw new BspError(`camera ${name} is rolled (${roll}°)`);
  const yfov = e.fov === undefined ? DEFAULT_YFOV : Number(e.fov);
  if (!(yfov > 0 && yfov < 180)) throw new BspError(`camera ${name}'s fov "${e.fov}" isn't a field of view between 0 and 180°`);
  return { name, position: origin.map(v => v * unit) as Vec3, yaw: yaw!, pitch: pitch!, yfov };
}

/** The brush model an entity names as `*N`, or null for none (or a model file). */
function brushModel(b: Bsp, e: Record<string, string>): number | null {
  const m = /^\*(\d+)$/.exec(e.model ?? '');
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n >= b.models.length) throw new BspError(`a ${e.classname} names model *${n}, but the map has ${b.models.length}`);
  return n;
}

/** A unit vector's component, with rounding noise (and −0) made 0. */
const clean = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v + 0);

/**
 * How far a func_door on model `n` moves to open, in metres: its extent along its direction less its lip. The
 * direction is Quake 3's: `angles` (pitch yaw roll), or a lone `angle` as (0 angle 0); (0 −1 0) is up, (0 −2 0) down,
 * and anything else the forward vector (cos p·cos y, cos p·sin y, −sin p).
 */
function doorMove(b: Bsp, n: number, e: Record<string, string>, unit: number): Vec3 {
  const read = (key: string, count: number, fallback: number[]): number[] => {
    if (e[key] === undefined) return fallback;
    const value = numbers(e[key], count);
    if (!value) throw new BspError(`the func_door on *${n} has ${key} "${e[key]}", which isn't ${count === 1 ? 'a number' : `${count} numbers`}`);
    return value;
  };
  const [pitch, yaw, roll] = e.angles !== undefined ? read('angles', 3, []) : [0, read('angle', 1, [0])[0]!, 0];
  const level = pitch === 0 && roll === 0;
  const [p, y] = [pitch!, yaw!].map(a => (a * Math.PI) / 180) as [number, number];
  const direction: Vec3 =
    level && yaw === -1 ? [0, 0, 1] : level && yaw === -2 ? [0, 0, -1] : [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p)].map(clean) as Vec3;
  const { mins, maxs } = b.models[n]!;
  const extent = direction.reduce((sum, d, k) => sum + Math.abs(d) * (maxs[k]! - mins[k]!), 0);
  const [lip] = read('lip', 1, [DEFAULT_LIP]);
  return direction.map(d => clean(d * (extent - lip!) * unit)) as Vec3;
}

/** A func_door's spawnflag for a door that starts open, which isn't supported. */
const STARTS_OPEN = 1;

/**
 * The map's doors: func_door entities with a `*N` brush model, grouped by `team` (a door with none is on its own),
 * each named `door<its first N>`. Each model moves its own way: up at `angle` −1, down at −2, else along its yaw (or
 * along the pitch and yaw of its `angles`), by its extent along that direction less its `lip` (default 8). A door that starts open (spawnflag 1) isn't supported: it
 * is taken as starting shut, and a warning names it.
 */
export function bspDoors(b: Bsp, unit: number, warnings: string[] = []): BspDoor[] {
  const teams = new Map<string, { model: number; move: Vec3; startsOpen: boolean }[]>();
  for (const e of b.entities) {
    if (e.classname !== 'func_door') continue;
    const model = brushModel(b, e);
    if (model === null) continue;
    const key = e.team ? `team ${e.team}` : `model ${model}`;
    const startsOpen = (Number(e.spawnflags ?? 0) & STARTS_OPEN) !== 0;
    teams.set(key, [...(teams.get(key) ?? []), { model, move: doorMove(b, model, e, unit), startsOpen }]);
  }
  const doors: BspDoor[] = [...teams.values()].map(members => {
    members.sort((p, q) => p.model - q.model);
    const id = `door${members[0]!.model}`;
    for (const m of members.filter(m => m.startsOpen)) {
      warnings.push(`${id}: *${m.model} starts open (spawnflags 1), which isn't supported: it is rendered as if it started shut`);
    }
    return { id, models: members.map(m => m.model), moves: members.map(m => m.move) };
  });
  return doors.sort((p, q) => p.models[0]! - q.models[0]!);
}

/**
 * A finder for the pictures under `root`: a path relative to it, matched whatever its case and whichever slashes it
 * uses, as it is and then with its extension (if any) swapped for .tga, .jpg and .png in turn. Null when none is there.
 */
export function assetFinder(root: string): (rel: string) => string | null {
  const files = new Map<string, string>();
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const rel = `${prefix}${name.toLowerCase()}`;
      if (statSync(full).isDirectory()) walk(full, `${rel}/`);
      else if (!files.has(rel)) files.set(rel, full);
    }
  };
  walk(root, '');
  return rel => {
    const key = rel.toLowerCase().replace(/\\/g, '/').replace(/^\/+/, '');
    const stem = key.replace(/\.[^./]*$/, '');
    for (const candidate of [key, `${stem}.tga`, `${stem}.jpg`, `${stem}.png`]) {
      const found = files.get(candidate);
      if (found) return found;
    }
    return null;
  };
}

/** Every shader script (`scripts/*.shader`) under the assets, in path order; the first definition of a name counts. */
function readShaderScripts(root: string): Map<string, RawShader> {
  const shaders = new Map<string, RawShader>();
  const scripts = readdirSync(root).find(name => name.toLowerCase() === 'scripts');
  if (!scripts || !statSync(join(root, scripts)).isDirectory()) return shaders;
  for (const name of readdirSync(join(root, scripts)).sort()) {
    if (!name.toLowerCase().endsWith('.shader')) continue;
    for (const [key, shader] of parseShaders(readFileSync(join(root, scripts, name), 'latin1'))) if (!shaders.has(key)) shaders.set(key, shader);
  }
  return shaders;
}

/** A material: a shader on a lightmap, or on none (null) when its vertex colours light it or it isn't lit. */
interface SceneMaterial extends ShaderInfo {
  lightmap: number | null;
}

/** A mesh: one model's triangles in one material, at its offsets (in vertices and in indexes) in the buffers. */
interface SceneMesh {
  material: number;
  model: number;
  vertexOffset: number;
  vertexCount: number;
  indexOffset: number;
  indexCount: number;
}

/** The shown brush models, each with the offset its entity's origin puts it at, in map units. */
function shownModels(b: Bsp): Map<number, Vec3> {
  const shown = new Map<number, Vec3>([[0, [0, 0, 0]]]);
  for (const e of b.entities) {
    if (!SHOWN_CLASSES.has(e.classname ?? '')) continue;
    const model = brushModel(b, e);
    if (model === null || shown.has(model)) continue;
    const origin = numbers(e.origin ?? '0 0 0', 3);
    if (!origin) throw new BspError(`the ${e.classname} on *${model} has origin "${e.origin}", which isn't 3 numbers`);
    shown.set(model, origin as Vec3);
  }
  return shown;
}

/**
 * Writes the map for render_room.py into `out` (made if missing):
 * - `scene.json`: `{ unit, overbright, camera, doors, lightmaps, materials, meshes, buffers }`. A material's base and
 *   glows are absolute paths; its lightmap indexes `lightmaps`, or is null when the vertex colours light it (or it
 *   isn't lit). Overbright multiplies the lightmap or the vertex colours. A mesh's indexes count from its vertexOffset.
 *   Each buffer is `[byteOffset, count]` in geometry.bin, `count` numbers long.
 * - `geometry.bin`, little-endian, laid end to end: position (3 float32 a vertex, metres), uv and lightmapUv (2 float32
 *   each, v running up as Blender has it: 1 − the map's v), colour (4 float32, 0..1), index (3 uint32 a triangle,
 *   wound anticlockwise from the front, as Blender winds them; the map winds them clockwise).
 * - `lightmaps/lm<k>.png`, each of the map's lightmaps as RGBA, rows from the top.
 *
 * Draws the world and the models a SHOWN_CLASSES entity names, moved by its origin, grouped by model then by shader and
 * lightmap. Warns about each shader whose picture isn't under `assets`, and refuses a map with nothing to draw.
 */
export function exportBspScene(b: Bsp, o: { assets: string; unit: number; out: string; camera: string }): { warnings: string[] } {
  const warnings: string[] = [];
  const camera = bspCamera(b, o.camera, o.unit);
  const doors = bspDoors(b, o.unit, warnings);
  const find = assetFinder(o.assets);
  const scripts = readShaderScripts(o.assets);
  /** Each shader's ShaderInfo, worked out once, and the paths of its missing glows. */
  const infos = new Map<number, { info: ShaderInfo | null; missingGlows: string[] }>();
  const infoOf = (shader: number) => {
    if (!infos.has(shader)) {
      const missingGlows: string[] = [];
      infos.set(shader, { info: shaderInfo(b.shaders[shader]!.name, scripts, find, missingGlows), missingGlows });
    }
    return infos.get(shader)!.info;
  };

  const materials: SceneMaterial[] = [];
  const materialIndex = new Map<string, number>();
  const missing = new Map<number, number>();
  const groups = new Map<string, { model: number; material: number; positions: number[]; uvs: number[]; lightmapUvs: number[]; colours: number[]; indexes: number[] }>();
  for (const [model, origin] of shownModels(b)) {
    const { firstSurface, surfaceCount } = b.models[model]!;
    for (let si = firstSurface; si < firstSurface + surfaceCount; si++) {
      const s = b.surfaces[si]!;
      if (s.type === SURFACE.FLARE) continue;
      const info = infoOf(s.shader);
      if (!info) {
        if (!leftOut(b.shaders[s.shader]!.name, scripts)) missing.set(s.shader, (missing.get(s.shader) ?? 0) + 1);
        continue;
      }
      const tessellated = surfaceTriangles(b, si);
      if (!tessellated) continue;
      const lightmap = info.lit && s.lightmap >= 0 && usesLightmap(b.shaders[s.shader]!.name, scripts) ? s.lightmap : null;
      const key = `${s.shader} ${lightmap}`;
      if (!materialIndex.has(key)) materialIndex.set(key, materials.push({ ...info, lightmap }) - 1);
      const material = materialIndex.get(key)!;
      const groupKey = `${model} ${material}`;
      if (!groups.has(groupKey)) groups.set(groupKey, { model, material, positions: [], uvs: [], lightmapUvs: [], colours: [], indexes: [] });
      const g = groups.get(groupKey)!;
      const base = g.positions.length / 3;
      for (const v of tessellated.vertices) {
        g.positions.push(...v.position.map((x, k) => (x + origin[k]!) * o.unit));
        g.uvs.push(v.uv[0], 1 - v.uv[1]);
        g.lightmapUvs.push(v.lightmapUv[0], 1 - v.lightmapUv[1]);
        g.colours.push(...v.colour.map(c => c / 255));
      }
      for (const [p, q, r] of tessellated.triangles) g.indexes.push(base + p, base + r, base + q);
    }
  }
  for (const [shader, count] of missing) {
    const { name } = b.shaders[shader]!;
    const script = scripts.get(name.toLowerCase());
    const why = script && !script.stages.some(st => st.map && !st.map.startsWith('$')) ? 'its shader has nothing to draw' : `no picture for it under ${o.assets}`;
    warnings.push(`${name}: ${why}, so its ${count} ${count === 1 ? 'surface is' : 'surfaces are'} left out`);
  }
  for (const [shader, { info, missingGlows }] of infos) {
    if (!info) continue;
    for (const glow of missingGlows) warnings.push(`${b.shaders[shader]!.name}: no picture for its glow ${glow} under ${o.assets}, so it is left off`);
  }
  if (groups.size === 0) throw new BspError(`nothing to draw: none of the map's ${b.shaders.length} shaders has a picture under ${o.assets}`);

  const meshes: SceneMesh[] = [];
  const all = { position: [] as number[], uv: [] as number[], lightmapUv: [] as number[], colour: [] as number[], index: [] as number[] };
  for (const g of groups.values()) {
    meshes.push({ material: g.material, model: g.model, vertexOffset: all.position.length / 3, vertexCount: g.positions.length / 3, indexOffset: all.index.length, indexCount: g.indexes.length });
    append(all.position, g.positions);
    append(all.uv, g.uvs);
    append(all.lightmapUv, g.lightmapUvs);
    append(all.colour, g.colours);
    append(all.index, g.indexes);
  }
  const parts = [
    ['position', new Float32Array(all.position)],
    ['uv', new Float32Array(all.uv)],
    ['lightmapUv', new Float32Array(all.lightmapUv)],
    ['colour', new Float32Array(all.colour)],
    ['index', new Uint32Array(all.index)],
  ] as const;
  const buffers: Record<string, [number, number]> = {};
  let at = 0;
  for (const [name, array] of parts) {
    buffers[name] = [at, array.length];
    at += array.byteLength;
  }
  const geometry = new Uint8Array(at);
  for (const [name, array] of parts) geometry.set(littleEndian(array), buffers[name]![0]);

  mkdirSync(join(o.out, 'lightmaps'), { recursive: true });
  const lightmaps = b.lightmaps.map((rgb, k) => {
    const rgba = new Uint8Array(LIGHTMAP_SIZE * LIGHTMAP_SIZE * 4);
    for (let p = 0; p < LIGHTMAP_SIZE * LIGHTMAP_SIZE; p++) rgba.set([rgb[3 * p]!, rgb[3 * p + 1]!, rgb[3 * p + 2]!, 255], 4 * p);
    const path = `lightmaps/lm${k}.png`;
    writeFileSync(join(o.out, path), encodePng({ width: LIGHTMAP_SIZE, height: LIGHTMAP_SIZE, data: rgba }));
    return path;
  });
  writeFileSync(join(o.out, 'geometry.bin'), geometry);
  const scene = { unit: o.unit, overbright: OVERBRIGHT, camera, doors, lightmaps, materials, meshes, buffers };
  writeFileSync(join(o.out, 'scene.json'), `${JSON.stringify(scene, null, 1)}\n`);
  return { warnings };
}

/** Adds `more` to the end of `to` (a map's buffers are too long to spread into push's arguments). */
function append(to: number[], more: number[]): void {
  for (const v of more) to.push(v);
}

/** A typed array's bytes, little-endian whatever the machine. */
function littleEndian(array: Float32Array | Uint32Array): Uint8Array {
  const out = new Uint8Array(array.byteLength);
  const view = new DataView(out.buffer);
  if (array instanceof Float32Array) array.forEach((v, k) => view.setFloat32(4 * k, v, true));
  else array.forEach((v, k) => view.setUint32(4 * k, v, true));
  return out;
}
