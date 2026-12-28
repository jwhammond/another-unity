// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Compiled maps for tests: a writer for what readBsp reads, and the box room as a map (boxBsp), made from its own
 * numbers. Tests never read a real game's map. No Node imports.
 */
import { BSP_UNIT, BSP_VERSION, HEADER_BYTES, LUMPS, RECORD, SURFACE, type Bsp, type BspSurface, type BspVertex, type LumpName } from '../bsp';
import type { Vec3 } from '../bundle';
import { BOX } from '../fixture';

/** A shader record's name field, which ends in a 0 byte. */
const SHADER_NAME_BYTES = 64;

/**
 * The map as IBSP 46 bytes: the lumps readBsp reads, the others empty. A surface's fog is −1 and its lightmap
 * rectangle and vectors zero, and a model has no brushes. Throws on a shader name too long for its record.
 */
export function writeBsp(map: Omit<Bsp, 'models'> & { models: Bsp['models'] }): Uint8Array {
  const text = map.entities.map(e => `{\n${Object.entries(e).map(([k, v]) => `"${k}" "${v}"\n`).join('')}}\n`).join('') + '\0';
  const lumps: Partial<Record<LumpName, Uint8Array>> = {
    entities: Uint8Array.from(text, c => c.charCodeAt(0)),
    shaders: records(map.shaders, RECORD.shaders, (v, at, s) => {
      if (s.name.length >= SHADER_NAME_BYTES) throw new Error(`shader ${s.name} is ${s.name.length} characters: the record holds ${SHADER_NAME_BYTES - 1}`);
      for (let i = 0; i < s.name.length; i++) v.setUint8(at + i, s.name.charCodeAt(i));
      v.setInt32(at + 64, s.flags, true);
      v.setInt32(at + 68, s.contents, true);
    }),
    models: records(map.models, RECORD.models, (v, at, m) => {
      floats(v, at, [...m.mins, ...m.maxs]);
      ints(v, at + 24, [m.firstSurface, m.surfaceCount, 0, 0]);
    }),
    drawverts: records(map.vertices, RECORD.drawverts, (v, at, x) => {
      floats(v, at, [...x.position, ...x.uv, ...x.lightmapUv, ...x.normal]);
      x.colour.forEach((c, i) => v.setUint8(at + 40 + i, c));
    }),
    drawindexes: records(map.indexes, RECORD.drawindexes, (v, at, i) => v.setInt32(at, i, true)),
    surfaces: records(map.surfaces, RECORD.surfaces, (v, at, s) => {
      ints(v, at, [s.shader, -1, s.type, s.firstVertex, s.vertexCount, s.firstIndex, s.indexCount, s.lightmap, 0, 0, 0, 0]);
      floats(v, at + 21 * 4, s.normal);
      ints(v, at + 24 * 4, s.patch);
    }),
    lightmaps: records(map.lightmaps, RECORD.lightmaps, (v, at, l) => new Uint8Array(v.buffer).set(l, at)),
  };

  const pad = (n: number) => (n + 3) & ~3;
  const size = LUMPS.reduce((n, name) => n + pad(lumps[name]?.length ?? 0), HEADER_BYTES);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([...'IBSP'].map(c => c.charCodeAt(0)), 0);
  view.setInt32(4, BSP_VERSION, true);
  let at = HEADER_BYTES;
  LUMPS.forEach((name, i) => {
    const bytes = lumps[name] ?? new Uint8Array(0);
    ints(view, 8 + i * 8, [at, bytes.length]);
    out.set(bytes, at);
    at += pad(bytes.length);
  });
  return out;
}

function records<T>(items: T[], size: number, write: (v: DataView, at: number, item: T) => void): Uint8Array {
  const out = new Uint8Array(items.length * size);
  const view = new DataView(out.buffer);
  items.forEach((item, k) => write(view, k * size, item));
  return out;
}
const floats = (v: DataView, at: number, xs: readonly number[]) => xs.forEach((x, i) => v.setFloat32(at + i * 4, x, true));
const ints = (v: DataView, at: number, xs: readonly number[]) => xs.forEach((x, i) => v.setInt32(at + i * 4, x, true));

type Span = readonly [number, number];
type Rgb = readonly [number, number, number];

/** The box map's shader for one of BOX's colours: `textures/box/<colour name in snake case>`. */
const shader = (colour: keyof typeof BOX.colours) => `textures/box/${colour.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)}`;

/** Each box map shader and the flat colour BOX gives it, for tests that draw the map. */
export const BOX_SHADERS: Record<string, Rgb> = Object.fromEntries(
  Object.entries(BOX.colours).map(([name, rgb]) => [shader(name as keyof typeof BOX.colours), rgb]),
);

/** How far the hatch stands back from the back wall, in metres, so that when it slides up it goes behind the wall. */
const HATCH_RECESS = BSP_UNIT;
/** How far the front wall bows out behind the camera, in metres: it is the map's patch. */
const FRONT_BOW = 0.3;

/** An axis-aligned rectangle at `at` on `axis`, spanning `a` and `b` on the other two axes in order, facing `facing`. */
interface Quad {
  axis: 0 | 1 | 2;
  at: number;
  a: Span;
  b: Span;
  facing: 1 | -1;
  shader: string;
}

/**
 * BOX as a compiled map, in map units: the world as model 0, the hatch as model 1 with a func_door that slides it up
 * (lip 8, so it opens as far as BOX's hatch travels), an info_notnull named `view` where BOX's camera is, the front wall
 * a 3×5 patch, and one 128×128 lightmap, a flat grey (the renderer doubles it, in linear, for overbright).
 */
export function boxBsp(): Uint8Array {
  const { room, crate, hatch, corridor, camera } = BOX;
  const [x0, x1] = room.x;
  const [z0, z1] = room.z;
  const [hx0, hx1] = hatch.x;
  const [hz0, hz1] = hatch.z;
  const y1 = room.y[1];
  const world: Quad[] = [
    { axis: 2, at: z0, a: room.x, b: room.y, facing: 1, shader: shader('floor') },
    { axis: 2, at: z1, a: room.x, b: room.y, facing: -1, shader: shader('ceiling') },
    { axis: 0, at: x0, a: room.y, b: room.z, facing: 1, shader: shader('left') },
    { axis: 0, at: x1, a: room.y, b: room.z, facing: -1, shader: shader('right') },
    // the back wall round the doorway
    { axis: 1, at: y1, a: [x0, hx0], b: room.z, facing: -1, shader: shader('back') },
    { axis: 1, at: y1, a: [hx1, x1], b: room.z, facing: -1, shader: shader('back') },
    { axis: 1, at: y1, a: hatch.x, b: [hz1, z1], facing: -1, shader: shader('back') },
    // the crate (it has no bottom)
    { axis: 2, at: crate.z[1], a: crate.x, b: crate.y, facing: 1, shader: shader('crateTop') },
    { axis: 1, at: crate.y[0], a: crate.x, b: crate.z, facing: -1, shader: shader('crateFront') },
    { axis: 1, at: crate.y[1], a: crate.x, b: crate.z, facing: 1, shader: shader('crateFront') },
    { axis: 0, at: crate.x[0], a: crate.y, b: crate.z, facing: -1, shader: shader('crateSide') },
    { axis: 0, at: crate.x[1], a: crate.y, b: crate.z, facing: 1, shader: shader('crateSide') },
    // the corridor
    { axis: 2, at: hz0, a: hatch.x, b: corridor.y, facing: 1, shader: shader('corridorFloor') },
    { axis: 2, at: hz1, a: hatch.x, b: corridor.y, facing: -1, shader: shader('corridorCeiling') },
    { axis: 0, at: hx0, a: corridor.y, b: hatch.z, facing: 1, shader: shader('corridorWall') },
    { axis: 0, at: hx1, a: corridor.y, b: hatch.z, facing: -1, shader: shader('corridorWall') },
    { axis: 1, at: corridor.y[1], a: hatch.x, b: hatch.z, facing: -1, shader: shader('corridorEnd') },
  ];
  const door: Quad[] = [{ axis: 1, at: y1 + HATCH_RECESS, a: hatch.x, b: hatch.z, facing: -1, shader: shader('hatch') }];

  const map: Bsp = {
    shaders: Object.keys(BOX_SHADERS).map(name => ({ name, flags: 0, contents: 1 })),
    models: [],
    vertices: [],
    indexes: [],
    surfaces: [],
    lightmaps: [new Uint8Array(RECORD.lightmaps).fill(128)],
    entities: [
      { classname: 'worldspawn' },
      { classname: 'func_door', model: '*1', angle: '-1', lip: '8' },
      // (BOX's camera looks along +y, which is yaw 90)
      { classname: 'info_notnull', targetname: camera.name, origin: camera.position.map(units).join(' '), angles: `${camera.pitch} 90 0`, fov: String(camera.yfov) },
    ],
  };
  const shaderIndex = (name: string) => map.shaders.findIndex(s => s.name === name);

  const model = (quads: Quad[], extra: () => void) => {
    const firstSurface = map.surfaces.length;
    const shaders = [...new Set(quads.map(q => q.shader))];
    for (const name of shaders) addQuads(map, shaderIndex(name), quads.filter(q => q.shader === name));
    extra();
    const surfaces = map.surfaces.slice(firstSurface);
    const points = surfaces.flatMap(s => map.vertices.slice(s.firstVertex, s.firstVertex + s.vertexCount).map(v => v.position));
    const bound = (pick: (...xs: number[]) => number) => [0, 1, 2].map(k => pick(...points.map(p => p[k]!))) as Vec3;
    map.models.push({ mins: bound(Math.min), maxs: bound(Math.max), firstSurface, surfaceCount: surfaces.length });
  };
  model(world, () => addFrontPatch(map, shaderIndex(shader('front')), FRONT_BOW));
  model(door, () => {});
  return writeBsp(map);
}

/** Metres to map units, written as an entity value. */
const units = (m: number) => String(Number((m / BSP_UNIT).toFixed(4)));

/** One shader's rectangles as a surface: a polygon for one, a mesh for several. Each is wound clockwise from its front. */
function addQuads(map: Bsp, shader: number, quads: Quad[]): void {
  const firstVertex = map.vertices.length;
  const firstIndex = map.indexes.length;
  quads.forEach((q, k) => {
    const [i, j] = ([0, 1, 2] as const).filter(axis => axis !== q.axis) as [0 | 1 | 2, 0 | 1 | 2];
    const normal: Vec3 = [0, 0, 0];
    normal[q.axis] = q.facing;
    let corners = ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([u, v]) => {
      const p: Vec3 = [0, 0, 0];
      p[q.axis] = q.at;
      p[i] = q.a[u];
      p[j] = q.b[v];
      return p;
    });
    if (dot(cross(sub(corners[1]!, corners[0]!), sub(corners[2]!, corners[0]!)), normal) > 0) corners = corners.reverse();
    for (const p of corners) map.vertices.push(vertex(p, [p[i], p[j]], normal));
    map.indexes.push(...[0, 1, 2, 0, 2, 3].map(n => 4 * k + n));
  });
  const one = quads.length === 1;
  map.surfaces.push(surface({
    shader,
    type: one ? SURFACE.POLYGON : SURFACE.MESH,
    firstVertex,
    vertexCount: 4 * quads.length,
    firstIndex,
    indexCount: 6 * quads.length,
    normal: one ? map.vertices[firstVertex]!.normal : [0, 0, 0],
  }));
}

/**
 * The front wall as a 3×5 patch facing into the room: columns along +x, rows from the top down, so that it is wound
 * clockwise from the room. Its middle column's inner points stand `bow` metres out, so the wall bows away from the
 * room while its edges stay straight and meet the walls round it.
 */
function addFrontPatch(map: Bsp, shader: number, bow: number): void {
  const { room } = BOX;
  const [x0, x1] = room.x;
  const [z0, z1] = room.z;
  const firstVertex = map.vertices.length;
  const [width, height] = [3, 5];
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const inner = c > 0 && c < width - 1 && r > 0 && r < height - 1;
      const p: Vec3 = [x0 + ((x1 - x0) * c) / (width - 1), room.y[0] - (inner ? bow : 0), z1 - ((z1 - z0) * r) / (height - 1)];
      map.vertices.push(vertex(p, [p[0], p[2]], [0, 1, 0]));
    }
  }
  map.surfaces.push(surface({ shader, type: SURFACE.PATCH, firstVertex, vertexCount: width * height, firstIndex: 0, indexCount: 0, normal: [0, 0, 0], patch: [width, height] }));
}

/** A vertex at `p` metres, in map units: its texture tiled every 64 units, lit from the lightmap's middle, white. */
function vertex(p: Vec3, plane: [number, number], normal: Vec3): BspVertex {
  return {
    position: p.map(m => m / BSP_UNIT) as Vec3,
    uv: plane.map(m => m / BSP_UNIT / 64) as [number, number],
    lightmapUv: [0.5, 0.5],
    normal,
    colour: [255, 255, 255, 255],
  };
}

const surface = (s: Omit<BspSurface, 'lightmap' | 'patch'> & { patch?: [number, number] }): BspSurface => ({ lightmap: 0, patch: [0, 0], ...s });

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
