// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A scene as the editor draws it, in the engine's pixels (480 tall, 640 wide or, panned across, up to MAX_SCENE_WIDTH), and
 * the engine's files for it: its screen and its room.
 */
import { MAX_SCALE, MAX_SCENE_WIDTH, Projection as PixelProjection, type ObjectDef, type PixelPolygon, type SceneCamera, type ScreenDef, type Vec2 } from '@another-unity/engine';
import { selfCrossing, triangulate } from '@another-unity/lift/floor';
import { fitProjection, Projection, round3, type ScalePolygon } from '@another-unity/lift/projection';
// (types only: room.ts reads files with node modules, and this runs in the browser)
import type { DepthNotes, EditorNotes, Hotspot, RoomFile, RoomRegion } from '@another-unity/lift/room';

export interface Px {
  x: number;
  y: number;
}

/** A point this near a floor polygon's edge (in pixels) is on it: polygons are whole pixels, entries need not be. */
const EDGE = 0.5;

/** Whether the point is inside the polygon, or on its edge: where an entry or a walk-to point may be (checks.ts, ontoFloor). */
export function onPolygon(p: Px, points: Px[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) <= EDGE) return true;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + (dx * (p.y - a.y)) / dy) inside = !inside;
  }
  return inside;
}

export interface SceneDraft {
  /** The screen's id, `<world>.<name>`: 'kessa.ruins'. */
  id: string;
  world: string;
  kind: 'walkable' | 'click';
  /** A walkable scene wider than the view, in pixels (641 to MAX_SCENE_WIDTH): the view pans across it. Left out at 640. */
  width?: number;
  /** Two figures' rows and scales (out of 256), whose line gives the floor's scale; null on a click scene. */
  scale: { near: { y: number; scale: number }; far: { y: number; scale: number } } | null;
  /** The scene's pitched camera; without one the camera is level. Never on a click scene. */
  camera?: SceneCamera;
  /** In the engine's order (its path finder goes through them in it); open is walked on. */
  floor: { region: string; points: Px[]; open: boolean }[];
  entries: Record<string, Px>;
  hotspots: DraftHotspot[];
  /** How the scene's front map was made from its imported depth map (the room's editor notes); left out without one. */
  depth?: DepthNotes;
  /** A floor or mask polygon being drawn, not yet closed: the editor's alone, never written. */
  drawing?: Px[];
}

export interface DraftHotspot {
  object: string;
  /** An item is an object lying in the scene to be picked up, its id its own (`rod`), not the scene's. */
  kind: 'look' | 'exit' | 'beam' | 'character' | 'item';
  /** [x0, y0, x1, y1] in pixels; the object stands on its bottom edge's middle. */
  rect: [number, number, number, number];
  /** Where someone walks to use it (a screen marker named after the object). */
  walkTo?: Px;
}

/** A draft the engine's files can't hold, such as a floor polygon that crosses itself. */
export class SceneError extends Error {
  override name = 'SceneError';
}

/** Without any size, a hotspot is half a metre across (room.ts's DEFAULT_SIZE). */
const DEFAULT_SIZE = 0.5;
/** room.ts's HOTSPOT_DEPTH: a thin panel standing on its object's ground point. */
const HOTSPOT_DEPTH = 0.05;
const ROOM_KINDS: Record<DraftHotspot['kind'], Hotspot['kind']> = { look: 'object', exit: 'transition', beam: 'transition', character: 'walker', item: 'object' };

/** The draft's screen and room; throws SceneError for geometry the engine can't use. */
export function buildScene(d: SceneDraft): { screen: ScreenDef; room: RoomFile } {
  const click = d.kind === 'click';
  const width = d.width ?? 640;
  checkWidth(width);
  if (click && width > 640) throw new SceneError('a click scene is 640 wide');
  const wide = width > 640;
  // (the screen schema's polygons are whole pixels, as the original's path finder walks them)
  const floor = click ? [] : d.floor.map(f => ({ ...f, points: f.points.map(p => ({ x: Math.round(p.x), y: Math.round(p.y) })) }));
  checkFloor(floor);
  const scaleAt = scaleLine(click ? null : d.scale);
  const fitted = fit(floor, scaleAt, click, d.camera);
  // (a wide scene's camera looks down its middle column: every pixel below is placed by it)
  const projection = wide ? new Projection({ ...fitted.params, centerX: width / 2 }) : fitted;
  const pixelFloor: PixelPolygon[] = floor.map(f => ({
    region: f.region,
    points: f.points.map(p => ({ ...p, scale: Math.max(0, Math.min(MAX_SCALE, Math.round(scaleAt(p.y)))) })),
  }));

  const objects = new Set<string>();
  for (const h of d.hotspots) {
    if (objects.has(h.object)) throw new SceneError(`two hotspots for ${h.object}`);
    objects.add(h.object);
  }
  const points: Record<string, Px> = {};
  for (const [name, p] of Object.entries(d.entries)) {
    if (objects.has(name)) throw new SceneError(`entry ${name} has a hotspot's name`);
    points[name] = { x: p.x, y: p.y };
  }
  for (const h of d.hotspots) if (h.walkTo) points[h.object] = { x: h.walkTo.x, y: h.walkTo.y };
  const markers = Object.fromEntries(Object.entries(points).map(([name, p]) => [name, projection.toWorld(p.x, p.y)]));

  const regions = floor.map((f): RoomRegion => ({
    name: f.region, walkable: f.open, type: f.open ? 1 : 0,
    points: f.points.map(p => projection.toWorld(p.x, p.y)),
    triangles: triangulate(f.points).triangles,
  }));

  const hotspots = d.hotspots.map((h): Hotspot => {
    const [x0, y0, x1, y1] = h.rect;
    const left = Math.min(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    // (as roomFile sizes them: a walker is drawn at the floor's scale, so its pixels are full-scale metres; scenery's are the floor's, at its row)
    const m = h.kind === 'character' ? projection.params.metersPerPixel : projection.unitsPerPixel(bottom);
    const size = (px: number) => (px > 0 ? round3(px * m) : DEFAULT_SIZE);
    return {
      object: h.object,
      at: projection.toWorld(left + Math.abs(x1 - x0) / 2, bottom),
      width: size(Math.abs(x1 - x0)),
      height: size(bottom - top),
      depth: HOTSPOT_DEPTH,
      pickable: true,
      kind: ROOM_KINDS[h.kind],
      rect: [...h.rect],
      order: bottom,
    };
  });

  const editor: EditorNotes = {
    scale: click ? null : d.scale,
    points,
    beams: d.hotspots.filter(h => h.kind === 'beam').map(h => h.object),
  };
  const items = d.hotspots.filter(h => h.kind === 'item').map(h => h.object);
  if (items.length > 0) editor.items = items;
  if (d.depth) editor.depth = structuredClone(d.depth);
  const screen: ScreenDef = {
    id: d.id,
    ...(wide ? { width } : {}),
    markers,
    pixelMetric: { ...projection.fit(), floor: pixelFloor },
    ...(floor.length > 0 ? { regions: Object.fromEntries(floor.map(f => [f.region, f.open])) } : {}),
    world: d.world,
    ...(click ? { startup: { closeup: true } } : {}),
  };
  const room: RoomFile = {
    generated: 'apps/editor',
    editor,
    screen: d.id,
    world: d.world,
    // (the plate is presentation art)
    background: null,
    projection: projection.params,
    camera: projection.camera(),
    regions,
    markers,
    hotspots,
  };
  return { screen, room };
}

/** The draft buildScene wrote these files from (pixels from the editor's notes, or, without them, from the metres). */
export function readScene(screen: ScreenDef, room: RoomFile): SceneDraft {
  const projection = new PixelProjection(screen.pixelMetric ?? room.projection);
  const notes = room.editor;
  const pixel = (name: string, at: Vec2): Px => {
    const p = notes?.points[name] ?? projection.toPixel(at);
    return { x: p.x, y: p.y };
  };
  const click = screen.startup?.closeup === true;
  const pixelFloor = click ? [] : screen.pixelMetric?.floor ?? [];
  const objects = new Set(room.hotspots.map(h => h.object));
  return {
    id: screen.id,
    world: screen.world ?? room.world,
    kind: click ? 'click' : 'walkable',
    ...(!click && screen.width !== undefined && screen.width > 640 ? { width: screen.width } : {}),
    scale: click ? null : notes ? notes.scale : scaleFromFloor(pixelFloor),
    ...(!click && screen.pixelMetric?.camera ? { camera: { ...screen.pixelMetric.camera } } : {}),
    ...(notes?.depth ? { depth: structuredClone(notes.depth) } : {}),
    floor: pixelFloor.map(f => ({
      region: f.region,
      points: f.points.map(p => ({ x: p.x, y: p.y })),
      open: screen.regions?.[f.region] ?? true,
    })),
    entries: Object.fromEntries(Object.entries(screen.markers).filter(([name]) => !objects.has(name)).map(([name, at]) => [name, pixel(name, at)])),
    hotspots: room.hotspots.map((h): DraftHotspot => {
      const walkTo = screen.markers[h.object];
      return {
        object: h.object,
        kind: h.kind === 'walker' ? 'character'
          : h.kind === 'transition' ? (notes?.beams.includes(h.object) ? 'beam' : 'exit')
          : notes?.items?.includes(h.object) ? 'item' : 'look',
        rect: [...h.rect],
        ...(walkTo ? { walkTo: pixel(h.object, walkTo) } : {}),
      };
    }),
  };
}

/**
 * A screen's entry points, in marker order: its markers but those its objects stand at (`at`) and its entries' team
 * slots (`<entry>.1` to `.3`, entranceSlotName's places for the rest of the team).
 */
export function entryPoints(screen: { id: string; markers: Record<string, unknown> }, objects: Record<string, ObjectDef>): string[] {
  const at = new Set(Object.values(objects).filter(o => o.screen === screen.id && o.at).map(o => o.at));
  const slot = (m: string) => {
    const base = /^(.+)\.\d+$/.exec(m)?.[1];
    return base !== undefined && Object.hasOwn(screen.markers, base);
  };
  return Object.keys(screen.markers).filter(m => !at.has(m) && !slot(m));
}

/** The projection buildScene fits the scene's floor with. */
function fit(floor: SceneDraft['floor'], scaleAt: (y: number) => number, click: boolean, camera: SceneCamera | undefined): ReturnType<typeof fitProjection> {
  const polygons: ScalePolygon[] = floor.map(f => ({ type: f.open ? 1 : 0, points: f.points, distances: f.points.map(p => scaleAt(p.y)) }));
  return fitProjection(polygons, click ? { kind: 'flat' } : camera ? { camera } : {});
}

/** A scene's name as the editor shows it: 'ready room' for 'ship.ready-room'. */
export const sceneName = (id: string): string => id.slice(id.indexOf('.') + 1).replace(/[-_]/g, ' ');

/**
 * How many pixels a metre is at the row, by the scene's scale (as the game sizes the floor there: rows above the floor's
 * back edge as on it), or null on a click scene or a walkable one whose scale isn't set.
 */
export function pixelsPerMetreAt(d: SceneDraft, row: number): number | null {
  if (d.kind === 'click' || !d.scale) return null;
  const floor = d.floor.map(f => ({ ...f, points: f.points.map(p => ({ x: Math.round(p.x), y: Math.round(p.y) })) }));
  return 1 / fit(floor, scaleLine(d.scale), false, d.camera).unitsPerPixel(row);
}

/** The scale figures' line at row y, unclamped; null on a click scene or without figures (or with both on one row). */
export function figureScaleAt(d: SceneDraft, y: number): number | null {
  if (d.kind === 'click' || !d.scale || d.scale.near.y === d.scale.far.y) return null;
  return scaleLine(d.scale)(y);
}

/** Scale at a row: the line through the two figures, or full scale everywhere without them. Throws if they share a row. */
export function scaleLine(scale: SceneDraft['scale']): (y: number) => number {
  if (!scale) return () => 256;
  const { near, far } = scale;
  if (near.y === far.y) throw new SceneError(`the near and far scale figures are both on row ${near.y}`);
  const slope = (near.scale - far.scale) / (near.y - far.y);
  return y => near.scale + (y - near.y) * slope;
}

/** Without the editor's notes: figures at the floor's lowest and highest corners, with their scales. */
function scaleFromFloor(floor: PixelPolygon[]): SceneDraft['scale'] {
  const corners = floor.flatMap(f => f.points);
  if (corners.length === 0) return null;
  const near = corners.reduce((a, b) => (b.y > a.y ? b : a));
  const far = corners.reduce((a, b) => (b.y < a.y ? b : a));
  return { near: { y: near.y, scale: near.scale }, far: { y: far.y, scale: far.scale } };
}

/** Throws unless the width is one a scene can be: a whole number of pixels from the view's 640 to MAX_SCENE_WIDTH. */
export function checkWidth(width: number): void {
  if (!Number.isInteger(width) || width < 640 || width > MAX_SCENE_WIDTH) {
    throw new SceneError(`a scene's width is a whole number of pixels from 640 to ${MAX_SCENE_WIDTH}: not ${width}`);
  }
}

function checkFloor(floor: SceneDraft['floor']): void {
  const names = new Set<string>();
  for (const { region, points } of floor) {
    if (names.has(region)) throw new SceneError(`two floor polygons are named ${region}`);
    names.add(region);
    if (points.length < 3) throw new SceneError(`floor polygon ${region} has ${points.length} points; it needs at least three`);
    const crossing = selfCrossing(points);
    if (crossing) throw new SceneError(`floor polygon ${region} crosses itself (edges ${crossing[0]} and ${crossing[1]})`);
    const { triangles, left } = triangulate(points);
    if (left > 0 || triangles.length === 0) throw new SceneError(`floor polygon ${region} can't be triangulated (it has no area)`);
  }
}

