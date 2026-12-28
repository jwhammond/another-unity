// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { Projection } from '../content/projection';
import type { ObjectDef, RouteDef, RoutePoint } from '../content/types';
import { DEEP_FLOOR, makeGame, makeWorld, routedExtra, routedWorld } from '../testing/fixture';
import { alter } from './alter';
import { distance } from './geometry';
import type { HeadlessPresenter } from './presenter';
import { advanceRoute, initialRouteState, legTicks, nextPoint, ROUTE_SPEED, routePath, routePosition, routeWaitingAt } from './routes';
import { advance, flush, settle } from './settle';
import { createInitialState } from './state';
import { WalkFloor } from './walkFloor';
import type { ActionContext, World } from './world';

const fit = new Projection(DEEP_FLOOR);
const px = (x: number, y: number) => fit.toWorld(x, y);
const deck = new WalkFloor(DEEP_FLOOR.floor.map(f => f.points));
/** An L of floor: its inside corner, (300, 350), is one of its corners, so the path finder can go round it. */
const ell = new WalkFloor([[[100, 250], [300, 250], [300, 350], [600, 350], [600, 399], [100, 399]].map(([x, y]) => ({ x: x!, y: y!, scale: 128 }))]);
const route = (points: RoutePoint[], more: Partial<RouteDef> = {}): RouteDef => ({ points, loop: true, ...more });

describe('routes', () => {
  it('waits, then walks a leg in the ticks its length takes at the route\'s speed', () => {
    const r = route([{ x: 200, y: 300, wait: 2 }, { x: 400, y: 300 }], { speed: 1 });
    const path = routePath(r, deck, fit);
    expect(path.legs[0]!.length).toBeCloseTo(px(400, 300).x - px(200, 300).x, 3);
    const n = 120 + legTicks(path.legs[0]!, 1);
    expect(advanceRoute(r, path, initialRouteState(r), n - 1)).toEqual({ at: 0, ticks: n - 1 });
    expect(advanceRoute(r, path, initialRouteState(r), n)).toEqual({ at: 1, ticks: 0 });
    expect(routePosition(r, path, { at: 0, ticks: 120 })).toEqual(px(200, 300));
    expect(routePosition(r, path, { at: 0, ticks: 180 }).x).toBeCloseTo(px(200, 300).x + 1, 3);
    expect(routeWaitingAt(r, { at: 0, ticks: 60 })).toBe(0);
    expect(routeWaitingAt(r, { at: 0, ticks: 121 })).toBeNull();
    expect(routeWaitingAt(r, { at: 1, ticks: 0 })).toBeNull();
  });
  it('loops back to its first point, and stays at the last of one that doesn\'t loop', () => {
    const points = [{ x: 200, y: 300 }, { x: 400, y: 300 }];
    expect(nextPoint(route(points), 1)).toBe(0);
    const open = route(points, { loop: false });
    expect(nextPoint(open, 1)).toBeNull();
    const path = routePath(open, deck, fit);
    expect(path.legs[1]).toBeNull();
    const end = advanceRoute(open, path, initialRouteState(open), 10_000);
    expect(end).toEqual({ at: 1, ticks: 0 });
    expect(advanceRoute(open, path, end, 10_000)).toEqual(end);
    expect(routeWaitingAt(open, end)).toBe(1);
    expect(routePosition(open, path, end)).toEqual(px(400, 300));
  });
  it('starts at its start point, and a stopped route goes nowhere', () => {
    const r = route([{ x: 200, y: 300 }, { x: 300, y: 300 }, { x: 400, y: 300 }], { start: 2 });
    expect(initialRouteState(r)).toEqual({ at: 2, ticks: 0 });
    expect(advanceRoute(r, routePath(r, deck, fit), { at: 0, ticks: 5, stopped: true }, 100)).toEqual({ at: 0, ticks: 5, stopped: true });
  });
  it('goes round the floor\'s corner, not across the gap', () => {
    const path = routePath(route([{ x: 150, y: 260 }, { x: 550, y: 380 }]), ell, fit);
    expect(path.legs[0]!.points).toContainEqual(px(300, 350));
  });
  it('starts and ends a leg at the nearest walkable point to one off the floor (Review Focus 3)', () => {
    const r = route([{ x: 150, y: 100 }, { x: 400, y: 300 }]);
    const path = routePath(r, deck, fit);
    const on = deck.nearestWalkable({ x: 150, y: 100 });
    expect(path.stops[0]).toEqual(px(on.x, on.y));
    expect(path.legs[0]!.points[0]).toEqual(path.stops[0]);
    expect(path.legs[1]!.points.at(-1)).toEqual(path.stops[0]);
  });
  it('comes to the same place stepped a tick at a time as in one go, round a loop with waits', () => {
    const r = route([{ x: 200, y: 300, wait: 1 }, { x: 400, y: 260 }, { x: 300, y: 380, wait: 0.5 }], { speed: 2 });
    const path = routePath(r, deck, fit);
    const lap = 60 + 30 + path.legs.reduce((sum, leg) => sum + legTicks(leg, 2), 0);
    const n = Math.round(lap * 2.5);
    let s = initialRouteState(r);
    let wraps = 0;
    for (let i = 0; i < n; i++) {
      const next = advanceRoute(r, path, s, 1);
      if (next.at < s.at) wraps++;
      s = next;
    }
    expect(wraps).toBe(2);
    expect(s).toEqual(advanceRoute(r, path, initialRouteState(r), n));
    expect(routePosition(r, path, s)).toEqual(routePosition(r, path, advanceRoute(r, path, initialRouteState(r), n)));
  });
  it('is partway along the second stretch of a leg that turns a corner', () => {
    const r = route([{ x: 150, y: 260 }, { x: 550, y: 380 }]);
    const path = routePath(r, ell, fit);
    const [a, b, c] = path.legs[0]!.points;
    expect(path.legs[0]!.points).toHaveLength(3);
    const first = distance(a!, b!);
    const ticks = Math.ceil(((first + distance(b!, c!) / 2) * 60) / ROUTE_SPEED);
    const left = (ticks * ROUTE_SPEED) / 60 - first;
    const at = routePosition(r, path, { at: 0, ticks });
    expect(at.x).toBeCloseTo(b!.x + ((c!.x - b!.x) * left) / distance(b!, c!), 6);
    expect(at.z).toBeCloseTo(b!.z + ((c!.z - b!.z) * left) / distance(b!, c!), 6);
  });
  it('gives a copy of where it is, not the path\'s own point', () => {
    const r = route([{ x: 200, y: 300 }, { x: 400, y: 300 }], { loop: false });
    const path = routePath(r, deck, fit);
    routePosition(r, path, { at: 0, ticks: 0 }).x = 1e6;
    routePosition(r, path, { at: 1, ticks: 0 }).x = 1e6;
    routePosition(r, path, { at: 0, ticks: 1e6 }).x = 1e6;
    expect(path.stops[0]).toEqual(px(200, 300));
    expect(path.stops[1]).toEqual(px(400, 300));
    expect(path.legs[0]!.points.at(-1)).toEqual(px(400, 300));
  });
});

describe('routes in the world', () => {
  const log = (w: World) => (w.presenter as HeadlessPresenter).log;

  it('starts a routed object at its start point and walks it on as the world ticks', async () => {
    const w = routedWorld();
    expect(w.obj('extra').pos).toEqual(px(200, 300));
    expect(w.state.routes).toEqual({ extra: { at: 0, ticks: 0 } });
    await advance(w, 1);
    expect(w.obj('extra').pos.x).toBeCloseTo(px(200, 300).x + ROUTE_SPEED, 3);
  });
  it('gives a game without routes no route progress', () => {
    expect('routes' in createInitialState(makeGame([]))).toBe(false);
  });
  it('stands still while it is talked to, and walks on after', async () => {
    const w = routedWorld();
    await advance(w, 1);
    const before = { ...w.obj('extra').pos };
    void w.act('talk', { target: 'extra' });
    await flush();
    for (let i = 0; i < 30; i++) { w.tick(); await flush(); }
    expect(w.busy).toBe(true);
    expect(w.obj('extra').pos).toEqual(before);
    await settle(w);
    await advance(w, 1);
    expect(w.obj('extra').pos).not.toEqual(before);
  });
  it('stays put from the moment the talk starts, so the leader walks up beside it (Review Focus 1)', async () => {
    const w = routedWorld({}, { rules: { talkDistance: 0.5, items: {}, lines: {} } });
    await advance(w, 1);
    const at = { ...w.obj('extra').pos };
    void w.act('talk', { target: 'extra' });
    await flush();
    expect(w.actedOn('extra')).toBe(true);
    for (let i = 0; i < 3000 && w.busy; i++) { w.tick(); await flush(); expect(w.obj('extra').pos).toEqual(at); }
    expect(log(w).some(l => l.startsWith('walk picard'))).toBe(true);
    expect(log(w)).toContain('say extra: Hello.');
    expect(w.actedOn('extra')).toBe(false);
  });
  it.each([
    ['look', { description: { text: 'A crewman.' } }],
    ['use', { on: { use: [{ do: [{ say: { who: 'extra', text: 'Hands off.' } }] }] } }],
  ] as const)('stands still while a %s aimed at it runs, and walks on after (F12)', async (verb, more) => {
    const w = routedWorld(more as Partial<ObjectDef>);
    await advance(w, 1);
    const before = { ...w.obj('extra').pos };
    void w.act(verb, { target: 'extra' });
    await flush();
    for (let i = 0; i < 30; i++) { w.tick(); await flush(); }
    expect(w.busy).toBe(true);
    expect(w.obj('extra').pos).toEqual(before);
    await settle(w);
    await advance(w, 1);
    expect(w.obj('extra').pos).not.toEqual(before);
  });
  it('leaves a routed object to a script that is walking it', async () => {
    const w = routedWorld();
    await advance(w, 1);
    const was = { ...w.state.routes!.extra! };
    const from = { ...w.obj('extra').pos };
    w.walkTo('extra', px(300, 380));
    await flush();
    expect(w.isWalking('extra')).toBe(true);
    for (let i = 0; i < 30; i++) { w.tick(); await flush(); }
    expect(w.isWalking('extra')).toBe(true);
    expect(w.state.routes!.extra).toEqual(was);
    expect(w.obj('extra').pos).toEqual(from);
  });
  it('steps a routed object only on its own screen, never over another\'s floor', async () => {
    const w = routedWorld({ screen: 'hall' });
    // (moved to the room, which has a floor to walk; its route's pixels are the hall's)
    w.obj('extra').screen = 'room';
    const at = { ...w.obj('extra').pos };
    await advance(w, 1);
    expect(w.state.routes!.extra).toEqual({ at: 0, ticks: 0 });
    expect(w.obj('extra').pos).toEqual(at);
  });
  it('stops while it is down and walks on once it is up (Review Focus 4)', async () => {
    const w = routedWorld();
    const down = vi.spyOn(w, 'isIncapacitated').mockImplementation(id => id === 'extra');
    await advance(w, 1);
    expect(w.state.routes!.extra).toEqual({ at: 0, ticks: 0 });
    down.mockRestore();
    await advance(w, 1);
    expect(w.state.routes!.extra!.ticks).toBe(60);
  });
  it('freezes while the team is on another screen and goes on from there on its return (Review Focus 5)', async () => {
    const w = routedWorld();
    await advance(w, 1);
    const was = { ...w.state.routes!.extra! };
    w.jump('hall', 'entry');
    await advance(w, 2);
    expect(w.state.routes!.extra).toEqual(was);
    w.jump('room', 'door');
    await advance(w, 1);
    expect(w.state.routes!.extra!.ticks).toBe(was.ticks + 60);
  });
  it('leaves a routed object where it is on a screen with no pixel metric (Review Focus 5)', async () => {
    const w = makeWorld([routedExtra({ at: 'center' })]);
    await advance(w, 2);
    expect(w.obj('extra').pos).toEqual({ x: 5, z: 5 });
    expect(w.errors).toEqual([]);
  });
  it('stops with alter route false, goes on with route true, and stops where an alter puts it', async () => {
    const w = routedWorld();
    const ctx: ActionContext = { verb: 'use', target: null, who: 'picard', other: null, walked: false };
    await advance(w, 1);
    await alter(w, { object: 'extra', route: false }, ctx);
    const was = { ...w.state.routes!.extra! };
    expect(was.stopped).toBe(true);
    await advance(w, 1);
    expect(w.state.routes!.extra).toEqual(was);
    await alter(w, { object: 'extra', route: true }, ctx);
    await advance(w, 1);
    expect(w.state.routes!.extra).toEqual({ at: was.at, ticks: was.ticks + 60 });
    await alter(w, { object: 'extra', at: 'door' }, ctx);
    await advance(w, 1);
    expect(w.obj('extra').pos).toEqual(w.marker('room', 'door'));
    expect(w.state.routes!.extra!.stopped).toBe(true);
  });
});
