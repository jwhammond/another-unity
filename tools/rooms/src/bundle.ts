// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A room bundle: a background plate rendered from a 3D scene, with its camera, per-pixel depth, walkable floor and door
 * frames. No Node imports: the editor reads bundles in the browser.
 *
 * Coordinates are plate pixels, (0, 0) at the top-left corner and pixel centres at +0.5. The world is metres with z up,
 * and a camera looks along −back.
 */
import type { SceneCamera } from '@another-unity/engine';
import { decodeU16, pngInfo } from '@another-unity/engine/view/grey16';
import { METERS_PER_PIXEL } from '@another-unity/lift/projection';
import { z } from 'zod';

export type Vec3 = [number, number, number];

export interface BundleCamera {
  position: Vec3;
  right: Vec3;
  up: Vec3;
  back: Vec3;
  /** Vertical field of view, degrees. */
  yfov: number;
  /** The plate's size in pixels. */
  size: [number, number];
  /** depth.u16 holds camera depth · 65535 / far. */
  depth: { far: number };
}

export interface BundleFloor {
  /** World z, metres. */
  height: number;
  /** Plate px. */
  polygons: { x: number; y: number }[][];
}

export interface BundleDoor {
  id: string;
  /** Plate px: x, y, w, h. */
  rect: [number, number, number, number];
  frames: number;
}

export interface BundleMeta {
  format: 'another-unity.room';
  version: 1;
  source: 'blend' | 'bsp';
  /** The camera the plate was rendered from. */
  camera: string;
  look: 'plain' | 'afu';
  doors: BundleDoor[];
}

export interface RoomBundle {
  meta: BundleMeta;
  camera: BundleCamera;
  floor: BundleFloor;
  /** plate.png's bytes. */
  plate: Uint8Array;
  plateSize: { width: number; height: number };
  /** One value per plate pixel, rows from the top. */
  depth: Uint16Array;
  /** Each door's frames as PNG bytes, from doors/<id>/1.png on. */
  doors: { door: BundleDoor; frames: Uint8Array[] }[];
}

export const BUNDLE_FILES = { meta: 'meta.json', camera: 'camera.json', floor: 'floor.json', plate: 'plate.png', depth: 'depth.u16' } as const;
const FORMAT = 'another-unity.room';
const VERSION = 1;

/** Frame n (from 1) of a door. */
export const doorFrameFile = (id: string, n: number) => `doors/${id}/${n}.png`;

export const DOOR_ID = /^[a-z][a-z0-9_]*$/;
/** A door frame's file name in its door's directory. */
const FRAME_FILE = /^\d+\.png$/;

/** A camera may be rolled this much (degrees) and still be taken as level across. */
const MAX_ROLL = 0.5;
/** How far from unit length and right angles a camera's axes may be. */
const AXIS_TOLERANCE = 1e-3;
/** The row of the 640×480 scene picture its principal point is on. */
const SCENE_MIDDLE = 240;

export class BundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BundleError';
  }
}

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const count = z.number().int().nonnegative();
const length = z.number().int().positive();

export const bundleMetaSchema = z.object({
  format: z.literal(FORMAT),
  // (parseBundle refuses a newer version before this, so its message is the one an author sees)
  version: z.number().int().refine((v): v is typeof VERSION => v === VERSION, `this reads version ${VERSION}`),
  source: z.enum(['blend', 'bsp']),
  camera: z.string(),
  look: z.enum(['plain', 'afu']),
  doors: z.array(z.object({ id: z.string(), rect: z.tuple([count, count, length, length]), frames: count })),
});

export const bundleCameraSchema = z.object({
  position: vec3,
  right: vec3,
  up: vec3,
  back: vec3,
  yfov: z.number().gt(0).lt(180),
  size: z.tuple([length, length]),
  depth: z.object({ far: z.number().positive() }),
}).refine(c => orthonormal(c.right, c.up, c.back), 'right, up and back are not unit length, at right angles, with right × up = back');

export const bundleFloorSchema = z.object({
  height: finite,
  polygons: z.array(z.array(z.object({ x: finite, y: finite })).min(3)),
});

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const degrees = (radians: number) => (radians * 180) / Math.PI;
const radians = (deg: number) => (deg * Math.PI) / 180;

function orthonormal(right: Vec3, up: Vec3, back: Vec3): boolean {
  const near = (v: number, want: number) => Math.abs(v - want) <= AXIS_TOLERANCE;
  const rxu = cross(right, up);
  return [right, up, back].every(v => near(dot(v, v), 1)) && near(dot(right, up), 0) && rxu.every((v, i) => near(v, back[i]!));
}

/** The plate's focal length in plate pixels. */
const focal = (c: BundleCamera) => c.size[1] / 2 / Math.tan(radians(c.yfov) / 2);

/** The world direction through plate point (x, y), scaled so its component along −back is 1: position + ray · cameraDepth is the surface point. */
export function pixelRay(c: BundleCamera, x: number, y: number): Vec3 {
  const f = focal(c);
  const u = (x - c.size[0] / 2) / f;
  const v = (y - c.size[1] / 2) / f;
  return [0, 1, 2].map(i => -c.back[i]! + u * c.right[i]! - v * c.up[i]!) as Vec3;
}

/** Where a world point is on the plate, in plate px; null for a point level with or behind the camera. */
export function projectPoint(c: BundleCamera, p: Vec3): { x: number; y: number } | null {
  const d: Vec3 = [p[0] - c.position[0], p[1] - c.position[1], p[2] - c.position[2]];
  const ahead = -dot(d, c.back);
  if (ahead <= 0) return null;
  const f = focal(c);
  return { x: c.size[0] / 2 + (f * dot(d, c.right)) / ahead, y: c.size[1] / 2 - (f * dot(d, c.up)) / ahead };
}

/**
 * The camera depth in metres at the whole plate pixel holding (x, y), clamped to the plate. This is the bundle's own
 * reader, for tracing the floor and for tests; a scene's depth is imported only through the editor's importDepth.
 */
export function depthMetres(b: Pick<RoomBundle, 'camera' | 'depth'>, x: number, y: number): number {
  const [w, h] = b.camera.size;
  const col = Math.min(w - 1, Math.max(0, Math.floor(x)));
  const row = Math.min(h - 1, Math.max(0, Math.floor(y)));
  return (b.depth[row * w + col]! * b.camera.depth.far) / 65535;
}

/** The camera as the engine has a scene's: its focal length in 640×480 pixels and its pitch. Refuses a rolled camera. */
export function sceneCamera(c: BundleCamera): SceneCamera {
  // right.z = sin(roll)·cos(pitch) and up.z = cos(roll)·cos(pitch), whatever the pitch
  const roll = degrees(Math.atan2(c.right[2], c.up[2]));
  if (Math.abs(roll) > MAX_ROLL) throw new BundleError(`the camera is rolled (${roll.toFixed(1)}°): render from a camera with no roll`);
  return { focalPx: SCENE_MIDDLE / Math.tan(radians(c.yfov) / 2), pitch: degrees(Math.asin(Math.min(1, Math.max(-1, c.back[2])))) };
}

/** The row of the scene picture the horizon is on. */
export function horizonRow(sc: SceneCamera): number {
  return SCENE_MIDDLE - sc.focalPx * Math.tan(radians(sc.pitch));
}

/** The scale (256 is full size) on scene row y of a floor `height` metres below the camera. */
export function cameraScaleAt(sc: SceneCamera, height: number, y: number): number {
  return (256 * METERS_PER_PIXEL * (y - horizonRow(sc)) * Math.cos(radians(sc.pitch))) / height;
}

/** Reads a bundle's files (paths relative to its directory) and checks that its parts agree. */
export function parseBundle(files: Map<string, Uint8Array>): RoomBundle {
  const meta: BundleMeta = readMeta(files);
  const camera: BundleCamera = readJson(files, BUNDLE_FILES.camera, bundleCameraSchema);
  sceneCamera(camera);
  const floor: BundleFloor = readJson(files, BUNDLE_FILES.floor, bundleFloorSchema);

  const plate = need(files, BUNDLE_FILES.plate);
  const plateSize = sizeOf(BUNDLE_FILES.plate, plate);
  const { width, height } = plateSize;
  if (camera.size[0] !== width || camera.size[1] !== height) {
    throw new BundleError(`${BUNDLE_FILES.camera} says ${camera.size[0]}×${camera.size[1]}, the plate is ${width}×${height}`);
  }
  const depth = within(BUNDLE_FILES.depth, () => decodeU16(need(files, BUNDLE_FILES.depth), width, height));

  const seen = new Set<string>();
  const doors = meta.doors.map(door => {
    const { id, rect: [x, y, w, h], frames } = door;
    if (!DOOR_ID.test(id)) throw new BundleError(`door id "${id}": a letter, then a-z, 0-9 and '_'`);
    if (seen.has(id)) throw new BundleError(`door ${id} is listed twice`);
    seen.add(id);
    if (x + w > width || y + h > height) throw new BundleError(`door ${id} runs off the ${width}×${height} plate`);
    const dir = `doors/${id}/`;
    // (only frame files count, so a stray .DS_Store doesn't)
    const have = [...files.keys()].filter(f => f.startsWith(dir) && FRAME_FILE.test(f.slice(dir.length))).length;
    if (have !== frames) throw new BundleError(`door ${id} says ${frames} frames; ${dir} has ${have}`);
    return {
      door,
      frames: Array.from({ length: frames }, (_, i) => {
        const file = doorFrameFile(id, i + 1);
        const bytes = need(files, file);
        const size = sizeOf(file, bytes);
        if (size.width !== w || size.height !== h) throw new BundleError(`${file} is ${size.width}×${size.height}, the door is ${w}×${h}`);
        return bytes;
      }),
    };
  });

  return { meta, camera, floor, plate, plateSize, depth, doors };
}

function readMeta(files: Map<string, Uint8Array>): BundleMeta {
  const file = BUNDLE_FILES.meta;
  const raw = json(file, need(files, file));
  if (typeof raw !== 'object' || raw === null || (raw as { format?: unknown }).format !== FORMAT) throw new BundleError(`${file}: not a room bundle`);
  const { version } = raw as { version?: unknown };
  if (typeof version === 'number' && version > VERSION) throw new BundleError(`${file}: version ${version} is newer than this reads (${VERSION})`);
  return checked(file, raw, bundleMetaSchema);
}

function readJson<T>(files: Map<string, Uint8Array>, file: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  return checked(file, json(file, need(files, file)), schema);
}

function checked<T>(file: string, raw: unknown, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new BundleError(`${file}: ${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`);
}

function need(files: Map<string, Uint8Array>, file: string): Uint8Array {
  const bytes = files.get(file);
  if (!bytes) throw new BundleError(`${file} is missing`);
  return bytes;
}

function json(file: string, bytes: Uint8Array): unknown {
  return within(file, () => JSON.parse(new TextDecoder().decode(bytes)) as unknown);
}

function sizeOf(file: string, png: Uint8Array): { width: number; height: number } {
  const { width, height } = within(file, () => pngInfo(png));
  return { width, height };
}

/** Runs read, putting the file's name before what it throws. */
function within<T>(file: string, read: () => T): T {
  try {
    return read();
  } catch (e) {
    throw new BundleError(`${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
