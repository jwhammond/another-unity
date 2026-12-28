// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Importing a scene's depth map (Plan 39), of either kind: rendered (metric) camera depth, a 16-bit grey PNG or a raw .u16 with
 * its .json; or estimated (relative), any picture, fitted on the scene's open floor. The original is copied into the game as the
 * scene's `depth` and the front rows made from it as its `front.png` (frontMap.ts), both named in presentation.yaml's art.rooms; the
 * notes are kept in the room so the front map can be made again when the floor changes.
 */
import type { Projection } from '@another-unity/engine';
import { greyFromFront, type FrontMap } from '@another-unity/engine/view/frontRows';
import { decodeGrey16, decodesAsGrey, decodeU16, encodeGrey16, pngInfo, type Grey16 } from '@another-unity/engine/view/grey16';
import type { DepthNotes } from '@another-unity/lift/room';
import type { SceneDraft } from '../model/scene';
import {
  depthProjection,
  depthSizeProblem,
  fitWarning,
  floorReport,
  frontBasis,
  metricFront,
  metricGrid,
  readDepthSidecar,
  relativeFront,
  relativeGrid,
} from './frontMap';
import type { PresentationEdit } from '../model/presentation';
import { browserIO, extOf, pictureExt, pictureFiles, type PictureIO } from './importPicture';

export type DepthKind = 'metric' | 'relative';

export interface DepthIO extends PictureIO {
  /** The file's bytes. */
  bytes(file: Blob): Promise<Uint8Array>;
  /** The picture as the browser decodes it, its red channel × 257 (a grey picture's value, 8 bits widened to 16). */
  pixels(file: Blob): Promise<Grey16>;
}

/** Reads the files and decodes pictures in the browser, and sends them to the dev server. */
export const browserDepthIO: DepthIO = {
  ...browserIO,
  async bytes(file) {
    return new Uint8Array(await file.arrayBuffer());
  },
  async pixels(file) {
    // (the file's own values: no colour management, no premultiplying)
    const bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    try {
      const { width, height } = bitmap;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      if (!context) throw new Error('the browser has no 2D canvas');
      context.drawImage(bitmap, 0, 0);
      const rgba = context.getImageData(0, 0, width, height).data;
      const data = new Uint16Array(width * height);
      for (let i = 0; i < data.length; i++) data[i] = rgba[4 * i]! * 257;
      return { width, height, data };
    } finally {
      bitmap.close();
    }
  },
};

export interface DepthImport {
  ok: boolean;
  /** The scene it was imported for. */
  scene: string;
  /** What was copied into the game: the original (`depth`), then the front map (`front.png`); none unless ok. */
  media: string[];
  /** The edits naming them in presentation.yaml's art.rooms.<screen>, `depth` then `front`; the caller makes them, once ok. */
  edits: PresentationEdit[];
  /** For the room's editor notes (the `depth` action); null unless ok. */
  notes: DepthNotes | null;
  /** What is off about the map (it is imported all the same). */
  warnings: string[];
  /** Why it wasn't imported. */
  problems: string[];
}

const RENDERED = 'a rendered depth map is a 16-bit .png or a .u16, with its .json beside it';
const ESTIMATED = 'an estimated depth map is one .png, .jpg or .webp picture';
const U16_SIZE = 'a .u16 depth needs w and h in its .json';
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/**
 * Why a depth map of this size can't be used in the scene: it has the scene's shape and is at least its size (depthSizeProblem). A 640
 * scene says so as it always has: 4:3, at least 640×480.
 */
function sizeProblems(width: number, height: number, d: SceneDraft): string[] {
  const sceneWidth = d.width ?? 640;
  const size = `${width}×${height}`;
  switch (depthSizeProblem(width, height, sceneWidth)) {
    case 'shape':
      return [sceneWidth > 640 ? `${size} is not the scene's shape (${sceneWidth}×480)` : `${size} is not 4:3: a depth map has the picture's shape`];
    case 'small':
      return [`${size} is too small: a depth map is at least ${sceneWidth}×480`];
    case null:
      return [];
  }
}

/** Whether the bytes are a grey PNG decodeGrey16 reads: 8 or 16 bits, not interlaced. */
function isGreyPng(bytes: Uint8Array): boolean {
  try {
    return decodesAsGrey(pngInfo(bytes));
  } catch {
    return false;
  }
}

/**
 * An imported depth map's original, as the import and the refit on save (frontRefit.ts) both read it: a grey PNG by decodeGrey16,
 * at its full 16 bits; anything else (an RGB PNG as ComfyUI writes, a JPG or WebP) by the browser's decode, `pixels`.
 */
export async function readDepthOriginal(bytes: Uint8Array, name: string, pixels: (file: Blob) => Promise<Grey16>): Promise<Grey16> {
  if (isGreyPng(bytes)) return decodeGrey16(bytes);
  const ext = pictureExt(name);
  return pixels(new Blob([new Uint8Array(bytes)], { type: ext ? (MIME[ext] ?? '') : '' }));
}

/** A depth map read and made into front rows, before anything is sent. */
interface Read {
  /** The original as it goes into the game, and its extension there. */
  original: Blob;
  ext: string;
  width: number;
  height: number;
  far?: number;
  front: FrontMap;
  p90: number;
  samples: number;
  /** The rendered depth's pixels at 0 (no data, or a surface at the camera). */
  zeros: number;
}

/** An error's message, for a problem. */
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Imports the depth map into the scene: the original as its `depth` (an estimate as it is; a rendered map as a 16-bit depth.png, a
 * .u16 converted), and its front rows as `front.png`. Nothing is sent for a scene without per-pixel depth (depthProjection's
 * refusal), files that aren't a depth map of the kind, or a map that isn't the scene's shape (4:3 for a 640 scene) and at least its
 * size (640×480, or a wide scene's width by 480). A poor fit on the floor, a scene with no open floor to check it on, and a rendered
 * map's pixels at 0 are warnings.
 */
export async function importDepth(screen: string, d: SceneDraft, kind: DepthKind, files: File[], io: DepthIO = browserDepthIO): Promise<DepthImport> {
  const refused = (problems: string[]): DepthImport => ({ ok: false, scene: screen, media: [], edits: [], notes: null, warnings: [], problems });
  const scene = depthProjection(d);
  if ('refusal' in scene) return refused([scene.refusal]);
  const read = kind === 'metric' ? await readRendered(files, io, d, scene.projection) : await readEstimate(files, io, d);
  if (Array.isArray(read)) return refused(read);

  const notes: DepthNotes = {
    kind,
    size: [read.width, read.height],
    ...(read.far !== undefined ? { far: read.far } : {}),
    p90: read.p90,
    samples: read.samples,
    basis: frontBasis(d),
  };
  const warnings: string[] = [];
  const fit = fitWarning(notes);
  if (fit) warnings.push(fit);
  if (read.zeros > 0) warnings.push(`${read.zeros} of the depth map's pixels are 0 (no depth): a surface at the camera, which hides every figure there`);

  const depth = pictureFiles(screen, 'depth', read.ext);
  const front = pictureFiles(screen, 'front', 'png');
  const frontPng = new Blob([new Uint8Array(await encodeGrey16(greyFromFront(read.front)))], { type: 'image/png' });
  // (the front map first: if the original then can't be sent, the one there still matches the notes the room keeps)
  for (const [path, blob] of [[front.media, frontPng], [depth.media, read.original]] as const) {
    const sent = await io.send(path, blob);
    if (!sent.ok) return refused(sent.problems);
  }
  return { ok: true, scene: screen, media: [depth.media, front.media], edits: [depth.presentationEdit, front.presentationEdit], notes, warnings, problems: [] };
}

/** A rendered depth (a 16-bit grey .png or a raw .u16, and its .json) and its front rows through the scene's projection; or why not. */
async function readRendered(files: File[], io: DepthIO, d: SceneDraft, projection: Projection): Promise<Read | string[]> {
  const sidecars = files.filter(f => extOf(f.name) === 'json');
  const maps = files.filter(f => extOf(f.name) === 'png' || extOf(f.name) === 'u16');
  if (files.length !== 2 || sidecars.length !== 1 || maps.length !== 1) return [RENDERED];
  const map = maps[0]!;

  let sidecar: ReturnType<typeof readDepthSidecar>;
  try {
    sidecar = readDepthSidecar(new TextDecoder().decode(await io.bytes(sidecars[0]!)));
  } catch (e) {
    return [messageOf(e)];
  }
  let bytes: Uint8Array;
  try {
    bytes = await io.bytes(map);
  } catch (e) {
    return [`${map.name}: ${messageOf(e)}`];
  }
  let raw: Uint16Array;
  let original: Blob;
  let width: number;
  let height: number;
  if (extOf(map.name) === 'png') {
    let info: ReturnType<typeof pngInfo>;
    try {
      info = pngInfo(bytes);
    } catch (e) {
      return [`${map.name}: ${messageOf(e)}`];
    }
    // (an 8-bit picture keeps 1/256 of a render's depth; decodeGrey16 reads no interlaced one)
    if (info.bitDepth !== 16 || !decodesAsGrey(info)) return [RENDERED];
    ({ width, height } = info);
    const size = sizeProblems(width, height, d);
    if (size.length > 0) return size;
    try {
      raw = (await decodeGrey16(bytes)).data;
    } catch (e) {
      return [`${map.name}: ${messageOf(e)}`];
    }
    original = map;
  } else {
    if (sidecar.width === undefined || sidecar.height === undefined) return [U16_SIZE];
    width = sidecar.width;
    height = sidecar.height;
    const size = sizeProblems(width, height, d);
    if (size.length > 0) return size;
    try {
      raw = decodeU16(bytes, width, height);
    } catch (e) {
      return [`${map.name}: ${messageOf(e)}`];
    }
    original = new Blob([new Uint8Array(await encodeGrey16({ width, height, data: raw }))], { type: 'image/png' });
  }

  const front = metricFront(metricGrid(raw, width, height, sidecar.far), sidecar.far, projection);
  let zeros = 0;
  for (const v of raw) if (v === 0) zeros++;
  return { original, ext: 'png', width, height, far: sidecar.far, front, ...floorReport(front, d), zeros };
}

/** An estimated depth (one picture) and its front rows fitted on the scene's open floor; or why not. */
async function readEstimate(files: File[], io: DepthIO, d: SceneDraft): Promise<Read | string[]> {
  const file = files.length === 1 ? files[0]! : undefined;
  const ext = file && pictureExt(file.name);
  if (!file || !ext) return [ESTIMATED];
  let picture: Grey16;
  try {
    picture = await readDepthOriginal(await io.bytes(file), file.name, io.pixels);
  } catch (e) {
    return [`${file.name}: ${messageOf(e)}`];
  }
  const size = sizeProblems(picture.width, picture.height, d);
  if (size.length > 0) return size;
  const { map, p90, samples } = relativeFront(relativeGrid(picture), d);
  return { original: file, ext, width: picture.width, height: picture.height, front: map, p90, samples, zeros: 0 };
}
