// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Importing a room bundle (Plan 42): the bundle read from the folder the browser gives, and the import planned on the
 * scene's draft before anything is written: its camera and the scale figures on the camera's line, a floor to propose,
 * the depth for Plan 39's metric import, and each door as an exit and a mask. Scene pixels are plate pixels · 480 /
 * the plate's height, and a walkable scene is as wide as its plate at that scale (Plan 43's sceneWidthOf); a click scene
 * stays 640 wide.
 */
import { MAX_SCALE, MAX_SCENE_WIDTH, type SceneCamera } from '@another-unity/engine';
import { selfCrossing, triangulate } from '@another-unity/lift/floor';
import { BundleError, cameraScaleAt, horizonRow, parseBundle, sceneCamera, type RoomBundle } from '@another-unity/rooms/bundle';
import { HEIGHT, WIDTH } from '../map/mapEdits';
import type { Px, SceneDraft } from '../model/scene';
import { stripColumns } from './doors';
import { depthSizeProblem } from './frontMap';
import { maskObject } from './mask';
import { applyScene } from './sceneEdit';
import { sceneWidthOf, shapeWidth } from './sceneWidth';

type Rect = [number, number, number, number];

export interface DoorImport {
  id: string;
  /** The door's exit hotspot: `<scene>.door_<id>`. */
  exit: string;
  /** The door's mask object: maskObject(scene, 'door_<id>'). */
  mask: string;
  /** Scene px: x0, y0, x1, y1. */
  rect: Rect;
  /** Plate px: x, y, w, h, as the bundle has it. */
  plateRect: Rect;
  /** The opening's frames as PNG bytes, the last fully open. */
  frames: Uint8Array[];
}

export type RoomImportAction = {
  type: 'roomImport';
  /** A walkable scene's width, its plate's (Plan 43), set before the rest so the exits can lie past 640; none on a click scene. */
  width?: number;
  camera: SceneCamera | null;
  scale: SceneDraft['scale'];
  exits: { object: string; rect: Rect }[];
};

export interface RoomImport {
  action: RoomImportAction;
  /** The bundle's floor in scene px, to propose: setFloor once the author accepts it. Empty on a click scene. */
  floor: Px[][];
  /** Plan 39's metric depth input, depth.u16 and depth.json; null on a click scene or for a picture without the scene's shape. */
  depth: File[] | null;
  doors: DoorImport[];
  /** What the import leaves out or changes, each with why. */
  warnings: string[];
}

/** The rows the near figure keeps above the far one, where the floor's rows allow it. */
const FIGURE_GAP = 40;
/** The rows the far figure keeps below the horizon, where the scale is 0. */
const HORIZON_GAP = 2;
/** The rows without a floor to place the figures on. */
const ALL_ROWS = { top: 0, bottom: HEIGHT - 1 };

/** The bundle in the folder the browser gives: each file named from the chosen folder (`box.room/doors/hatch/1.png`). */
export async function readRoomFolder(files: File[]): Promise<RoomBundle> {
  const read = await Promise.all(files.map(async (file): Promise<[string, Uint8Array]> => {
    const path = file.webkitRelativePath || file.name;
    return [path.slice(path.indexOf('/') + 1), new Uint8Array(await file.arrayBuffer())];
  }));
  // (parseBundle throws a BundleError for a folder without meta.json)
  return parseBundle(new Map(read));
}

/**
 * Scale figures on the camera's line for a floor `height` metres below it: the near one on the floor's bottom row, or
 * the last row whose scale is at most MAX_SCALE if that is higher; the far one on the floor's top row, but at least
 * FIGURE_GAP rows above the near one and HORIZON_GAP below the horizon. Each scale is rounded, and kept from 1 to
 * MAX_SCALE, as a figure's scale is. Throws a BundleError where the near figure's row leaves no room for the far one
 * below the horizon (the two would share a row, or the far one be the nearer): a floor on or above the horizon, or a
 * camera so near the floor that the scale passes MAX_SCALE there.
 */
export function cameraFigures(sc: SceneCamera, height: number, rows: { top: number; bottom: number }): NonNullable<SceneDraft['scale']> {
  const horizon = horizonRow(sc);
  if (rows.bottom <= Math.ceil(horizon) + HORIZON_GAP) {
    throw new BundleError(`the floor is on or above the horizon: its lowest row is ${rows.bottom}, and the camera's horizon is on row ${horizon.toFixed(1)}`);
  }
  // (the scale is 0 on the horizon and grows by the same amount a row below it)
  const full = horizon + MAX_SCALE / cameraScaleAt(sc, height, horizon + 1);
  const figure = (y: number) => ({ y, scale: Math.min(MAX_SCALE, Math.max(1, Math.round(cameraScaleAt(sc, height, y)))) });
  const near = figure(Math.min(rows.bottom, Math.floor(full)));
  if (near.y <= Math.ceil(horizon) + HORIZON_GAP) {
    const within = Math.max(1, Math.ceil(full - horizon));
    throw new BundleError(`the camera is ${height.toFixed(2)} m above the floor: too near it for scale figures, as the scale passes ${MAX_SCALE} within ${within} ${within === 1 ? 'row' : 'rows'} of the horizon (row ${horizon.toFixed(1)})`);
  }
  return { near, far: figure(Math.max(Math.ceil(horizon) + HORIZON_GAP, Math.min(rows.top, near.y - FIGURE_GAP))) };
}

/**
 * What importing the bundle into the draft will do. On a walkable scene: the plate's width, the bundle's camera, the
 * scale figures on its line, its floor to propose and its depth; on either kind, an exit and a mask for each door, those
 * within the scene's width. Throws a BundleError, before anything changes, for a walkable scene's picture wider than the
 * widest scene at 480 rows, a camera that isn't above the floor, and a door whose opening doesn't fit in a strip
 * (stripColumns).
 */
export function planRoomImport(d: SceneDraft, b: RoomBundle): RoomImport {
  const warnings: string[] = [];
  const { width, height } = b.plateSize;
  const k = HEIGHT / height;
  // (the scene's width: a click scene stays 640 wide)
  const shape = shapeWidth(b.plateSize);
  if (d.kind === 'walkable' && shape > MAX_SCENE_WIDTH) {
    // (the plate would be squeezed into the widest scene, and its floor, doors and depth wouldn't lie where it shows them)
    throw new BundleError(`the picture is ${width}×${height}: ${shape} wide at the scene's ${HEIGHT} rows, wider than the widest scene (${MAX_SCENE_WIDTH})`);
  }
  if (d.kind === 'walkable' && shape < WIDTH) {
    warnings.push(`the picture is ${width}×${height}, narrower than 4:3: the scene is ${WIDTH} wide, so the picture is stretched across it, and its floor and doors won't line up with it`);
  }
  const W = d.kind === 'walkable' ? sceneWidthOf(b.plateSize) : WIDTH;
  if (d.kind === 'click' && shape > WIDTH) warnings.push('a click scene stays 640 wide');

  const doors = b.doors.flatMap(({ door, frames }): DoorImport[] => {
    const rect = sceneRect(door.rect, k);
    if (rect[2] > W) {
      warnings.push(`door ${door.id} runs past the right edge (x ${W}): it is left out`);
      return [];
    }
    try {
      stripColumns([door.rect[2], door.rect[3]], frames.length);
    } catch (e) {
      throw new BundleError(`door ${door.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return [{ id: door.id, exit: `${d.id}.door_${door.id}`, mask: maskObject(d.id, `door_${door.id}`), rect, plateRect: [...door.rect], frames }];
  });
  const exits = doors.map(door => ({ object: door.exit, rect: door.rect }));

  if (d.kind === 'click') {
    warnings.push('a click scene: its floor, scale, camera and depth were not taken');
    return { action: { type: 'roomImport', camera: null, scale: null, exits }, floor: [], depth: null, doors, warnings };
  }

  const camera = sceneCamera(b.camera);
  const above = b.camera.position[2] - b.floor.height;
  if (!(above > 0)) throw new BundleError(`the camera is ${above.toFixed(2)} m above the floor: it needs to be above it`);
  const floor = sceneFloor(b.floor.polygons, k, W, warnings);
  const ys = floor.flat().map(p => p.y);
  const scale = cameraFigures(camera, above, ys.length > 0 ? { top: Math.min(...ys), bottom: Math.max(...ys) } : ALL_ROWS);
  const was = d.scale && [d.scale.near.y, d.scale.near.scale, d.scale.far.y, d.scale.far.scale].join();
  if (was && was !== [scale.near.y, scale.near.scale, scale.far.y, scale.far.scale].join()) warnings.push("the scale figures were replaced by the camera's");
  const depth = depthFiles(b, W, warnings);
  return { action: { type: 'roomImport', width: W, camera, scale, exits }, floor, depth, doors, warnings };
}

/**
 * The draft once the import is made and its proposed floor accepted (without a floor to propose, the scene keeps its
 * own): the draft the depth is imported on, so its front map and its fit are made for the floor the author is offered.
 */
export function depthDraft(d: SceneDraft, plan: RoomImport): SceneDraft {
  const after = applyScene(d, plan.action);
  return plan.floor.length > 0 ? applyScene(after, { type: 'setFloor', polygons: plan.floor }) : after;
}

/**
 * A plate rect (x, y, w, h) in scene px (x0, y0, x1, y1), each edge on the nearest whole pixel (whole already where the
 * plate's height is a multiple of 480, as the door crops are aligned to it), and at least a pixel across.
 */
function sceneRect([x, y, w, h]: Rect, k: number): Rect {
  const [x0, y0] = [Math.round(x * k), Math.round(y * k)];
  return [x0, y0, Math.max(x0 + 1, Math.round((x + w) * k)), Math.max(y0 + 1, Math.round((y + h) * k))];
}

/**
 * The floor polygons in whole scene px. Rounding can fold a polygon onto itself where points are under a scene pixel
 * apart: repeated corners and corners where it doubles back on itself are dropped, and a polygon that still touches
 * itself, or has no area, is left out, as is one past the right edge (x `width`), with a line in `warnings` saying where.
 * Corners on a straight line stay, as they may be where a neighbouring piece's corners meet this one.
 */
function sceneFloor(polygons: RoomBundle['floor']['polygons'], k: number, width: number, warnings: string[]): Px[][] {
  return polygons.flatMap(polygon => {
    const points = withoutFolds(polygon.map(p => ({ x: Math.round(p.x * k), y: Math.round(p.y * k) })));
    const problem = points.some(p => p.x > width) ? `runs past the right edge (x ${width})`
      : points.length < 3 ? 'has no area in whole scene pixels'
      : selfCrossing(points) ? 'touches itself in whole scene pixels'
      : !triangulates(points) ? 'has no area in whole scene pixels'
      : null;
    if (!problem) return [points];
    const xs = polygon.map(p => Math.round(p.x * k));
    const ys = polygon.map(p => Math.round(p.y * k));
    warnings.push(`the floor at scene (${Math.min(...xs)}, ${Math.min(...ys)})-(${Math.max(...xs)}, ${Math.max(...ys)}) ${problem}: it is left out`);
    return [];
  });
}

/** Whether the polygon triangulates whole, as the scene's floor check needs. */
function triangulates(points: Px[]): boolean {
  const { triangles, left } = triangulate(points);
  return left === 0 && triangles.length > 0;
}

/**
 * The closed loop without its folds: repeated corners, and corners where it turns straight back along a line. The passes
 * go round until one takes nothing out, as taking out a corner can make a fold of either neighbour, the loop's first
 * corner included.
 */
function withoutFolds(points: Px[]): Px[] {
  const out = points.slice();
  for (let removed = true; removed && out.length >= 3; ) {
    removed = false;
    for (let i = 0; out.length >= 3 && i < out.length; ) {
      const a = out[(i + out.length - 1) % out.length]!;
      const b = out[i]!;
      const c = out[(i + 1) % out.length]!;
      const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y];
      // (no turn, and not onward: a repeat makes both products 0)
      if (ux * vy - uy * vx === 0 && ux * vx + uy * vy <= 0) {
        out.splice(i, 1);
        removed = true;
        // (its neighbour may now be a fold)
        i = Math.max(0, i - 1);
      } else {
        i++;
      }
    }
  }
  return out;
}

/**
 * The bundle's depth as Plan 39's metric import takes it, for a scene `sceneWidth` wide: depth.u16 (little-endian) and
 * depth.json. One without the scene's shape (depthSizeProblem) isn't taken: null, with a line in `warnings`. One smaller
 * than the scene, as a plate narrower than the scene is, is enlarged to the scene's width × 480, each pixel the plate's
 * nearest, as importDepth refuses it smaller.
 */
function depthFiles(b: RoomBundle, sceneWidth: number, warnings: string[]): File[] | null {
  const { width, height } = b.plateSize;
  const problem = depthSizeProblem(width, height, sceneWidth);
  if (problem === 'shape') {
    // (a walkable scene's width is its plate's, so only a plate narrower than 4:3, on a 640 scene, lacks its shape)
    warnings.push(`the picture is ${width}×${height}, not 4:3: its depth isn't taken`);
    return null;
  }
  let [w, h, values] = [width, height, b.depth];
  if (problem === 'small') {
    [w, h, values] = [sceneWidth, HEIGHT, new Uint16Array(sceneWidth * HEIGHT)];
    for (let r = 0; r < h; r++) {
      const row = Math.floor(((r + 0.5) * height) / h) * width;
      for (let c = 0; c < w; c++) values[r * w + c] = b.depth[row + Math.floor(((c + 0.5) * width) / w)]!;
    }
    warnings.push(`the depth is ${width}×${height}: enlarged to ${w}×${h} for the front map`);
  }
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  values.forEach((v, i) => view.setUint16(i * 2, v, true));
  return [
    new File([bytes], 'depth.u16', { type: 'application/octet-stream' }),
    new File([JSON.stringify({ depth_far: b.camera.depth.far, w, h })], 'depth.json', { type: 'application/json' }),
  ];
}
