// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A render made into a bundle's files: the doors measured and cropped, the look applied, the floor traced, and every
 * file's bytes the same on every machine. No Node imports.
 */
import { encodePng, type Rgba } from '@another-unity/characters/pack';
import { BUNDLE_FILES, doorFrameFile, parseBundle, type BundleCamera, type BundleDoor, type BundleFloor, type BundleMeta } from './bundle';
import { cropImage, doorCrop } from './doors';
import { traceFloor, type FloorGrid } from './floor';
import { afuLook } from './look';

/** A room as a renderer leaves it: what the Blender script writes into its work directory, and what renderBox makes. */
export interface RawRender {
  source: 'blend' | 'bsp';
  /** The camera the plate was rendered from. */
  cameraName: string;
  camera: BundleCamera;
  /** With every door shut. */
  plate: Rgba;
  /** camera depth · 65535 / far per plate pixel, rows from the top, with every door fully open. */
  depth: Uint16Array;
  floor: { height: number; grid: FloorGrid };
  /** Each door's frames at full plate size, opening a step a frame, the last fully open. */
  doors: { id: string; frames: Rgba[] }[];
  /** What the renderer left out, each with why: passed on as the build's warnings, first. */
  warnings?: string[];
}

/** Scene pictures are 480 px tall. */
const SCENE_HEIGHT = 480;

/**
 * The bundle's files (paths relative to its directory), and what the build left out. Door crops are measured on the
 * raw frames against the raw plate, then the look is applied to the plate and the full frames, and the frames are
 * cropped from the finished ones. Throws a BundleError if the parts don't agree.
 */
export function buildBundle(raw: RawRender, look: 'plain' | 'afu'): { files: Map<string, Uint8Array>; warnings: string[] } {
  const warnings: string[] = [...(raw.warnings ?? [])];
  const align = Math.max(1, Math.round(raw.plate.height / SCENE_HEIGHT));
  const doors = raw.doors.flatMap(({ id, frames }) => {
    const rect = doorCrop(raw.plate, frames, align);
    if (!rect) warnings.push(`door ${id} never changes in this view: left out`);
    return rect ? [{ id, rect, frames }] : [];
  });

  const finish = look === 'afu' ? afuLook(raw.plate, doors.map(d => d.frames)) : (img: Rgba) => img;
  const plate = finish(raw.plate);
  const doorFrames = doors.map(d => d.frames.map(frame => cropImage(finish(frame), d.rect)));

  const floor: BundleFloor = {
    height: raw.floor.height,
    polygons: traceFloor({ camera: raw.camera, depth: raw.depth, height: raw.floor.height, grid: raw.floor.grid }, warnings),
  };
  const meta: BundleMeta = {
    format: 'another-unity.room',
    version: 1,
    source: raw.source,
    camera: raw.cameraName,
    look,
    doors: doors.map((d): BundleDoor => ({ id: d.id, rect: d.rect, frames: d.frames.length })),
  };
  const { position, right, up, back, yfov, size, depth } = raw.camera;
  // (the camera's fields in a fixed order, whatever order the render gave them in)
  const camera: BundleCamera = { position, right, up, back, yfov, size, depth: { far: depth.far } };

  const files = new Map<string, Uint8Array>([
    [BUNDLE_FILES.meta, jsonBytes(meta)],
    [BUNDLE_FILES.camera, jsonBytes(camera)],
    [BUNDLE_FILES.floor, jsonBytes(floor)],
    [BUNDLE_FILES.plate, encodePng(plate)],
    [BUNDLE_FILES.depth, u16Bytes(raw.depth)],
  ]);
  doors.forEach((d, i) => doorFrames[i]!.forEach((frame, k) => files.set(doorFrameFile(d.id, k + 1), encodePng(frame))));

  parseBundle(files);
  return { files, warnings };
}

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 1) + '\n');

/** The values little-endian, whatever the machine's byte order. */
function u16Bytes(values: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  values.forEach((v, i) => view.setUint16(i * 2, v, true));
  return bytes;
}
