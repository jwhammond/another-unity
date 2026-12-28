// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { BSP_UNIT, BspError, HEADER_BYTES, LUMPS, patchTriangles, readBsp, SURFACE, surfaceTriangles, type Bsp, type BspVertex } from './bsp';
import type { Vec3 } from './bundle';
import { BOX } from './fixture';
import { boxBsp, writeBsp } from './testing/writeBsp';

/** The map with its version number changed. */
function withVersion(bytes: Uint8Array, version: number): Uint8Array {
  const out = bytes.slice();
  new DataView(out.buffer).setInt32(4, version, true);
  return out;
}

/** A vertex at `position`, everything else plain. */
const vertex = (position: Vec3): BspVertex => ({ position, uv: [0, 0], lightmapUv: [0, 0], normal: [0, 0, 1], colour: [255, 255, 255, 255] });

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('reading a compiled map', () => {
  it('reads the lumps of an IBSP 46 map', () => {
    const b = readBsp(boxBsp());
    expect(b.shaders.map(s => s.name)).toContain('textures/box/floor');
    expect(b.entities.find(e => e.classname === 'func_door')).toMatchObject({ model: '*1', angle: '-1' });
    expect(b.lightmaps[0]!.length).toBe(128 * 128 * 3);
  });

  it('reads a patch\'s size from the surface record\'s fields 24 and 25', () => {
    const b = readBsp(boxBsp());
    const patch = b.surfaces.find(s => s.type === SURFACE.PATCH)!;
    expect(patch.patch).toEqual([3, 5]);
    const t = surfaceTriangles(b, b.surfaces.indexOf(patch))!;
    expect(t.vertices.length).toBe(2 * 6 * 6); // two 3×3 pieces, each a 6×6 grid at level 5
    expect(t.triangles.length).toBe(2 * 5 * 5 * 2);
    expect(t.vertices[0]!.position).toEqual(b.vertices[patch.firstVertex]!.position); // a corner stays put
  });

  it('offsets a mesh surface\'s indexes by its first vertex', () => {
    const b = readBsp(boxBsp());
    const i = b.surfaces.findIndex(s => s.type === SURFACE.MESH && s.firstVertex > 0);
    const mesh = b.surfaces[i]!;
    const t = surfaceTriangles(b, i)!;
    // triangles index into the surface's own vertices
    expect(t.vertices).toEqual(b.vertices.slice(mesh.firstVertex, mesh.firstVertex + mesh.vertexCount));
    expect(t.triangles.length).toBe(mesh.indexCount / 3);
    t.triangles.flat().forEach((v, k) => {
      expect(t.vertices[v]).toBe(b.vertices[mesh.firstVertex + b.indexes[mesh.firstIndex + k]!]);
    });
  });

  it('gives a flare no triangles', () => {
    const b = readBsp(boxBsp());
    b.surfaces.push({ ...b.surfaces[0]!, type: SURFACE.FLARE, indexCount: 0 });
    expect(surfaceTriangles(b, b.surfaces.length - 1)).toBeNull();
  });

  it('refuses what isn\'t an IBSP 46 map', () => {
    expect(() => readBsp(new Uint8Array(8))).toThrow('not an IBSP map');
    expect(() => readBsp(withVersion(boxBsp(), 47))).toThrow('version 47: only IBSP 46 maps are read');
    expect(() => readBsp(new Uint8Array(8))).toThrow(BspError);
  });

  it('refuses a map cut short, or one whose records point outside it', () => {
    const bytes = boxBsp();
    expect(() => readBsp(bytes.slice(0, 100))).toThrow('the map is 100 bytes: too short for its lump directory');
    expect(() => readBsp(bytes.slice(0, bytes.length - 4))).toThrow(/^the \w+ lump runs past the end of the map/);

    const b = readBsp(bytes);
    b.surfaces[0]!.vertexCount = b.vertices.length + 1;
    expect(() => readBsp(writeBsp(b))).toThrow(/^surface 0's vertices run past the map's \d+$/);

    const c = readBsp(bytes);
    c.indexes[c.surfaces[0]!.firstIndex] = c.surfaces[0]!.vertexCount;
    expect(() => surfaceTriangles(c, 0)).toThrow(`surface 0 has index ${c.surfaces[0]!.vertexCount}, outside its ${c.surfaces[0]!.vertexCount} vertices`);
  });

  /** The box map read, changed by `change`, written and read again (or tessellated, for what surfaceTriangles checks). */
  const refusals: { what: string; change: (b: Bsp) => void; tessellate?: number; message: string | RegExp }[] = [
    { what: 'a surface\'s shader out of range', change: b => (b.surfaces[0]!.shader = b.shaders.length), message: /^surface 0's shader (\d+) isn't among the map's \1$/ },
    { what: 'a surface\'s vertices out of range', change: b => (b.surfaces[0]!.vertexCount = b.vertices.length + 1), message: /^surface 0's vertices run past the map's \d+$/ },
    { what: 'a surface\'s indexes out of range', change: b => (b.surfaces[0]!.firstIndex = b.indexes.length - 3), message: /^surface 0's indexes run past the map's \d+$/ },
    { what: 'an index count that isn\'t whole triangles', change: b => (b.surfaces[0]!.indexCount = 5), message: 'surface 0\'s index count 5 isn\'t a multiple of 3' },
    { what: 'a lightmap past the map\'s', change: b => (b.surfaces[0]!.lightmap = 1), message: 'surface 0\'s lightmap 1 isn\'t among the map\'s 1' },
    { what: 'a lightmap below the "none" values', change: b => (b.surfaces[0]!.lightmap = -4), message: 'surface 0\'s lightmap -4 isn\'t among the map\'s 1' },
    { what: 'a model\'s surfaces out of range', change: b => (b.models[1]!.surfaceCount = b.surfaces.length), message: /^model 1's surfaces run past the map's \d+$/ },
    { what: 'an unknown surface type', change: b => (b.surfaces[0]!.type = 7), tessellate: 0, message: 'surface 0 is of type 7, which isn\'t a polygon, patch, mesh or flare' },
    {
      what: 'a patch whose vertex count doesn\'t match its size',
      change: b => (b.surfaces.find(s => s.type === SURFACE.PATCH)!.patch = [3, 3]),
      tessellate: -1,
      message: 'a 3×3 patch has 15 control points, not 9',
    },
  ];
  it.each(refusals)('refuses $what', ({ change, tessellate, message }) => {
    const b = readBsp(boxBsp());
    change(b);
    if (tessellate === undefined) {
      expect(() => readBsp(writeBsp(b))).toThrow(BspError);
      expect(() => readBsp(writeBsp(b))).toThrow(message);
    } else {
      const c = readBsp(writeBsp(b));
      const surface = tessellate >= 0 ? tessellate : c.surfaces.findIndex(s => s.type === SURFACE.PATCH);
      expect(() => surfaceTriangles(c, surface)).toThrow(message);
    }
  });

  it('accepts the "none" lightmaps, −1 and the vertex-lit −3 that compilers write', () => {
    for (const lightmap of [-1, -2, -3]) {
      const b = readBsp(boxBsp());
      b.surfaces[0]!.lightmap = lightmap;
      expect(readBsp(writeBsp(b)).surfaces[0]!.lightmap).toBe(lightmap);
    }
  });

  it('refuses a lump that isn\'t a whole number of records', () => {
    const bytes = boxBsp();
    const view = new DataView(bytes.buffer);
    const at = 12 + LUMPS.indexOf('surfaces') * 8;
    view.setInt32(at, view.getInt32(at, true) - 4, true);
    expect(() => readBsp(bytes)).toThrow(/^the surfaces lump is \d+ bytes, not a whole number of 104-byte records$/);
  });

  it('refuses malformed entity text', () => {
    /** The box map with the entity text's first `from` turned into `to` (the same length, so nothing moves). */
    const edited = (from: string, to: string, last = false) => {
      const bytes = boxBsp();
      const length = new DataView(bytes.buffer).getInt32(12, true);
      const text = String.fromCharCode(...bytes.subarray(HEADER_BYTES, HEADER_BYTES + length));
      const at = last ? text.lastIndexOf(from) : text.indexOf(from);
      bytes.set([...to].map(c => c.charCodeAt(0)), HEADER_BYTES + at);
      return bytes;
    };
    expect(() => readBsp(edited('{', 'x'))).toThrow('the entities text has "x" where "{" should be');
    expect(() => readBsp(edited('}', ' ', true))).toThrow('the entities text ends inside an entity');
    expect(() => readBsp(edited('"worldspawn"', ' worldspawn '))).toThrow('the entities text has "\"classname\"" where a quoted key and value or "}" should be');
  });

  it('will not write a shader name too long for its record', () => {
    const b = readBsp(boxBsp());
    b.shaders[0]!.name = `textures/${'x'.repeat(55)}`;
    expect(() => writeBsp(b)).toThrow(`shader textures/${'x'.repeat(55)} is 64 characters: the record holds 63`);
    b.shaders[0]!.name = `textures/${'x'.repeat(54)}`;
    expect(readBsp(writeBsp(b)).shaders[0]!.name).toBe(b.shaders[0]!.name);
  });

  it('writes back what it reads', () => {
    const b = readBsp(boxBsp());
    expect(readBsp(writeBsp(b))).toEqual(b);
  });
});

describe('patches', () => {
  /** One 3×3 piece: flat but for its middle row, which bows up along its middle column. */
  const piece = (bow: number) =>
    [0, 1, 2].flatMap(r => [0, 1, 2].map(c => vertex([c, r, r === 1 && c === 1 ? bow : 0])));

  it('tessellates a piece as a biquadratic Bézier, interpolating the whole vertex', () => {
    const control = piece(4);
    control[8] = { ...control[8]!, uv: [1, 1], colour: [0, 0, 0, 255] };
    const { vertices, triangles } = patchTriangles(control, 3, 3, 2);
    expect(vertices.length).toBe(9);
    expect(triangles.length).toBe(8);
    // the middle of a quadratic is a quarter of each end and half its middle control point: here 4 · ½ · ½
    expect(vertices[4]!.position).toEqual([1, 1, 1]);
    expect(vertices[8]!.uv).toEqual([1, 1]);
    expect(vertices[4]!.uv).toEqual([0.0625, 0.0625]); // the corner's weight is ¼ · ¼
    expect(vertices[4]!.colour).toEqual([239, 239, 239, 255]); // 255 less a sixteenth of it, rounded
  });

  it('winds its triangles as the control grid runs, row k to row k + 1 then along the row', () => {
    const { vertices, triangles } = patchTriangles(piece(0), 3, 3, 1);
    expect(triangles).toEqual([[0, 2, 1], [1, 2, 3]]);
    const [a, b, c] = triangles[0]!.map(i => vertices[i]!.position);
    expect(cross(sub(b!, a!), sub(c!, a!))).toEqual([0, 0, -4]); // clockwise seen from +z, which the control points face
  });

  it('steps 2 control points at a time, so neighbouring pieces share their edge', () => {
    const control = [0, 1, 2].flatMap(r => [0, 1, 2, 3, 4].map(c => vertex([c, r, 0])));
    const { vertices } = patchTriangles(control, 5, 3, 4);
    expect(vertices.length).toBe(2 * 25);
    expect(vertices[4]!.position).toEqual(vertices[25]!.position);
  });

  it('refuses a patch that isn\'t an odd number of control points each way', () => {
    expect(() => patchTriangles(Array.from({ length: 8 }, () => vertex([0, 0, 0])), 4, 2)).toThrow('a patch of 4×2 control points: it needs an odd number, at least 3, each way');
    expect(() => patchTriangles([vertex([0, 0, 0])], 3, 3)).toThrow('a 3×3 patch has 1 control points, not 9');
  });
});

describe('the box map', () => {
  const b = readBsp(boxBsp());

  it('is the box room in map units, its hatch a door that opens by its height less its lip', () => {
    const world = b.models[0]!;
    const across = [world.mins[0], world.maxs[0], world.mins[2], world.maxs[2]].map(v => v * BSP_UNIT);
    expect(across).toEqual([...BOX.room.x, ...BOX.room.z].map(v => expect.closeTo(v, 4)));
    expect(world.maxs[1] * BSP_UNIT).toBeCloseTo(BOX.corridor.y[1], 4);
    expect(world.mins[1] * BSP_UNIT).toBeLessThan(BOX.room.y[0]); // the front wall is a patch bowed out behind the camera
    const hatch = b.models[1]!;
    expect((hatch.maxs[2] - hatch.mins[2]) * BSP_UNIT).toBeCloseTo(BOX.hatch.z[1] - BOX.hatch.z[0], 4);
    expect(b.entities.find(e => e.model === '*1')).toEqual({ classname: 'func_door', model: '*1', angle: '-1', lip: '8' });
    const view = b.entities.find(e => e.targetname === 'view')!;
    expect(view.classname).toBe('info_notnull');
    expect(view.origin!.split(' ').map(v => Number(v) * BSP_UNIT)).toEqual(BOX.camera.position.map(v => expect.closeTo(v, 4)));
    expect(view.angles).toBe('20 90 0');
    expect(b.entities[0]!.classname).toBe('worldspawn');
  });

  it('winds every triangle clockwise seen from the side its normal faces', () => {
    let count = 0;
    b.surfaces.forEach((_, i) => {
      const t = surfaceTriangles(b, i)!;
      for (const tri of t.triangles) {
        const [p, q, r] = tri.map(k => t.vertices[k]!);
        const n = cross(sub(q!.position, p!.position), sub(r!.position, p!.position));
        if (dot(n, n) < 1e-9) continue; // (a patch's grid can pinch)
        expect(dot(n, p!.normal)).toBeLessThan(0);
        count++;
      }
    });
    expect(count).toBeGreaterThan(30);
  });

  it('keeps every model\'s surfaces inside its bounds', () => {
    for (const m of b.models) {
      for (let s = m.firstSurface; s < m.firstSurface + m.surfaceCount; s++) {
        for (const v of surfaceTriangles(b, s)!.vertices) {
          v.position.forEach((x, k) => {
            expect(x).toBeGreaterThanOrEqual(m.mins[k]! - 1e-3);
            expect(x).toBeLessThanOrEqual(m.maxs[k]! + 1e-3);
          });
        }
      }
    }
  });

  it('lights everything from its one lightmap', () => {
    expect(b.lightmaps.length).toBe(1);
    expect(b.surfaces.every(s => s.lightmap === 0)).toBe(true);
  });
});
