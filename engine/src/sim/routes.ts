// SPDX-License-Identifier: GPL-3.0-or-later
/** A background character's walk round its route: the legs it takes over the floor, and how far along them it is. */
import type { Projection } from '../content/projection';
import type { GameContent, ObjectDef, RouteDef, RoutePoint, Vec2 } from '../content/types';
import { TICKS_PER_SECOND } from './clock';
import { distance } from './geometry';
import { metricProjection, screenFloor, screenPixels, walkFloorOf } from './pixels';
import type { WorldState } from './state';
import type { Px, WalkFloor } from './walkFloor';
import type { World } from './world';

/** m/s of a route without `speed`: an ordinary walking pace (routes don't follow the team's walking speed). */
export const ROUTE_SPEED = 1.4;

export interface RouteState {
  /** The point it last reached (or started at). */
  at: number;
  /** Ticks since then: the first waitTicks of them waiting, the rest walking the leg to the next point. */
  ticks: number;
  stopped?: true;
}

export interface RouteLeg {
  /** World metres; the first is the leg's start. */
  points: Vec2[];
  length: number;
}

export interface RoutePath {
  /** Each point, on the floor. */
  stops: Vec2[];
  /** From each point to the next; null where there is no next. */
  legs: (RouteLeg | null)[];
}

export function initialRouteState(route: RouteDef): RouteState {
  return { at: route.start ?? 0, ticks: 0 };
}

/**
 * A loaded save's route progress, made to fit the game's routes as they are now: progress is kept while its point is
 * still one of the route's, else the route starts again; a route the save has nothing of starts; the rest is dropped.
 * Positions stay as saved (the first tick on the screen puts a restarted route's object on its point).
 */
export function reconcileRoutes(state: WorldState, c: GameContent): void {
  const routes: Record<string, RouteState> = {};
  for (const { id, route } of Object.values(c.objects)) {
    if (!route) continue;
    const saved = state.routes?.[id];
    routes[id] = saved && saved.at < route.points.length ? saved : initialRouteState(route);
  }
  if (Object.keys(routes).length > 0) state.routes = routes;
  else delete state.routes;
}

export function nextPoint(route: RouteDef, i: number): number | null {
  if (i + 1 < route.points.length) return i + 1;
  return route.loop ? 0 : null;
}

export function waitTicks(point: RoutePoint): number {
  return Math.round((point.wait ?? 0) * TICKS_PER_SECOND);
}

export function legTicks(leg: RouteLeg | null, speed: number): number {
  // (a whole number of ticks that rounding has put a hair over is not another tick)
  return leg ? Math.ceil((leg.length * TICKS_PER_SECOND) / speed - 1e-9) : 0;
}

/**
 * The route over the floor as it is now, in world metres. A point off the floor is moved to the nearest walkable one.
 *
 * Two cases are accepted where a character jumps. On a floor that a closed region splits, a leg ends as close as the
 * floor gets to its point, and the character jumps to the point on arriving. And `alter at` followed by `route: true`
 * puts it back on its route from wherever it was moved to.
 */
export function routePath(route: RouteDef, floor: WalkFloor, p: Projection): RoutePath {
  const world = (q: Px) => p.toWorld(q.x, q.y);
  const on = route.points.map(q => floor.nearestWalkable(q));
  const stops = on.map(world);
  const legs = route.points.map((_, i) => {
    const next = nextPoint(route, i);
    if (next === null) return null;
    const points = [stops[i]!, ...(floor.findPath(on[i]!, route.points[next]!) ?? []).map(world)];
    const length = points.slice(1).reduce((sum, q, k) => sum + distance(points[k]!, q), 0);
    return { points, length };
  });
  return { stops, legs };
}

/** The state `ticks` later, as a new object. A route that doesn't loop counts no further than its last point's wait. */
export function advanceRoute(route: RouteDef, path: RoutePath, s: RouteState, ticks: number): RouteState {
  if (s.stopped) return { ...s };
  const speed = route.speed ?? ROUTE_SPEED;
  let { at, ticks: since } = s;
  let left = ticks;
  while (left > 0) {
    const next = nextPoint(route, at);
    const wait = waitTicks(route.points[at]!);
    if (next === null) {
      since = Math.min(wait, since + left);
      break;
    }
    // (arriving takes a tick, even over a leg of no length)
    const need = Math.max(1, wait + legTicks(path.legs[at]!, speed) - since);
    if (left < need) {
      since += left;
      break;
    }
    left -= need;
    at = next;
    since = 0;
  }
  return { at, ticks: since };
}

export function routePosition(route: RouteDef, path: RoutePath, s: RouteState): Vec2 {
  const leg = path.legs[s.at];
  const walked = s.ticks - waitTicks(route.points[s.at]!);
  if (!leg || walked <= 0) return { ...path.stops[s.at]! };
  let left = Math.min(leg.length, (walked * (route.speed ?? ROUTE_SPEED)) / TICKS_PER_SECOND);
  for (let i = 1; i < leg.points.length; i++) {
    const a = leg.points[i - 1]!;
    const b = leg.points[i]!;
    const length = distance(a, b);
    if (left < length) return { x: a.x + ((b.x - a.x) * left) / length, z: a.z + ((b.z - a.z) * left) / length };
    left -= length;
  }
  return { ...leg.points.at(-1)! };
}

/** The point it is waiting at: one with a wait, while that lasts, or the end of a route that doesn't loop. */
export function routeWaitingAt(route: RouteDef, s: RouteState): number | null {
  if (nextPoint(route, s.at) === null) return s.at;
  const wait = waitTicks(route.points[s.at]!);
  return wait > 0 && s.ticks <= wait ? s.at : null;
}

/**
 * Where a routed object starts: its start point, on its screen's floor as the screen starts (its open regions). Null
 * without a route, a screen, a pixel metric or a floor to stand on.
 */
export function routeStartPos(c: GameContent, def: ObjectDef): Vec2 | null {
  if (!def.route || !def.screen) return null;
  const screen = c.screens[def.screen];
  const metric = screen?.pixelMetric;
  if (!metric) return null;
  const floor = walkFloorOf(metric, screen.regions ?? {});
  if (floor.empty) return null;
  const on = floor.nearestWalkable(def.route.points[def.route.start ?? 0]!);
  return metricProjection(metric).toWorld(on.x, on.y);
}

/**
 * Whether something holds a routed object where it is: an action on it (the leader walks up to where it is), a walk
 * something else has it on, being down, or a cutscene playing that one of its cues names (it stands still for the whole
 * cutscene, the same played or skipped, and goes on from there after).
 */
export function routeHeld(world: World, id: string): boolean {
  return world.actedOn(id) || world.isWalking(id) || world.isIncapacitated(id) || world.cutscene?.named.has(id) === true;
}

/** Stops an object's route, as moving it does (alter's `at`): it would walk it off again. `alter: { route: true }` starts it again. */
export function stopRoute(world: World, id: string): void {
  const progress = world.state.routes?.[id];
  if (progress) progress.stopped = true;
}

/** The routes over each floor (one for each pixel metric and set of open regions). Not saved: they are worked out again. */
const paths = new WeakMap<WalkFloor, WeakMap<RouteDef, RoutePath>>();

function pathOver(route: RouteDef, floor: WalkFloor, p: Projection): RoutePath {
  let byRoute = paths.get(floor);
  if (!byRoute) {
    byRoute = new WeakMap();
    paths.set(floor, byRoute);
  }
  let path = byRoute.get(route);
  if (!path) {
    path = routePath(route, floor, p);
    byRoute.set(route, path);
  }
  return path;
}

/**
 * One tick of every route on the current screen, on a screen with a pixel metric and a floor: a routed object that is
 * on its own screen (its route's points are that screen's pixels), active, not carried, not stopped and not held goes a
 * tick further along its route, and stands where that puts it.
 */
export function stepRoutes(world: World): void {
  const routes = world.state.routes;
  if (!routes) return;
  const p = screenPixels(world);
  const floor = screenFloor(world);
  if (!p || !floor || floor.empty) return;
  for (const [id, s] of Object.entries(routes)) {
    const def = world.content.objects[id];
    const route = def?.route;
    const o = world.state.objects[id];
    if (!route || !o || !o.active || o.inventory || o.screen !== world.state.screen || o.screen !== def.screen) continue;
    if (s.stopped || routeHeld(world, id)) continue;
    const path = pathOver(route, floor, p);
    const next = advanceRoute(route, path, s, 1);
    routes[id] = next;
    o.pos = routePosition(route, path, next);
  }
}
