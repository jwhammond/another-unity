// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A scene's front map (Plan 39) from an imported depth map: each pixel's floor row at the same ground distance from the camera
 * (the horizontal distance, never camera depth), as the engine's front test reads it (engine/src/view/frontRows.ts). A rendered
 * (metric) depth converts through the scene's projection; an estimated (relative) one is fitted on its open floor (relativeFit.ts).
 */
import { Projection, type PixelMetric, type ScreenDef } from '@another-unity/engine';
import { FRONT_MAX_ROW, type FrontMap } from '@another-unity/engine/view/frontRows';
import type { Grey16 } from '@another-unity/engine/view/grey16';
// (types only: room.ts reads files with node modules, and this runs in the browser)
import type { DepthNotes, RoomFile } from '@another-unity/lift/room';
import { buildScene, onPolygon, readScene, SceneError, type SceneDraft } from '../model/scene';
import { sceneWidthOf } from './sceneWidth';
import { applyFit, fitRelative, type FloorSample, type RelativeFit } from './relativeFit';

/** Why a scene has no per-pixel depth: a click scene, one without both scale figures on different rows, or a floor that fits flat. */
export const NO_DEPTH_SCENE = 'per-pixel depth needs a walkable scene with its scale set';

/**
 * What is wrong with a depth map of this size for a scene `sceneWidth` wide, if anything: it has the scene's shape (`shape`) and is
 * at least its size, sceneWidth×480 (`small`). A 640 scene's shape is exactly 4:3; a wide scene's is any whose width at 480 rows
 * rounds to the scene's, as sceneWidthOf makes the width from the picture. The import and the checks both ask this.
 */
export function depthSizeProblem(width: number, height: number, sceneWidth = 640): 'shape' | 'small' | null {
  if (sceneWidth <= 640) {
    if (width * 3 !== height * 4) return 'shape';
    return width < 640 ? 'small' : null;
  }
  if (sceneWidthOf({ width, height }) !== sceneWidth) return 'shape';
  return width < sceneWidth || height < 480 ? 'small' : null;
}

/** depthSizeProblem said for the checks and the save's refit (null for a size the scene can use). */
export function depthSizeMessage(width: number, height: number, sceneWidth = 640): string | null {
  if (depthSizeProblem(width, height, sceneWidth) === null) return null;
  return sceneWidth > 640
    ? `the depth map is ${width}×${height}: a depth map has the scene's shape, at least ${sceneWidth}×480`
    : `the depth map is ${width}×${height}: a depth map is 4:3, at least 640×480`;
}

/** A depth map's values (metres, or an estimate's units), top row first, at the map's own resolution. */
export interface DepthGrid { width: number; height: number; values: Float32Array }

/** A rendered depth's raw 16-bit values as metres: 65535 is `far`. Throws for a buffer that isn't width×height values. */
export function metricGrid(raw: Uint16Array, width: number, height: number, far: number): DepthGrid {
  if (raw.length !== width * height) throw new Error(`the depth map has ${raw.length} values: ${width}×${height} needs ${width * height}`);
  const values = new Float32Array(width * height);
  for (let i = 0; i < values.length; i++) values[i] = (raw[i]! / 65535) * far;
  return { width, height, values };
}

/**
 * The scene's projection for its front map, the one its saved pixel metric draws with; or, never by throwing, why it has none
 * (NO_DEPTH_SCENE, or the floor's problem when buildScene can't use it). Every front map is made through this: metricFront and
 * groundOf throw on a flat projection.
 */
export function depthProjection(d: SceneDraft): { projection: Projection } | { refusal: string } {
  if (d.kind === 'click' || !d.scale || d.scale.near.y === d.scale.far.y) return { refusal: NO_DEPTH_SCENE };
  let metric: PixelMetric | undefined;
  try {
    // (hotspots and entries have their own problems, none of them the floor's)
    metric = buildScene({ ...d, hotspots: [], entries: {} }).screen.pixelMetric;
  } catch (e) {
    if (e instanceof SceneError) return { refusal: e.message };
    throw e;
  }
  if (!metric || metric.kind !== 'perspective') return { refusal: NO_DEPTH_SCENE };
  return { projection: new Projection(metric) };
}

/**
 * A rendered depth's front rows: at each pixel, the floor row at the ground distance of the surface seen there (exact with the
 * scene's pitched camera; without one camera depth is ground distance). A value at or past `far` is no surface: row 0, which hides
 * nothing. Rows are clamped to 0 to FRONT_MAX_ROW. `projection` must be perspective (depthProjection's).
 */
export function metricFront(grid: DepthGrid, far: number, projection: Projection): FrontMap {
  const { width, height, values } = grid;
  const rows = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const row = ((j + 0.5) * 480) / height;
    for (let i = 0; i < width; i++) {
      const k = j * width + i;
      const d = values[k]!;
      if (!(d < far)) continue;
      const front = projection.rowAtGround(projection.groundOf(row, d));
      rows[k] = Number.isNaN(front) ? 0 : Math.min(FRONT_MAX_ROW, Math.max(0, front));
    }
  }
  return { width, height, rows };
}

/** An estimated depth's values as they are (an estimate's units: larger is nearer for Depth Anything and the like). */
export function relativeGrid(g: Grey16): DepthGrid {
  return { width: g.width, height: g.height, values: Float32Array.from(g.data) };
}

/** The most open-floor pixels an estimated map's fit samples. */
const MAX_SAMPLES = 20000;

/**
 * An estimated depth's front rows: a monotone fit (fitRelative) from its value to the row, made on the open floor, where each
 * pixel's front row is its own row, then applied to every pixel and clamped to 0 to FRONT_MAX_ROW. The samples are the pixels whose
 * centre is on an open floor polygon, at most 20 000 of them evenly strided. `p90` and `samples` are floorReport's, over all those
 * pixels. A floor too uniform to fit gets a map that hides nothing, whose `p90` is the floor's own rows (far above the warning); with
 * no open floor (a click scene) the map hides nothing and `samples` is 0.
 */
export function relativeFront(grid: DepthGrid, d: SceneDraft): { map: FrontMap; p90: number; samples: number; fit: RelativeFit } {
  const { width, height, values } = grid;
  const onFloor = floorPixels(width, height, openFloor(d), d.width ?? 640);
  const n = Math.min(onFloor.length, MAX_SAMPLES);
  const samples: FloorSample[] = [];
  for (let s = 0; s < n; s++) {
    const k = onFloor[Math.floor((s * onFloor.length) / n)]!;
    samples.push({ v: values[k]!, row: pixelRow(k, width, height) });
  }
  const fit = fitRelative(samples);

  const rows = new Float32Array(width * height);
  for (let k = 0; k < rows.length; k++) {
    const r = applyFit(fit, values[k]!);
    rows[k] = Number.isNaN(r) ? 0 : Math.min(FRONT_MAX_ROW, Math.max(0, r));
  }
  const map = { width, height, rows };
  return { map, ...reportOn(map, onFloor), fit };
}

/** The screen row of the centre of a width×height map's pixel k. */
function pixelRow(k: number, width: number, height: number): number {
  return ((Math.floor(k / width) + 0.5) * 480) / height;
}

/** The indices of a width×height map's pixels whose centre is on one of the polygons (in pixels of a scene `sceneWidth` wide), in order. */
function floorPixels(width: number, height: number, floor: { x: number; y: number }[][], sceneWidth: number): number[] {
  const pixels: number[] = [];
  if (floor.length === 0) return pixels;
  for (let j = 0; j < height; j++) {
    const y = ((j + 0.5) * 480) / height;
    for (let i = 0; i < width; i++) {
      const p = { x: ((i + 0.5) * sceneWidth) / width, y };
      if (floor.some(points => onPolygon(p, points))) pixels.push(j * width + i);
    }
  }
  return pixels;
}

/** The open floor's polygons as the scene is saved: whole-pixel corners, none on a click scene (as buildScene writes them). */
function openFloor(d: SceneDraft): { x: number; y: number }[][] {
  if (d.kind === 'click') return [];
  return d.floor.filter(f => f.open).map(f => f.points.map(p => ({ x: Math.round(p.x), y: Math.round(p.y) })));
}

/**
 * How well a front map agrees with the floor: on the open floor every pixel's front row is its own row. The 90th percentile of
 * |map row − own row| over the map's pixels whose centre is on an open floor polygon, rounded to a tenth of a row; 0 with no samples.
 */
export function floorReport(map: FrontMap, d: SceneDraft): { p90: number; samples: number } {
  return reportOn(map, floorPixels(map.width, map.height, openFloor(d), d.width ?? 640));
}

/** floorReport over the map's pixels at these indices. */
function reportOn(map: FrontMap, pixels: number[]): { p90: number; samples: number } {
  const errors = pixels.map(k => Math.abs(map.rows[k]! - pixelRow(k, map.width, map.height)));
  if (errors.length === 0) return { p90: 0, samples: 0 };
  errors.sort((a, b) => a - b);
  const p90 = errors[Math.ceil(errors.length * 0.9) - 1]!;
  return { p90: Math.round(p90 * 10) / 10, samples: errors.length };
}

/** Rows of error on the open floor (floorReport's p90) above which a depth map's fit is poor. */
export const FIT_LIMIT = 6;

/**
 * What is wrong with a depth map's fit on the floor, by its notes: over FIT_LIMIT rows, an estimate is unreliable, and a rendered
 * depth disagrees with the scene's scale figures or camera; with no open floor (samples 0) nothing was checked, and an estimate's map
 * hides nothing; null within the limit. The import, the background panel and the checks all say it.
 */
export function fitWarning(notes: DepthNotes): string | null {
  if (notes.samples === 0) {
    const none = 'the scene has no open floor to check the depth map against';
    return notes.kind === 'relative' ? `${none}: its front map hides nothing` : none;
  }
  if (!(notes.p90 > FIT_LIMIT)) return null;
  return notes.kind === 'relative'
    ? `the depth map fits the floor to within ${notes.p90} rows (90th percentile): over ${FIT_LIMIT}, it is unreliable and masks may be needed`
    : `the rendered depth disagrees with the floor's scale by ${notes.p90} rows (90th percentile): check the scale figures and the camera`;
}

const SIDECAR_FAR = "the depth's .json has no depth_far (metres at 65535)";

/** A rendered depth's .json: `depth_far`, the metres at 65535 (required, above 0), and for a raw .u16 its `w` and `h`. */
export function readDepthSidecar(text: string): { far: number; width?: number; height?: number } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("the depth's .json is not JSON");
  }
  const o = (json !== null && typeof json === 'object' && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
  const far = o.depth_far;
  if (typeof far !== 'number' || !Number.isFinite(far) || far <= 0) throw new Error(SIDECAR_FAR);
  const size = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);
  const width = size(o.w);
  const height = size(o.h);
  return { far, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
}

/**
 * What a scene's front map depends on, as a stable string: the scale figures, the open floor polygons (as saved, whole pixels), the
 * camera, and the fit depthProjection makes of them (its slope and horizon; null where it refuses), so anything else that moves the
 * fit, such as a closed polygon's corner under a capped horizon, makes the map stale too; and a wide scene's width, which says what
 * part of the scene each of the map's pixels is (left out at 640, so a front map made before scenes had a width is not stale).
 * Hotspots, entries and region names are left out. A front map is stale when its notes' basis is not this.
 */
export function frontBasis(d: SceneDraft): string {
  const click = d.kind === 'click';
  const scale = click || !d.scale ? null : [d.scale.near.y, d.scale.near.scale, d.scale.far.y, d.scale.far.scale];
  const camera = click || !d.camera ? null : [d.camera.focalPx, d.camera.pitch];
  const result = depthProjection(d);
  const fit = 'projection' in result ? [result.projection.params.slope, result.projection.params.horizonY] : null;
  const width = !click && d.width !== undefined && d.width > 640 ? { width: d.width } : {};
  return JSON.stringify({ scale, floor: openFloor(d).map(points => points.flatMap(p => [p.x, p.y])), camera, fit, ...width });
}

/**
 * Whether the scene's front map was made for a scene other than the one its files now draw: its room's depth notes' basis is not
 * frontBasis of it. Never for a room without depth notes, nor for a scene with no per-pixel depth (depthProjection refuses: a click
 * scene, or one that fits flat), which has no front map to make again. The checks and the refit on save both ask this.
 */
export function frontIsStale(screen: ScreenDef, room: RoomFile): boolean {
  const notes = room.editor?.depth;
  if (!notes) return false;
  const d = readScene(screen, room);
  return 'projection' in depthProjection(d) && notes.basis !== frontBasis(d);
}
