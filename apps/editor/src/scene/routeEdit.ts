// SPDX-License-Identifier: GPL-3.0-or-later
/** A character's route as the editor changes it: each tool's action, the object file it is saved in, and its preview. */
import { parse } from 'yaml';
import {
  advanceRoute, initialRouteState, legTicks, Projection, ROUTE_SPEED, routePath, routePosition, routeSchema, routeWaitingAt,
  TICKS_PER_SECOND, waitTicks, WalkFloor,
  type CrewAction, type CrewPose, type ObjectDef, type RouteDef,
} from '@another-unity/engine';
import type { GameFile } from '../api';
import { ontoFloor, pixel, WIDTH, type FileChange } from '../map/mapEdits';
import { buildScene, SceneError, type Px, type SceneDraft } from '../model/scene';
import { diffInto, editYaml, type YamlEdit } from '../model/yamlEdit';
import { objectFile } from './sceneEdit';

/** A change to a route; `null` clears a field, and one left out stays as it is. */
export type RouteAction =
  | { type: 'add'; at: Px }
  | { type: 'move'; index: number; to: Px }
  | { type: 'remove'; index: number }
  | { type: 'point'; index: number; wait?: number | null; anim?: CrewAction | CrewPose | number | null; face?: number | null }
  | { type: 'options'; loop?: boolean; speed?: number | null; start?: number };

/**
 * The route with the action made, its points on the floor in whole pixels; null once it has no points. A new route (from
 * null, by adding its first point) loops. Throws SceneError for one the engine's files can't hold.
 */
export function applyRoute(d: SceneDraft, route: RouteDef | null, a: RouteAction): RouteDef | null {
  const need = (ok: unknown, why: string): void => {
    if (!ok) throw new SceneError(why);
  };
  const snapped = (p: Px): Px => ontoFloor(d, pixel(p, d.width ?? WIDTH));
  const n: RouteDef = route ? structuredClone(route) : { points: [], loop: true };
  const has = (index: number) => need(n.points[index], `the route has no point ${index}`);
  need(route || a.type === 'add', 'there is no route: add its first point');

  switch (a.type) {
    case 'add':
      n.points.push(snapped(a.at));
      break;
    case 'move':
      has(a.index);
      Object.assign(n.points[a.index]!, snapped(a.to));
      break;
    case 'remove':
      has(a.index);
      n.points.splice(a.index, 1);
      if (n.points.length === 0) return null;
      // (the start stays on its point; without that point it is the first again)
      if (n.start === a.index) delete n.start;
      else if (n.start !== undefined && n.start > a.index) n.start--;
      break;
    case 'point': {
      has(a.index);
      const { type: _, index, ...fields } = a;
      need(fields.wait == null || fields.wait >= 0, `a wait is 0 seconds or more: not ${fields.wait}`);
      need(fields.face == null || (Number.isInteger(fields.face) && fields.face >= 0 && fields.face <= 11), `a facing is a clock from 0 to 11: not ${fields.face}`);
      set(n.points[index]!, fields);
      break;
    }
    case 'options': {
      const { type: _, ...fields } = a;
      need(fields.speed == null || fields.speed > 0, `a speed is more than 0 metres a second: not ${fields.speed}`);
      if (fields.start !== undefined) has(fields.start);
      set(n, fields);
      break;
    }
  }
  // (whatever else the engine's files can't hold)
  const checked = routeSchema.safeParse(n);
  need(checked.success, `not a route: ${checked.error?.issues[0]?.message}`);
  return n;
}

/** Each field given, set on the target; a null one is removed from it. */
function set(target: object, fields: Record<string, unknown>): void {
  const out = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete out[key];
    else if (value !== undefined) out[key] = value;
  }
}

/** The object's file with `route` set, or without it for null; nothing for a file that already says so. */
export function routeFiles(files: Map<string, GameFile>, scene: string, object: string, route: RouteDef | null): FileChange[] {
  const file = objectFile(files, scene, object);
  if (!file) throw new SceneError(`${object} has no object file`);
  const was = (parse(file.text) as ObjectDef).route;
  const edits: YamlEdit[] = [];
  const gone = was && route ? removedPoint(was, route) : -1;
  if (was && gone >= 0) {
    // (its own item goes, so the points after it keep their comments)
    edits.push({ path: ['route', 'points', gone], delete: true });
    diffInto(['route'], { ...was, points: was.points.filter((_, i) => i !== gone) }, route, edits);
  } else {
    diffInto(['route'], was, route ?? undefined, edits);
  }
  return edits.length > 0 ? [{ path: file.path, text: editYaml(file.text, edits) }] : [];
}

/** The index of the one point `now` is without, its others being as they were; -1 if that isn't the change. */
function removedPoint(was: RouteDef, now: RouteDef): number {
  if (now.points.length !== was.points.length - 1) return -1;
  const same = (i: number, j: number) => JSON.stringify(was.points[i]) === JSON.stringify(now.points[j]);
  const gone = was.points.findIndex((_, i) => i === now.points.length || !same(i, i));
  return now.points.every((_, j) => same(j < gone ? j : j + 1, j)) ? gone : -1;
}

/**
 * Where the character is `seconds` after its screen starts, in pixels, and the point it is waiting at (or null), by the
 * engine's own stepping over the draft's open floor. Null on a click scene, or one without a floor to walk on.
 */
export function routePreview(d: SceneDraft, route: RouteDef, seconds: number): { at: Px; waiting: number | null } | null {
  return routePreviewer(d, route)?.(seconds) ?? null;
}

/**
 * routePreview for one draft and route, the scene, its floor and the route's path made once: for a preview that asks
 * every frame. Null where routePreview is.
 */
export function routePreviewer(d: SceneDraft, route: RouteDef): ((seconds: number) => { at: Px; waiting: number | null }) | null {
  if (d.kind === 'click') return null;
  const { screen } = buildScene(d);
  const metric = screen.pixelMetric!;
  const floor = new WalkFloor(metric.floor.filter(f => screen.regions?.[f.region]).map(f => f.points));
  if (floor.empty) return null;
  const projection = new Projection(metric);
  const path = routePath(route, floor, projection);
  const start = initialRouteState(route);
  // (a loop is back at its start, its wait not begun, after a lap: stepping from the start costs a step a stop, so a long
  // preview steps less than a lap)
  const speed = route.speed ?? ROUTE_SPEED;
  const lap = route.loop ? route.points.reduce((sum, p, i) => sum + Math.max(1, waitTicks(p) + legTicks(path.legs[i]!, speed)), 0) : 0;
  return seconds => {
    const ticks = Math.floor(seconds * TICKS_PER_SECOND);
    const state = advanceRoute(route, path, start, lap > 0 ? ticks % lap : ticks);
    const at = projection.toPixel(routePosition(route, path, state));
    return { at: { x: Math.round(at.x), y: Math.round(at.y) }, waiting: routeWaitingAt(route, state) };
  };
}
