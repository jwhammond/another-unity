// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Compiled Quake 3 format maps (IBSP version 46), read: the shaders, models, surfaces with their vertices and indexes,
 * lightmaps and entities. Everything a renderer needs and nothing it doesn't (no planes, nodes, brushes or visibility).
 * Positions stay in map units, z up. No Node imports.
 */
import type { Vec3 } from './bundle';

/** Metres per map unit, unless the map says otherwise: an inch. */
export const BSP_UNIT = 0.0254;

/** A surface's type. */
export const SURFACE = { POLYGON: 1, PATCH: 2, MESH: 3, FLARE: 4 } as const;

export interface BspVertex {
  position: Vec3;
  uv: [number, number];
  lightmapUv: [number, number];
  normal: Vec3;
  /** 0..255 each. */
  colour: [number, number, number, number];
}

export interface BspSurface {
  shader: number;
  /** One of SURFACE. */
  type: number;
  firstVertex: number;
  vertexCount: number;
  /** The indexes count from firstVertex. */
  firstIndex: number;
  indexCount: number;
  /**
   * The lightmap that lights it, or a negative number for none, when its vertex colours light it: −1, or −3, which
   * compilers write for a surface lit by its vertices (and −2, which renderers keep for a white lightmap).
   */
  lightmap: number;
  normal: Vec3;
  /** A patch's control points across and down. */
  patch: [number, number];
}

export interface Bsp {
  shaders: { name: string; flags: number; contents: number }[];
  /** Model 0 is the world; the rest are the brush models entities name as `*N`. */
  models: { mins: Vec3; maxs: Vec3; firstSurface: number; surfaceCount: number }[];
  vertices: BspVertex[];
  indexes: number[];
  surfaces: BspSurface[];
  /** LIGHTMAP_SIZE² RGB each, rows from the top. */
  lightmaps: Uint8Array[];
  entities: Record<string, string>[];
}

export class BspError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BspError';
  }
}

/** The lumps in the directory's order. */
export const LUMPS = [
  'entities', 'shaders', 'planes', 'nodes', 'leafs', 'leafsurfaces', 'leafbrushes', 'models', 'brushes', 'brushsides',
  'drawverts', 'drawindexes', 'fogs', 'surfaces', 'lightmaps', 'lightgrid', 'visibility',
] as const;
export type LumpName = (typeof LUMPS)[number];

/** A lightmap's width and height. */
export const LIGHTMAP_SIZE = 128;

/** The bytes of each record this reads. */
export const RECORD = { shaders: 72, models: 40, drawverts: 44, drawindexes: 4, surfaces: 104, lightmaps: LIGHTMAP_SIZE * LIGHTMAP_SIZE * 3 } as const;
/** "IBSP", the version, then each lump's offset and length. */
export const HEADER_BYTES = 8 + LUMPS.length * 8;
export const BSP_VERSION = 46;

/**
 * Reads a compiled map. Throws BspError when it isn't an IBSP 46 map; when a lump it reads runs past the end of the map
 * or isn't a whole number of records; when the entities text isn't `{ "key" "value" … }` blocks; when a surface's
 * shader, vertices, indexes or lightmap aren't among the map's, or its index count isn't a multiple of 3; and when a
 * model's surfaces aren't among the map's. A lightmap may be as low as −3: every negative value means the surface has
 * none and its vertex colours light it (compilers write −3 for a surface lit by its vertices). It doesn't look inside
 * a surface: its type, the values of its indexes and a patch's size are checked when surfaceTriangles tessellates it.
 */
export function readBsp(bytes: Uint8Array): Bsp {
  if (bytes.length < 8 || latin1(bytes.subarray(0, 4)) !== 'IBSP') throw new BspError('not an IBSP map');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getInt32(4, true);
  if (version !== BSP_VERSION) throw new BspError(`version ${version}: only IBSP ${BSP_VERSION} maps are read`);
  if (bytes.length < HEADER_BYTES) throw new BspError(`the map is ${bytes.length} bytes: too short for its lump directory`);

  const lump = (name: LumpName): { at: number; length: number } => {
    const i = LUMPS.indexOf(name);
    const at = view.getInt32(8 + i * 8, true);
    const length = view.getInt32(12 + i * 8, true);
    if (length === 0) return { at: 0, length: 0 };
    if (at < 0 || length < 0 || at + length > bytes.length) throw new BspError(`the ${name} lump runs past the end of the map (${at} + ${length} > ${bytes.length})`);
    return { at, length };
  };
  /** Each record's byte offset in the map. */
  const records = (name: keyof typeof RECORD): number[] => {
    const { at, length } = lump(name);
    const size = RECORD[name];
    if (length % size !== 0) throw new BspError(`the ${name} lump is ${length} bytes, not a whole number of ${size}-byte records`);
    return Array.from({ length: length / size }, (_, k) => at + k * size);
  };
  const i32 = (at: number) => view.getInt32(at, true);
  const f32 = (at: number) => view.getFloat32(at, true);
  const vec3 = (at: number): Vec3 => [f32(at), f32(at + 4), f32(at + 8)];

  const text = lump('entities');
  const entities = parseEntities(latin1(bytes.subarray(text.at, text.at + text.length)).split('\0')[0]!);

  const shaders = records('shaders').map(at => ({
    name: latin1(bytes.subarray(at, at + 64)).split('\0')[0]!,
    flags: i32(at + 64),
    contents: i32(at + 68),
  }));

  // mins, maxs, first surface, surface count (then first brush and brush count, which a renderer doesn't need)
  const models = records('models').map(at => ({ mins: vec3(at), maxs: vec3(at + 12), firstSurface: i32(at + 24), surfaceCount: i32(at + 28) }));

  // position, texture uv, lightmap uv, normal, colour
  const vertices = records('drawverts').map(
    (at): BspVertex => ({
      position: vec3(at),
      uv: [f32(at + 12), f32(at + 16)],
      lightmapUv: [f32(at + 20), f32(at + 24)],
      normal: vec3(at + 28),
      colour: [bytes[at + 40]!, bytes[at + 41]!, bytes[at + 42]!, bytes[at + 43]!],
    }),
  );

  const indexes = records('drawindexes').map(i32);

  // ints 0..11: shader, fog, type, first vertex, vertex count, first index, index count, lightmap, its x, y, w, h;
  // floats 12..23: the lightmap's origin, its two vectors, the normal; ints 24 and 25: a patch's width and height
  const surfaces = records('surfaces').map(
    (at): BspSurface => ({
      shader: i32(at),
      type: i32(at + 8),
      firstVertex: i32(at + 12),
      vertexCount: i32(at + 16),
      firstIndex: i32(at + 20),
      indexCount: i32(at + 24),
      lightmap: i32(at + 28),
      normal: vec3(at + 21 * 4),
      patch: [i32(at + 24 * 4), i32(at + 25 * 4)],
    }),
  );

  const lightmaps = records('lightmaps').map(at => bytes.slice(at, at + RECORD.lightmaps));

  const b: Bsp = { shaders, models, vertices, indexes, surfaces, lightmaps, entities };
  checkRanges(b);
  return b;
}

/** The lowest "none" lightmap number: −3, a surface lit by its vertices. */
const LIGHTMAP_NONE_MIN = -3;

/** Refuses records that point outside the lumps they index, and index counts that aren't whole triangles. */
function checkRanges(b: Bsp): void {
  const within = (first: number, count: number, total: number) => first >= 0 && count >= 0 && first + count <= total;
  b.surfaces.forEach((s, i) => {
    if (s.shader < 0 || s.shader >= b.shaders.length) throw new BspError(`surface ${i}'s shader ${s.shader} isn't among the map's ${b.shaders.length}`);
    if (!within(s.firstVertex, s.vertexCount, b.vertices.length)) throw new BspError(`surface ${i}'s vertices run past the map's ${b.vertices.length}`);
    if (!within(s.firstIndex, s.indexCount, b.indexes.length)) throw new BspError(`surface ${i}'s indexes run past the map's ${b.indexes.length}`);
    if (s.indexCount % 3 !== 0) throw new BspError(`surface ${i}'s index count ${s.indexCount} isn't a multiple of 3`);
    if (s.lightmap < LIGHTMAP_NONE_MIN || s.lightmap >= b.lightmaps.length) throw new BspError(`surface ${i}'s lightmap ${s.lightmap} isn't among the map's ${b.lightmaps.length}`);
  });
  b.models.forEach((m, i) => {
    if (!within(m.firstSurface, m.surfaceCount, b.surfaces.length)) throw new BspError(`model ${i}'s surfaces run past the map's ${b.surfaces.length}`);
  });
}

/** The entities text's `{ "key" "value" … }` blocks. */
function parseEntities(text: string): Record<string, string>[] {
  const tokens = text.match(/"[^"]*"|[{}]|[^\s{}"]+/g) ?? [];
  const out: Record<string, string>[] = [];
  let entity: Record<string, string> | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === '{' && !entity) entity = {};
    else if (t === '}' && entity) {
      out.push(entity);
      entity = null;
    } else if (entity && t.startsWith('"') && tokens[i + 1]?.startsWith('"')) {
      entity[t.slice(1, -1)] = tokens[++i]!.slice(1, -1);
    } else {
      throw new BspError(`the entities text has "${t}" where ${entity ? 'a quoted key and value or "}"' : '"{"'} should be`);
    }
  }
  if (entity) throw new BspError('the entities text ends inside an entity');
  return out;
}

/** Bytes as ISO-8859-1 text, one character per byte. */
function latin1(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

/** A tessellated surface: its own vertices, and triangles indexing them, wound as the map winds them. */
export interface SurfaceTriangles {
  vertices: BspVertex[];
  triangles: [number, number, number][];
}

/**
 * A surface as triangles: a polygon's or mesh's own vertices with its indexes, a patch tessellated, a flare null. The
 * map winds front faces clockwise.
 */
export function surfaceTriangles(b: Bsp, surface: number): SurfaceTriangles | null {
  const s = b.surfaces[surface];
  if (!s) throw new BspError(`no surface ${surface}: the map has ${b.surfaces.length}`);
  const vertices = b.vertices.slice(s.firstVertex, s.firstVertex + s.vertexCount);
  switch (s.type) {
    case SURFACE.FLARE:
      return null;
    case SURFACE.PATCH:
      return patchTriangles(vertices, s.patch[0], s.patch[1]);
    case SURFACE.POLYGON:
    case SURFACE.MESH: {
      const triangles: [number, number, number][] = [];
      for (let k = 0; k + 2 < s.indexCount; k += 3) {
        const tri = [0, 1, 2].map(j => b.indexes[s.firstIndex + k + j]!) as [number, number, number];
        const bad = tri.find(v => v < 0 || v >= s.vertexCount);
        if (bad !== undefined) throw new BspError(`surface ${surface} has index ${bad}, outside its ${s.vertexCount} vertices`);
        triangles.push(tri);
      }
      return { vertices, triangles };
    }
    default:
      throw new BspError(`surface ${surface} is of type ${s.type}, which isn't a polygon, patch, mesh or flare`);
  }
}

/**
 * A patch (width × height control points, rows of `width`) as triangles. Each 3×3 piece, stepping 2 control points
 * each way so that neighbours share an edge, is a biquadratic Bézier sampled on a (level + 1)² grid, every part of the
 * vertex interpolated. Vertices on a shared edge are repeated, once per piece. Triangles run (k, k + row, k + 1): from a
 * point to the next row, then to the next point along its own. So a patch whose columns run along +x and rows along +y
 * is wound clockwise seen from +z, which is the side it faces.
 */
export function patchTriangles(control: BspVertex[], width: number, height: number, level = 5): SurfaceTriangles {
  const odd = (n: number) => Number.isInteger(n) && n >= 3 && n % 2 === 1;
  if (!odd(width) || !odd(height)) throw new BspError(`a patch of ${width}×${height} control points: it needs an odd number, at least 3, each way`);
  if (control.length !== width * height) throw new BspError(`a ${width}×${height} patch has ${control.length} control points, not ${width * height}`);
  const flat = control.map(flatten);
  const vertices: BspVertex[] = [];
  const triangles: [number, number, number][] = [];
  const row = level + 1;
  for (let py = 0; py + 1 < height; py += 2) {
    for (let px = 0; px + 1 < width; px += 2) {
      const base = vertices.length;
      const at = (i: number, j: number) => flat[(py + j) * width + px + i]!;
      for (let y = 0; y <= level; y++) {
        const ty = y / level;
        const column = [0, 1, 2].map(i => bezier(at(i, 0), at(i, 1), at(i, 2), ty));
        for (let x = 0; x <= level; x++) vertices.push(unflatten(bezier(column[0]!, column[1]!, column[2]!, x / level)));
      }
      for (let y = 0; y < level; y++) {
        for (let x = 0; x < level; x++) {
          const k = base + y * row + x;
          triangles.push([k, k + row, k + 1], [k + 1, k + row, k + row + 1]);
        }
      }
    }
  }
  return { vertices, triangles };
}

/** The quadratic Bézier through a, b, c at t, for every number of the vertex. */
function bezier(a: number[], b: number[], c: number[], t: number): number[] {
  const u = 1 - t;
  const [wa, wb, wc] = [u * u, 2 * u * t, t * t];
  return a.map((v, i) => v * wa + b[i]! * wb + c[i]! * wc);
}

const flatten = (v: BspVertex): number[] => [...v.position, ...v.uv, ...v.lightmapUv, ...v.normal, ...v.colour];

function unflatten(n: number[]): BspVertex {
  const normal: Vec3 = [n[7]!, n[8]!, n[9]!];
  const length = Math.hypot(...normal);
  return {
    position: [n[0]!, n[1]!, n[2]!],
    uv: [n[3]!, n[4]!],
    lightmapUv: [n[5]!, n[6]!],
    normal: length > 0 ? (normal.map(v => v / length) as Vec3) : normal,
    colour: n.slice(10, 14).map(v => Math.max(0, Math.min(255, Math.round(v)))) as [number, number, number, number],
  };
}
