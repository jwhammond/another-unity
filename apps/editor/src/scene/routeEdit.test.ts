// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  advanceRoute, initialRouteState, objectDefSchema, Projection, routePath, routePosition, TICKS_PER_SECOND, WalkFloor, type RouteDef,
} from '@another-unity/engine';
import { ontoFloor } from '../map/mapEdits';
import { buildScene, SceneError, type SceneDraft } from '../model/scene';
import { applyRoute, routeFiles, routePreview } from './routeEdit';

const deck: SceneDraft = {
  id: 'away.deck', world: 'away', kind: 'walkable', scale: { near: { y: 440, scale: 256 }, far: { y: 260, scale: 128 } },
  floor: [{ region: 'floor', open: true, points: [{ x: 100, y: 250 }, { x: 540, y: 250 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  entries: { arrival: { x: 320, y: 400 } }, hotspots: [{ object: 'away.deck.character', kind: 'character', rect: [300, 300, 340, 400] }],
};

const path = 'objects/away/deck/character.yaml';
const object = (text: string) => new Map([[path, { path, hash: 'h', text }]]);
const HEAD = '# the deck hand\nid: away.deck.character\nname: Character\nscreen: away.deck\n';

describe('applyRoute', () => {
  const three: RouteDef = { points: [{ x: 200, y: 400 }, { x: 300, y: 400 }, { x: 400, y: 400 }], loop: true, start: 2 };

  it('adds points snapped onto the floor in whole pixels; a new route loops', () => {
    expect(applyRoute(deck, null, { type: 'add', at: { x: 320.4, y: 200 } })).toEqual({ points: [ontoFloor(deck, { x: 320, y: 200 })], loop: true });
    expect(applyRoute(deck, three, { type: 'add', at: { x: 250, y: 420 } })!.points[3]).toEqual({ x: 250, y: 420 });
  });

  it("puts points anywhere across a wide scene's width", () => {
    const wide: SceneDraft = { ...deck, width: 1024, floor: [{ region: 'floor', open: true, points: [{ x: 100, y: 250 }, { x: 1020, y: 250 }, { x: 1020, y: 470 }, { x: 40, y: 470 }] }] };
    expect(applyRoute(wide, null, { type: 'add', at: { x: 980, y: 400 } })!.points).toEqual([{ x: 980, y: 400 }]);
    expect(applyRoute(wide, three, { type: 'move', index: 0, to: { x: 1500, y: 460 } })!.points[0]).toEqual({ x: 1020, y: 460 });
    expect(applyRoute(deck, null, { type: 'add', at: { x: 980, y: 400 } })!.points[0]!.x).toBeLessThanOrEqual(640);
  });

  it('moves points, sets and clears a point\'s wait, pose and facing, and removes points', () => {
    const r: RouteDef = three;
    const set = applyRoute(deck, r, { type: 'point', index: 0, wait: 2, anim: 'scan', face: 3 })!;
    expect(set.points[0]).toEqual({ x: 200, y: 400, wait: 2, anim: 'scan', face: 3 });
    expect(applyRoute(deck, set, { type: 'point', index: 0, wait: null })!.points[0]).toEqual({ x: 200, y: 400, anim: 'scan', face: 3 });
    expect(applyRoute(deck, set, { type: 'move', index: 0, to: { x: 210, y: 410 } })!.points[0]).toEqual({ x: 210, y: 410, wait: 2, anim: 'scan', face: 3 });
    expect(applyRoute(deck, r, { type: 'move', index: 1, to: { x: 310, y: 410 } })!.points[1]).toEqual({ x: 310, y: 410 });
    const fewer = applyRoute(deck, r, { type: 'remove', index: 2 })!;
    expect(fewer.points).toHaveLength(2);
    expect(fewer.start).toBeUndefined();
    expect(applyRoute(deck, { points: [{ x: 200, y: 400 }], loop: true }, { type: 'remove', index: 0 })).toBeNull();
    expect(applyRoute(deck, r, { type: 'options', loop: false, speed: 1.1 })).toMatchObject({ loop: false, speed: 1.1 });
    expect(applyRoute(deck, { ...r, speed: 1.1 }, { type: 'options', speed: null })).not.toHaveProperty('speed');
    expect(applyRoute(deck, r, { type: 'options', start: 1 })!.start).toBe(1);
    // (the route given is left as it was)
    expect(r).toEqual({ points: [{ x: 200, y: 400 }, { x: 300, y: 400 }, { x: 400, y: 400 }], loop: true, start: 2 });
  });

  it('sets a pose by its name', () => {
    expect(applyRoute(deck, three, { type: 'point', index: 1, anim: 'kneeling' })!.points[1]!.anim).toBe('kneeling');
    expect(applyRoute(deck, three, { type: 'point', index: 1, anim: 'seated' })!.points[1]!.anim).toBe('seated');
  });

  it('keeps the start on its point when an earlier one goes, and leaves it when a later one does', () => {
    expect(applyRoute(deck, three, { type: 'remove', index: 0 })!.start).toBe(1);
    expect(applyRoute(deck, { ...three, start: 0 }, { type: 'remove', index: 2 })!.start).toBe(0);
  });

  it('refuses a wait below nothing, a speed of 0 and a facing past 11', () => {
    const r: RouteDef = { points: [{ x: 200, y: 400 }], loop: true };
    expect(() => applyRoute(deck, r, { type: 'point', index: 0, wait: -1 })).toThrow(SceneError);
    expect(() => applyRoute(deck, r, { type: 'options', speed: 0 })).toThrow(SceneError);
    expect(() => applyRoute(deck, r, { type: 'point', index: 0, face: 12 })).toThrow(SceneError);
    expect(() => applyRoute(deck, r, { type: 'point', index: 0, anim: 1.5 })).toThrow(SceneError);
  });

  it('refuses an index with no point', () => {
    const r: RouteDef = { points: [{ x: 200, y: 400 }], loop: true };
    expect(() => applyRoute(deck, r, { type: 'move', index: 1, to: { x: 300, y: 400 } })).toThrow(SceneError);
    expect(() => applyRoute(deck, r, { type: 'remove', index: -1 })).toThrow(SceneError);
    expect(() => applyRoute(deck, r, { type: 'options', start: 1 })).toThrow(SceneError);
    expect(() => applyRoute(deck, null, { type: 'point', index: 0, wait: 1 })).toThrow(SceneError);
    expect(() => applyRoute(deck, null, { type: 'options', loop: false })).toThrow(SceneError);
  });
});

describe('routeFiles', () => {
  it('writes the route into the character\'s object file, keeping its comments, and takes it out again', () => {
    const files = object(HEAD);
    const r: RouteDef = { points: [{ x: 200, y: 400, wait: 1 }, { x: 440, y: 400 }], loop: true };
    const [written] = routeFiles(files, 'away.deck', 'away.deck.character', r);
    expect(written!.text).toMatch(/^# the deck hand/);
    expect(objectDefSchema.parse(parse(written!.text!)).route).toEqual(r);
    const [cleared] = routeFiles(object(written!.text!), 'away.deck', 'away.deck.character', null);
    expect(parse(cleared!.text!).route).toBeUndefined();
  });

  const ROUTED = `${HEAD}route:
  loop: true # round and round
  points:
    - { x: 200, y: 400 } # the door
    - { x: 300, y: 400, wait: 2 } # the console
    - { x: 400, y: 400 } # the window
`;

  it('changes only the values edited inside a route', () => {
    const r: RouteDef = { points: [{ x: 200, y: 400 }, { x: 300, y: 400, wait: 3 }, { x: 400, y: 400 }], loop: true };
    const [written] = routeFiles(object(ROUTED), 'away.deck', 'away.deck.character', r);
    expect(written!.text).toBe(ROUTED.replace('wait: 2', 'wait: 3'));
  });

  it('takes out a removed point\'s own line, leaving the others\' comments with them', () => {
    const r: RouteDef = { points: [{ x: 200, y: 400 }, { x: 400, y: 400 }], loop: true };
    const [written] = routeFiles(object(ROUTED), 'away.deck', 'away.deck.character', r);
    expect(written!.text).toBe(ROUTED.replace('    - { x: 300, y: 400, wait: 2 } # the console\n', ''));
  });

  it('changes nothing when the route is as the file has it, and refuses an object without a file', () => {
    expect(routeFiles(object(HEAD), 'away.deck', 'away.deck.character', null)).toEqual([]);
    expect(() => routeFiles(new Map(), 'away.deck', 'away.deck.character', null)).toThrow(SceneError);
  });
});

describe('routePreview', () => {
  const r: RouteDef = { points: [{ x: 200, y: 400, wait: 1 }, { x: 440, y: 400 }], loop: true, speed: 1 };

  it('previews where the engine\'s stepping has the character at a time', () => {
    expect(routePreview(deck, r, 0.5)).toEqual({ at: { x: 200, y: 400 }, waiting: 0 });
    const walking = routePreview(deck, r, 2)!;
    expect(walking.waiting).toBeNull();
    expect(walking.at.y).toBe(400);
    expect(walking.at.x).toBeGreaterThan(200);
    expect(walking.at.x).toBeLessThan(440);
  });

  it('previews a loop long after it began where the engine stepping every lap has it', () => {
    const loop: RouteDef = { points: [{ x: 200, y: 400, wait: 1 }, { x: 440, y: 400 }, { x: 300, y: 300, wait: 0.5 }], loop: true, start: 1 };
    const { screen } = buildScene(deck);
    const metric = screen.pixelMetric!;
    const projection = new Projection(metric);
    const path = routePath(loop, new WalkFloor(metric.floor.map(f => f.points)), projection);
    for (const seconds of [0, 3.25, 1000.5, 2468.1]) {
      const at = projection.toPixel(routePosition(loop, path, advanceRoute(loop, path, initialRouteState(loop), Math.floor(seconds * TICKS_PER_SECOND))));
      expect(routePreview(deck, loop, seconds)!.at).toEqual({ x: Math.round(at.x), y: Math.round(at.y) });
    }
  });

  it('has nothing to preview on a click scene or one without an open floor', () => {
    expect(routePreview({ ...deck, kind: 'click', scale: null, floor: [] }, r, 1)).toBeNull();
    expect(routePreview({ ...deck, floor: [] }, r, 1)).toBeNull();
    expect(routePreview({ ...deck, floor: [{ ...deck.floor[0]!, open: false }] }, r, 1)).toBeNull();
  });
});
