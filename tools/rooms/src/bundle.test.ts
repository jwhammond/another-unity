// SPDX-License-Identifier: GPL-3.0-or-later
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { cameraScaleAt, depthMetres, horizonRow, parseBundle, pixelRay, projectPoint, sceneCamera, type BundleCamera, type BundleMeta, type Vec3 } from './bundle';

const s20 = Math.sin((20 * Math.PI) / 180);
const c20 = Math.cos((20 * Math.PI) / 180);
/** 1.6 m up, looking along +y and 20° down. */
const CAM: BundleCamera = { position: [0, 0, 1.6], right: [1, 0, 0], up: [0, s20, c20], back: [0, -c20, s20], yfov: 50, size: [640, 480], depth: { far: 80 } };

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const neg = (a: Vec3) => scale(a, -1);

/** The camera turned about its view axis by `deg`. */
function rolled(c: BundleCamera, deg: number): BundleCamera {
  const r = (deg * Math.PI) / 180;
  return { ...c, right: add(scale(c.right, Math.cos(r)), scale(c.up, Math.sin(r))), up: add(scale(c.right, -Math.sin(r)), scale(c.up, Math.cos(r))) };
}

/** How many pixels apart two floor points a metre apart across the view are, at the floor seen on row y of the middle column. */
function spanAcrossAt(c: BundleCamera, y: number): number {
  const ray = pixelRay(c, c.size[0] / 2, y);
  const onFloor = add(c.position, scale(ray, -c.position[2] / ray[2]));
  const a = projectPoint(c, add(onFloor, scale(c.right, -0.5)))!;
  const b = projectPoint(c, add(onFloor, scale(c.right, 0.5)))!;
  return b.x - a.x;
}

const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const META: BundleMeta = { format: 'another-unity.room', version: 1, source: 'blend', camera: 'Camera', look: 'plain', doors: [] };
const meta = (over: Record<string, unknown>) => json({ ...META, ...over });
const cam = (over: Record<string, unknown>) => json({ ...CAM, size: [4, 3], ...over });
function png(width: number, height: number): Uint8Array {
  const p = new PNG({ width, height });
  p.data.fill(128);
  return new Uint8Array(PNG.sync.write(p));
}
/** A 4×3 bundle, its depth `depthValue` everywhere; a file given as undefined is left out. */
function bundle(over: { depthValue?: number; [file: string]: Uint8Array | number | undefined } = {}): Map<string, Uint8Array> {
  const depth = new Uint8Array(4 * 3 * 2);
  const dv = new DataView(depth.buffer);
  for (let i = 0; i < 12; i++) dv.setUint16(2 * i, Math.round(over.depthValue ?? 65535), true);
  const files: Record<string, Uint8Array | number | undefined> = {
    'meta.json': json(META),
    'camera.json': cam({}),
    'floor.json': json({ height: 0, polygons: [] }),
    'plate.png': png(4, 3),
    'depth.u16': depth,
    ...over,
  };
  return new Map(Object.entries(files).filter((e): e is [string, Uint8Array] => e[1] instanceof Uint8Array));
}

describe('the camera in scene terms', () => {
  it('turns a camera with no roll into the scene\'s focal length, pitch and horizon', () => {
    expect(sceneCamera(CAM)).toEqual({ focalPx: expect.closeTo(514.682, 3), pitch: expect.closeTo(20, 6) });
    expect(horizonRow(sceneCamera(CAM))).toBeCloseTo(52.671, 3);
  });

  it('gives the scale the camera sees: a metre across the floor spans scale/256 · 80 pixels', () => {
    const sc = sceneCamera(CAM);
    expect(cameraScaleAt(sc, 1.6, 300)).toBeCloseTo(464.83, 2);
    // (independently: two floor points a metre apart across, at the floor distance seen on row 300, through projectPoint at 640×480)
    expect(spanAcrossAt(CAM, 300) * 256 * 0.0125).toBeCloseTo(464.83, 1);
  });

  it('refuses a rolled camera, naming the roll', () => { // Review Focus 1
    expect(() => sceneCamera(rolled(CAM, 3))).toThrow(/rolled \(3(\.0)?°\)/);
    expect(() => sceneCamera(rolled(CAM, 0.4))).not.toThrow();
  });
});

describe('the bundle', () => {
  it('reads a bundle and checks its parts agree', () => {
    expect(parseBundle(bundle()).plateSize).toEqual({ width: 4, height: 3 });
    expect(() => parseBundle(bundle({ 'depth.u16': new Uint8Array(10) }))).toThrow('depth.u16: the raw depth is 10 bytes: 4×3 needs 24');
    expect(() => parseBundle(bundle({ 'camera.json': cam({ size: [8, 6] }) }))).toThrow('camera.json says 8×6, the plate is 4×3');
    expect(() => parseBundle(bundle({ 'plate.png': undefined }))).toThrow('plate.png is missing');
    expect(() => parseBundle(bundle({ 'meta.json': meta({ version: 2 }) }))).toThrow('meta.json: version 2 is newer than this reads (1)');
    expect(() => parseBundle(bundle({ 'meta.json': meta({ doors: [{ id: 'hatch', rect: [0, 0, 2, 2], frames: 2 }] }), 'doors/hatch/1.png': png(2, 2) }))).toThrow('door hatch says 2 frames; doors/hatch/ has 1');
    expect(() => parseBundle(bundle({ 'meta.json': meta({ doors: [{ id: 'Big Door', rect: [0, 0, 2, 2], frames: 0 }] }) }))).toThrow(/door id "Big Door"/);
  });

  it('says what else is wrong with a bundle', () => {
    expect(() => parseBundle(bundle({ 'meta.json': meta({ format: 'something.else' }) }))).toThrow('meta.json: not a room bundle');
    expect(() => parseBundle(bundle({ 'meta.json': meta({ look: 'shiny' }) }))).toThrow(/^meta\.json: look: /);
    expect(() => parseBundle(bundle({ 'camera.json': cam({ right: [1, 0, 0.3] }) }))).toThrow(/^camera\.json: /);
    expect(() => parseBundle(bundle({ 'camera.json': cam({ ...rolled(CAM, 3), size: [4, 3] }) }))).toThrow('the camera is rolled (3.0°): render from a camera with no roll');
    const door = (rect: number[]) => meta({ doors: [{ id: 'hatch', rect, frames: 1 }] });
    expect(() => parseBundle(bundle({ 'meta.json': door([0, 0, 2, 2]), 'doors/hatch/1.png': png(2, 1) }))).toThrow('doors/hatch/1.png is 2×1, the door is 2×2');
    expect(() => parseBundle(bundle({ 'meta.json': door([3, 0, 2, 2]), 'doors/hatch/1.png': png(2, 2) }))).toThrow('door hatch runs off the 4×3 plate');
    const twice = meta({ doors: [{ id: 'hatch', rect: [0, 0, 2, 2], frames: 1 }, { id: 'hatch', rect: [1, 1, 2, 2], frames: 1 }] });
    expect(() => parseBundle(bundle({ 'meta.json': twice, 'doors/hatch/1.png': png(2, 2) }))).toThrow('door hatch is listed twice');
  });

  it('needs three points to a floor polygon', () => {
    const floor = (points: { x: number; y: number }[]) => json({ height: 0, polygons: [points] });
    expect(() => parseBundle(bundle({ 'floor.json': floor([{ x: 0, y: 0 }, { x: 3, y: 2 }]) }))).toThrow(/^floor\.json: polygons\.0: /);
    const triangle = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 1, y: 2 }];
    expect(parseBundle(bundle({ 'floor.json': floor(triangle) })).floor).toEqual({ height: 0, polygons: [triangle] });
  });

  it('keeps the door frames in order', () => {
    const b = parseBundle(bundle({ 'meta.json': meta({ doors: [{ id: 'hatch', rect: [1, 1, 2, 2], frames: 2 }] }), 'doors/hatch/1.png': png(2, 2), 'doors/hatch/2.png': png(2, 2) }));
    expect(b.doors.map(d => [d.door.id, d.frames.length])).toEqual([['hatch', 2]]);
  });

  it('counts only the frame files in a door\'s directory', () => {
    const b = parseBundle(bundle({ 'meta.json': meta({ doors: [{ id: 'hatch', rect: [1, 1, 2, 2], frames: 1 }] }), 'doors/hatch/1.png': png(2, 2), 'doors/hatch/.DS_Store': new Uint8Array(4) }));
    expect(b.doors[0]!.frames).toHaveLength(1);
  });

  it('reads depth in metres and casts rays a camera depth long', () => {
    const b = parseBundle(bundle({ depthValue: 65535 / 8 })); // 10 m everywhere at far 80
    expect(depthMetres(b, 1, 1)).toBeCloseTo(10, 3);
    const r = pixelRay(b.camera, 2, 1.5); // the plate's centre
    expect(dot(r, neg(b.camera.back))).toBeCloseTo(1, 9);
    expect(projectPoint(b.camera, add(b.camera.position, scale(r, 10)))).toEqual({ x: expect.closeTo(2, 6), y: expect.closeTo(1.5, 6) });
  });

  it('projects a point back to the pixel its ray came from, and nothing behind the camera', () => {
    const r = pixelRay(CAM, 100.5, 400.5);
    expect(dot(r, neg(CAM.back))).toBeCloseTo(1, 9);
    expect(projectPoint(CAM, add(CAM.position, scale(r, 3)))).toEqual({ x: expect.closeTo(100.5, 6), y: expect.closeTo(400.5, 6) });
    expect(projectPoint(CAM, add(CAM.position, CAM.back))).toBeNull();
  });
});
