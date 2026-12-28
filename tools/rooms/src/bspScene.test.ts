// SPDX-License-Identifier: GPL-3.0-or-later
import { decodePng, encodePng } from '@another-unity/characters/pack';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BSP_UNIT, readBsp, SURFACE, type Bsp } from './bsp';
import { assetFinder, bspCamera, bspDoors, exportBspScene, SHOWN_CLASSES } from './bspScene';
import type { Vec3 } from './bundle';
import { BOX } from './fixture';
import { BOX_SHADERS, boxBsp } from './testing/writeBsp';

/** The map with `key` set to `value` on the entity named `name`. */
function withEntityKey(bytes: Uint8Array, name: string, key: string, value: string): Bsp {
  const b = readBsp(bytes);
  b.entities.find(e => e.targetname === name)![key] = value;
  return b;
}

/** The box map with the hatch's func_door changed. */
function withDoor(change: (door: Record<string, string>) => void): Bsp {
  const b = readBsp(boxBsp());
  change(b.entities.find(e => e.classname === 'func_door')!);
  return b;
}

interface Scene {
  unit: number;
  overbright: number;
  camera: unknown;
  doors: unknown[];
  lightmaps: string[];
  materials: { base: string; mode: string; lit: boolean; glows: string[]; lightmap: number | null }[];
  meshes: { material: number; model: number; vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number }[];
  buffers: Record<'position' | 'uv' | 'lightmapUv' | 'colour' | 'index', [number, number]>;
}

/** Every buffer is 4-byte numbers: float32, or uint32 for the indexes. */
const bufferBytes = (buffers: Scene['buffers']) => Object.values(buffers).reduce((n, [, count]) => n + 4 * count, 0);

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'au-rooms-test-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The box map's textures: each shader a 2×2 PNG of its flat colour. */
let ASSETS = '';
beforeAll(() => {
  ASSETS = tmp();
  for (const [name, [r, g, b]] of Object.entries(BOX_SHADERS)) {
    const file = join(ASSETS, `${name}.png`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, encodePng({ width: 2, height: 2, data: new Uint8Array(Array.from({ length: 4 }, () => [r, g, b, 255]).flat()) }));
  }
});

/** The scene exportBspScene writes for `b`, and its geometry read back. */
function exported(b: Bsp, assets = ASSETS) {
  const out = join(tmp(), 'work');
  const { warnings } = exportBspScene(b, { assets, unit: BSP_UNIT, out, camera: 'view' });
  const scene = JSON.parse(readFileSync(join(out, 'scene.json'), 'utf8')) as Scene;
  const bin = readFileSync(join(out, 'geometry.bin'));
  const floats = (name: Exclude<keyof Scene['buffers'], 'index'>) => {
    const [at, count] = scene.buffers[name];
    return new Float32Array(bin.buffer.slice(bin.byteOffset + at, bin.byteOffset + at + 4 * count));
  };
  const [at, count] = scene.buffers.index;
  const index = new Uint32Array(bin.buffer.slice(bin.byteOffset + at, bin.byteOffset + at + 4 * count));
  return { out, scene, warnings, position: floats('position'), uv: floats('uv'), lightmapUv: floats('lightmapUv'), colour: floats('colour'), index };
}

describe('the camera entity', () => {
  it('finds the camera entity, and refuses a rolled one or a missing one', () => {
    expect(bspCamera(readBsp(boxBsp()), 'view', BSP_UNIT)).toEqual({ name: 'view', position: [0, 0.4, 1.6].map(v => expect.closeTo(v, 4)), yaw: 90, pitch: 20, yfov: 50 });
    expect(() => bspCamera(withEntityKey(boxBsp(), 'view', 'angles', '20 90 5'), 'view', BSP_UNIT)).toThrow('camera view is rolled (5°)');
    expect(() => bspCamera(readBsp(boxBsp()), 'nope', BSP_UNIT)).toThrow('no entity named nope to render from (named: view)');
  });

  it('takes a lone angle as the yaw, and reads its vertical field of view', () => {
    const b = withEntityKey(boxBsp(), 'view', 'angle', '180');
    delete b.entities.find(e => e.targetname === 'view')!.angles;
    b.entities.find(e => e.targetname === 'view')!.fov = '60';
    expect(bspCamera(b, 'view', BSP_UNIT)).toMatchObject({ yaw: 180, pitch: 0, yfov: 60 });
    expect(bspCamera(withEntityKey(boxBsp(), 'view', 'angles', '20 90 0.4'), 'view', BSP_UNIT).yaw).toBe(90); // within half a degree of level
  });

  it('refuses a camera it can\'t place or aim', () => {
    expect(() => bspCamera(withEntityKey(boxBsp(), 'view', 'origin', '1 2'), 'view', BSP_UNIT)).toThrow('camera view\'s origin "1 2" isn\'t 3 numbers');
    expect(() => bspCamera(withEntityKey(boxBsp(), 'view', 'angles', 'up'), 'view', BSP_UNIT)).toThrow('camera view\'s angles "up" isn\'t 3 numbers');
    expect(() => bspCamera(withEntityKey(boxBsp(), 'view', 'fov', '180'), 'view', BSP_UNIT)).toThrow('camera view\'s fov "180" isn\'t a field of view between 0 and 180°');
    const twice = readBsp(boxBsp());
    twice.entities.push({ classname: 'info_notnull', targetname: 'view', origin: '0 0 0' });
    expect(() => bspCamera(twice, 'view', BSP_UNIT)).toThrow('2 entities are named view: name the camera uniquely');
  });
});

describe('doors', () => {
  it('opens a door along its angle by its extent less its lip', () => {
    expect(bspDoors(readBsp(boxBsp()), BSP_UNIT)).toEqual([{ id: 'door1', models: [1], moves: [[0, 0, expect.closeTo(2.1 - 8 * BSP_UNIT, 4)]] }]);
  });

  it('moves down at angle −2, and along its yaw otherwise, by the extent that way; the lip is 8 unless set', () => {
    const hatch = readBsp(boxBsp()).models[1]!;
    const width = (hatch.maxs[0] - hatch.mins[0]) * BSP_UNIT;
    expect(bspDoors(withDoor(d => (d.angle = '-2')), BSP_UNIT)[0]!.moves[0]).toEqual([0, 0, expect.closeTo(-(2.1 - 8 * BSP_UNIT), 4)]);
    expect(bspDoors(withDoor(d => (d.angle = '180')), BSP_UNIT)[0]!.moves[0]).toEqual([expect.closeTo(-(width - 8 * BSP_UNIT), 4), 0, 0]);
    expect(bspDoors(withDoor(d => delete d.lip), BSP_UNIT)[0]!.moves[0]![2]).toBeCloseTo(2.1 - 8 * BSP_UNIT, 4);
    expect(bspDoors(withDoor(d => (d.lip = '0')), BSP_UNIT)[0]!.moves[0]![2]).toBeCloseTo(2.1, 4);
    expect(bspDoors(withDoor(d => delete d.angle), BSP_UNIT)[0]!.moves[0]).toEqual([expect.closeTo(width - 8 * BSP_UNIT, 4), 0, 0]); // yaw 0: along +x
  });

  it('takes its direction from angles, as Quake 3 does: (0 −1 0) up, (0 −2 0) down, else the forward vector of pitch and yaw', () => {
    const hatch = readBsp(boxBsp()).models[1]!;
    const [width, depth, height] = [0, 1, 2].map(k => (hatch.maxs[k]! - hatch.mins[k]!) * BSP_UNIT) as Vec3;
    const lip = 8 * BSP_UNIT;
    const angles = (value: string) => bspDoors(withDoor(d => {
      delete d.angle;
      d.angles = value;
    }), BSP_UNIT)[0]!.moves[0];
    expect(angles('0 90 0')).toEqual([0, expect.closeTo(depth - lip, 4), 0]);
    expect(angles('0 -1 0')).toEqual([0, 0, expect.closeTo(height - lip, 4)]);
    expect(angles('0 -2 0')).toEqual([0, 0, expect.closeTo(-(height - lip), 4)]);
    // pitched 30° down along +x: forward is (cos 30°, 0, −sin 30°), and the extent that way counts both sizes
    const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    const travel = c * width + s * height - lip;
    expect(angles('30 0 0')).toEqual([expect.closeTo(c * travel, 4), 0, expect.closeTo(-s * travel, 4)]);
    expect(() => angles('0 90')).toThrow('the func_door on *1 has angles "0 90", which isn\'t 3 numbers');
  });

  it('groups a team\'s doors as one, named by its first model, each model moving its own way', () => {
    const b = withDoor(d => {
      d.team = 'pair';
      d.angle = '0';
    });
    const hatch = b.models[1]!;
    const width = (hatch.maxs[0] - hatch.mins[0]) * BSP_UNIT;
    b.models.push({ ...hatch }, { ...hatch });
    b.entities.push({ classname: 'func_door', model: '*3', angle: '180', team: 'pair' }, { classname: 'func_door', model: '*2', angle: '90' });
    const warnings: string[] = [];
    const doors = bspDoors(b, BSP_UNIT, warnings);
    expect(doors.map(d => [d.id, d.models])).toEqual([['door1', [1, 3]], ['door2', [2]]]);
    // the pair slides apart, as it does in the game
    expect(doors[0]!.moves).toEqual([
      [expect.closeTo(width - 8 * BSP_UNIT, 4), 0, 0],
      [expect.closeTo(-(width - 8 * BSP_UNIT), 4), 0, 0],
    ]);
    const depth = (hatch.maxs[1] - hatch.mins[1]) * BSP_UNIT;
    expect(doors[1]!.moves).toEqual([[0, expect.closeTo(depth - 8 * BSP_UNIT, 4), 0]]); // yaw 90: along +y
    expect(warnings).toEqual([]);
  });

  it('warns about a door that starts open, which it doesn\'t support', () => {
    const warnings: string[] = [];
    bspDoors(withDoor(d => (d.spawnflags = '5')), BSP_UNIT, warnings);
    expect(warnings).toEqual(['door1: *1 starts open (spawnflags 1), which isn\'t supported: it is rendered as if it started shut']);
    const none: string[] = [];
    bspDoors(withDoor(d => (d.spawnflags = '4')), BSP_UNIT, none);
    expect(none).toEqual([]);
    expect(exported(withDoor(d => (d.spawnflags = '1'))).warnings).toEqual(['door1: *1 starts open (spawnflags 1), which isn\'t supported: it is rendered as if it started shut']);
  });

  it('skips a func_door with no brush model, and refuses one naming a model the map hasn\'t or with a bad number', () => {
    const b = readBsp(boxBsp());
    b.entities.push({ classname: 'func_door', model: 'models/thing.md3' });
    expect(bspDoors(b, BSP_UNIT).map(d => d.id)).toEqual(['door1']);
    expect(() => bspDoors(withDoor(d => (d.model = '*9')), BSP_UNIT)).toThrow('a func_door names model *9, but the map has 2');
    expect(() => bspDoors(withDoor(d => (d.lip = 'wide')), BSP_UNIT)).toThrow('the func_door on *1 has lip "wide", which isn\'t a number');
    expect(() => bspDoors(withDoor(d => (d.angle = '')), BSP_UNIT)).toThrow('the func_door on *1 has angle "", which isn\'t a number');
  });
});

describe('the scene handed to Blender', () => {
  it('writes the map for Blender: meshes by material, the lightmaps as PNG files, the buffers their counts long', () => {
    const out = tmp();
    exportBspScene(readBsp(boxBsp()), { assets: ASSETS, unit: BSP_UNIT, out, camera: 'view' });
    const scene = JSON.parse(readFileSync(join(out, 'scene.json'), 'utf8'));
    expect(scene.meshes.some((m: { model: number }) => m.model === 1)).toBe(true);
    expect(decodePng(readFileSync(join(out, scene.lightmaps[0]))).width).toBe(128);
    expect(statSync(join(out, 'geometry.bin')).size).toBe(bufferBytes(scene.buffers));
  });

  it('gives one material per shader and lightmap, and one mesh per model and material, laid end to end', () => {
    const { scene, warnings } = exported(readBsp(boxBsp()));
    expect(warnings).toEqual([]);
    expect(scene).toMatchObject({ unit: BSP_UNIT, overbright: 2, lightmaps: ['lightmaps/lm0.png'], doors: [{ id: 'door1', models: [1] }] });
    expect(scene.camera).toMatchObject({ name: 'view', yaw: 90 });
    expect(scene.materials.length).toBe(Object.keys(BOX_SHADERS).length);
    expect(scene.materials.find(m => m.base.endsWith('textures/box/hatch.png'))).toEqual({ base: join(ASSETS, 'textures/box/hatch.png'), mode: 'opaque', lit: true, glows: [], lightmap: 0 });
    const hatch = scene.materials.findIndex(m => m.base.endsWith('hatch.png'));
    expect(scene.meshes.filter(m => m.model === 1).map(m => m.material)).toEqual([hatch]);
    let [vertices, indexes] = [0, 0];
    for (const m of scene.meshes) {
      expect([m.vertexOffset, m.indexOffset]).toEqual([vertices, indexes]);
      vertices += m.vertexCount;
      indexes += m.indexCount;
    }
    expect(scene.buffers.position[1]).toBe(3 * vertices);
    expect(scene.buffers.colour[1]).toBe(4 * vertices);
    expect(scene.buffers.index[1]).toBe(indexes);
    const order = ['position', 'uv', 'lightmapUv', 'colour', 'index'] as const;
    order.reduce((at, name) => {
      expect(scene.buffers[name][0]).toBe(at);
      return at + 4 * scene.buffers[name][1];
    }, 0);
  });

  it('writes positions in metres, wound anticlockwise from the front, with uvs whose v runs up', () => {
    const b = readBsp(boxBsp());
    const { scene, position, uv, lightmapUv, colour, index } = exported(b);
    const floor = scene.meshes.find(m => scene.materials[m.material]!.base.endsWith('/floor.png'))!;
    expect(floor.indexCount).toBe(6);
    const corner = (k: number): Vec3 => {
      const v = floor.vertexOffset + index[floor.indexOffset + k]!;
      return [position[3 * v]!, position[3 * v + 1]!, position[3 * v + 2]!];
    };
    const [a, p, q] = [corner(0), corner(1), corner(2)];
    const normalZ = (p[0] - a[0]) * (q[1] - a[1]) - (p[1] - a[1]) * (q[0] - a[0]);
    expect(normalZ).toBeGreaterThan(0); // the floor faces up: anticlockwise seen from above
    const xs = [0, 1, 2, 3].map(k => position[3 * (floor.vertexOffset + k)]!);
    expect(Math.min(...xs)).toBeCloseTo(BOX.room.x[0], 4);
    expect(Math.max(...xs)).toBeCloseTo(BOX.room.x[1], 4);

    const v = floor.vertexOffset;
    const source = b.vertices[b.surfaces.find(s => b.shaders[s.shader]!.name === 'textures/box/floor')!.firstVertex]!;
    expect(uv[2 * v]).toBeCloseTo(source.uv[0], 5);
    expect(uv[2 * v + 1]).toBeCloseTo(1 - source.uv[1], 5);
    expect([lightmapUv[2 * v], lightmapUv[2 * v + 1]]).toEqual([0.5, 0.5]);
    expect([...colour.slice(4 * v, 4 * v + 4)]).toEqual([1, 1, 1, 1]);
  });

  it('writes each lightmap as an RGBA PNG, rows from the top', () => {
    const b = readBsp(boxBsp());
    b.lightmaps[0]!.set([10, 20, 30], 0);
    b.lightmaps[0]!.set([40, 50, 60], (127 * 128 + 127) * 3);
    const { out, scene } = exported(b);
    const lm = decodePng(readFileSync(join(out, scene.lightmaps[0]!)));
    expect([lm.width, lm.height]).toEqual([128, 128]);
    expect([...lm.data.slice(0, 4)]).toEqual([10, 20, 30, 255]);
    expect([...lm.data.slice(-4)]).toEqual([40, 50, 60, 255]);
    expect([...lm.data.slice(4, 8)]).toEqual([128, 128, 128, 255]);
  });

  it('lights a surface with no lightmap by its vertex colours: a material with no lightmap', () => {
    const b = readBsp(boxBsp());
    const hatch = b.surfaces[b.models[1]!.firstSurface]!;
    hatch.lightmap = -3;
    b.vertices[hatch.firstVertex]!.colour = [255, 0, 51, 255];
    const { scene, colour } = exported(b);
    const mesh = scene.meshes.find(m => m.model === 1)!;
    expect(scene.materials[mesh.material]).toMatchObject({ lit: true, lightmap: null });
    expect(scene.materials.filter(m => m.lightmap === null).length).toBe(1);
    const firsts = [0, 1, 2, 3].map(k => [...colour.slice(4 * (mesh.vertexOffset + k), 4 * (mesh.vertexOffset + k) + 4)]);
    expect(firsts).toContainEqual([1, 0, expect.closeTo(0.2, 6), 1]);
  });

  it('draws the world and the brush models a shown class names, each placed at its entity\'s origin', () => {
    expect(SHOWN_CLASSES.has('func_door')).toBe(true);
    expect(SHOWN_CLASSES.has('trigger_multiple')).toBe(false);
    const hidden = exported(withDoor(d => (d.classname = 'trigger_multiple')));
    expect(hidden.scene.meshes.map(m => m.model)).not.toContain(1);
    expect(hidden.scene.doors).toEqual([]);

    const plain = exported(readBsp(boxBsp()));
    const raised = exported(withDoor(d => (d.origin = '0 0 10')));
    const z = (e: ReturnType<typeof exported>) => {
      const m = e.scene.meshes.find(n => n.model === 1)!;
      return e.position[3 * m.vertexOffset + 2]!;
    };
    expect(z(raised) - z(plain)).toBeCloseTo(10 * BSP_UNIT, 5);
  });

  it('warns about a shader whose picture is missing, and leaves its surfaces out', () => {
    const assets = tmp();
    const file = join(assets, 'TEXTURES', 'Box', 'Floor.TGA');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'x');
    const { scene, warnings } = exported(readBsp(boxBsp()), assets);
    expect(scene.materials.map(m => m.base)).toEqual([file]);
    expect(warnings).toContain(`textures/box/hatch: no picture for it under ${assets}, so its 1 surface is left out`);
    expect(warnings).toContain(`textures/box/back: no picture for it under ${assets}, so its 1 surface is left out`);
    expect(warnings.length).toBe(Object.keys(BOX_SHADERS).length - 1);
  });

  it('reads the shader scripts under the assets\' scripts folder', () => {
    const assets = tmp();
    mkdirSync(join(assets, 'scripts'));
    mkdirSync(join(assets, 'textures', 'box'), { recursive: true });
    writeFileSync(join(assets, 'textures', 'box', 'shine.png'), 'x');
    writeFileSync(join(assets, 'scripts', 'box.shader'), 'textures/box/floor\n{\n  { map textures/box/shine  blendFunc add }\n}\ntextures/box/back { surfaceparm nodraw }\n');
    const { scene, warnings } = exported(readBsp(boxBsp()), assets);
    expect(scene.materials).toEqual([{ base: join(assets, 'textures', 'box', 'shine.png'), mode: 'add', lit: false, glows: [], lightmap: null }]);
    expect(warnings.some(w => w.startsWith('textures/box/back'))).toBe(false); // left out on purpose
  });

  /** Assets holding the box floor's picture and the shader script `script`. */
  const scripted = (script: string, pictures = ['textures/box/floor.png']) => {
    const assets = tmp();
    mkdirSync(join(assets, 'scripts'));
    for (const picture of pictures) {
      mkdirSync(dirname(join(assets, picture)), { recursive: true });
      writeFileSync(join(assets, picture), 'x');
    }
    writeFileSync(join(assets, 'scripts', 'box.shader'), script);
    return assets;
  };

  it('gives a shader lit by its vertex colours no lightmap, though its surface has one', () => {
    const assets = scripted('textures/box/floor { { map textures/box/floor  rgbGen vertex } }');
    const b = readBsp(boxBsp());
    expect(b.surfaces.every(s => s.lightmap === 0)).toBe(true);
    const { scene } = exported(b, assets);
    expect(scene.materials).toEqual([{ base: join(assets, 'textures/box/floor.png'), mode: 'opaque', lit: true, glows: [], lightmap: null }]);
  });

  it('says a shader with no picture stage has nothing to draw; leaves out a fog volume and a flare without a word', () => {
    const assets = scripted('textures/box/back { surfaceparm nonsolid }\ntextures/box/left { surfaceparm fog  fogparms ( 1 1 1 ) 64 }\n');
    const b = readBsp(boxBsp());
    const ceiling = b.surfaces.findIndex(s => b.shaders[s.shader]!.name === 'textures/box/ceiling');
    b.surfaces[ceiling]!.type = SURFACE.FLARE;
    const { warnings } = exported(b, assets);
    expect(warnings).toContain('textures/box/back: its shader has nothing to draw, so its 1 surface is left out');
    expect(warnings.filter(w => /^textures\/box\/(left|ceiling):/.test(w))).toEqual([]);
    expect(warnings.length).toBe(Object.keys(BOX_SHADERS).length - 3); // one for each shader but floor (drawn), left and ceiling
  });

  it('warns about a glow whose picture is missing, and draws the shader without it', () => {
    const assets = scripted('textures/box/floor { { map textures/box/floor } { map textures/box/sparkle  blendFunc add } }');
    const { scene, warnings } = exported(readBsp(boxBsp()), assets);
    expect(scene.materials.map(m => m.glows)).toEqual([[]]);
    expect(warnings).toContain(`textures/box/floor: no picture for its glow textures/box/sparkle under ${assets}, so it is left off`);
  });

  it('refuses a map with nothing to draw', () => {
    const assets = tmp();
    expect(() => exportBspScene(readBsp(boxBsp()), { assets, unit: BSP_UNIT, out: join(tmp(), 'work'), camera: 'view' })).toThrow(
      `nothing to draw: none of the map's ${Object.keys(BOX_SHADERS).length} shaders has a picture under ${assets}`,
    );
  });
});

describe('finding a map\'s pictures', () => {
  it('finds a file whatever its case, trying the name, then .tga, .jpg and .png', () => {
    const root = tmp();
    // (each in its own folder: a case-insensitive disk would put textures/ inside Textures/)
    const put = (rel: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), 'x');
      return join(root, rel);
    };
    const tga = put('Textures/Lab/Wall.TGA');
    const jpg = put('env/stone/floor.jpg');
    const both = [put('env/stone/trim.png'), put('env/stone/trim.jpg')];
    const find = assetFinder(root);
    expect(find('textures/lab/wall')).toBe(tga);
    expect(find('/textures/LAB/wall.tga')).toBe(tga);
    expect(find('env/stone/floor.tga')).toBe(jpg); // a script's .tga that was saved as .jpg
    expect(find('env\\stone\\floor')).toBe(jpg);
    expect(find('env/stone/trim')).toBe(both[1]); // .jpg before .png
    expect(find('env/stone/none')).toBeNull();
  });
});
