// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { decodeU16 } from '@another-unity/engine/view/grey16';
import { selfCrossing } from '@another-unity/lift/floor';
import { BundleError, cameraScaleAt, horizonRow, parseBundle, type RoomBundle } from '@another-unity/rooms/bundle';
import { FIXTURE_DIR, readBundleDir } from '@another-unity/rooms/bundleFs';
import { buildScene, type SceneDraft } from '../model/scene';
import { depthProjection } from './frontMap';
import { cameraFigures, depthDraft, planRoomImport, readRoomFolder } from './roomImport';
import { applyScene } from './sceneEdit';

const FIXTURE_FILES = readBundleDir(FIXTURE_DIR);
const FIXTURE = parseBundle(FIXTURE_FILES);

/** The fixture's files as the browser gives a chosen folder's: each named from the folder, `box.room/<path>`. */
function fixtureFiles(files = FIXTURE_FILES): File[] {
  return [...files].map(([path, bytes]) => {
    const file = new File([new Uint8Array(bytes)], path.slice(path.lastIndexOf('/') + 1));
    Object.defineProperty(file, 'webkitRelativePath', { value: `box.room/${path}` });
    return file;
  });
}

const landing: SceneDraft = {
  id: 'away.landing',
  world: 'away',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [],
};
const clickScene: SceneDraft = { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } }, hotspots: [] };

/** The value, and everything in it, frozen: a write to any of it throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** The fixture as if rendered at width×height, its depth all background and its floor the polygons given (plate px). */
function resized(width: number, height: number, polygons: RoomBundle['floor']['polygons'] = []): RoomBundle {
  return {
    ...FIXTURE,
    camera: { ...FIXTURE.camera, size: [width, height] },
    plateSize: { width, height },
    depth: new Uint16Array(width * height).fill(65535),
    floor: { ...FIXTURE.floor, polygons },
    doors: [],
    meta: { ...FIXTURE.meta, doors: [] },
  };
}

/**
 * The fixture at a wide plate size (Plan 43), built directly: its camera, its plate width×height, a floor out to the
 * plate's right end and its hatch moved there, 52×78 scene px (scene px are plate px · 480 / height).
 */
function wideBundle(width: number, height: number): RoomBundle {
  const k = height / 480;
  const [door] = FIXTURE.doors;
  return {
    ...resized(width, height, [[{ x: 10 * k, y: 300 * k }, { x: width - 10 * k, y: 300 * k }, { x: width - 10 * k, y: 470 * k }, { x: 10 * k, y: 470 * k }]]),
    doors: [{ ...door!, door: { ...door!.door, rect: [width - 120 * k, 20 * k, 26 * k, 39 * k] } }],
  };
}

describe('readRoomFolder', () => {
  it('reads a .room folder as the browser gives it', async () => {
    const b = await readRoomFolder(fixtureFiles());
    expect([b.meta.camera, b.plateSize.width, b.plateSize.height]).toEqual(['view', 160, 120]);
  });

  it("refuses a folder that isn't a room bundle", async () => {
    const files = new Map([...FIXTURE_FILES].filter(([path]) => path !== 'meta.json'));
    await expect(readRoomFolder(fixtureFiles(files))).rejects.toThrow(BundleError);
    await expect(readRoomFolder(fixtureFiles(files))).rejects.toThrow('meta.json is missing');
  });
});

describe('planRoomImport', () => {
  it('takes the camera and the scale from the bundle', () => {
    const plan = planRoomImport(landing, FIXTURE);
    expect(plan.action.camera).toEqual({ focalPx: expect.closeTo(514.682, 2), pitch: expect.closeTo(20, 4) });
    const { near, far } = plan.action.scale!;
    for (const f of [near, far]) expect(f.scale).toBe(Math.round(cameraScaleAt(plan.action.camera!, 1.6, f.y)));
    expect(plan.warnings).toContain("the scale figures were replaced by the camera's");
    // (imported again, the figures are the camera's already)
    expect(planRoomImport(applyScene(landing, plan.action), FIXTURE).warnings).not.toContain("the scale figures were replaced by the camera's");
  });

  it('fits the scene to the camera exactly: its horizon and slope', () => {   // Review Focus 2
    const plan = planRoomImport(landing, FIXTURE);
    const { screen } = buildScene(applyScene(applyScene(landing, plan.action), { type: 'setFloor', polygons: plan.floor }));
    expect(Math.abs(screen.pixelMetric!.horizonY - horizonRow(plan.action.camera!))).toBeLessThan(0.5);
    expect(screen.pixelMetric!.slope / (3.2 * Math.cos(20 * Math.PI / 180) / 1.6)).toBeCloseTo(1, 2);
  });

  it('proposes the bundle\'s floor in scene pixels, and the scene takes it', () => {
    const plan = planRoomImport(landing, FIXTURE);
    expect(plan.floor[0]).toEqual(FIXTURE.floor.polygons[0]!.map(p => ({ x: p.x * 4, y: p.y * 4 })));
    expect(() => buildScene(applyScene(landing, { type: 'setFloor', polygons: plan.floor }))).not.toThrow();
  });

  it('places the figures on the proposed floor\'s rows', () => {
    // (the fixture's floor runs from plate row 42 to 120: scene rows 168 to 480)
    expect(planRoomImport(landing, FIXTURE).action.scale).toEqual(cameraFigures(planRoomImport(landing, FIXTURE).action.camera!, 1.6, { top: 168, bottom: 480 }));
    const bare = planRoomImport(landing, resized(160, 120));
    expect(bare.floor).toEqual([]);
    expect(bare.action.scale).toEqual(cameraFigures(bare.action.camera!, 1.6, { top: 0, bottom: 479 }));
  });

  it('on a click scene takes only the picture and the doors, and says so', () => {   // Review Focus 4
    const plan = planRoomImport(clickScene, FIXTURE);
    expect([plan.action.camera, plan.action.scale, plan.floor, plan.depth]).toEqual([null, null, [], null]);
    expect(plan.warnings).toContain('a click scene: its floor, scale, camera and depth were not taken');
    expect(plan.action.width).toBeUndefined();
    expect(plan.warnings).not.toContain('a click scene stays 640 wide');
    expect(plan.doors.map(d => d.exit)).toEqual(['ship.bridge.door_hatch']);
    const d = applyScene(clickScene, plan.action);
    expect(d.hotspots).toEqual([{ object: 'ship.bridge.door_hatch', kind: 'exit', rect: [268, 20, 372, 176] }]);
  });

  it('makes each door an exit once, however often it is imported', () => {   // Review Focus 5
    const plan = planRoomImport(landing, FIXTURE);
    const twice = applyScene(applyScene(landing, plan.action), plan.action);
    expect(twice.hotspots.filter(h => h.object === 'away.landing.door_hatch')).toHaveLength(1);
  });

  it('names a door\'s exit and mask, in scene pixels and the plate\'s', () => {
    const [door] = planRoomImport(landing, FIXTURE).doors;
    expect(door).toEqual({
      id: 'hatch', exit: 'away.landing.door_hatch', mask: 'away.landing.mask_door_hatch',
      rect: [268, 20, 372, 176], plateRect: [67, 5, 26, 39], frames: FIXTURE.doors[0]!.frames,
    });
  });

  it('hands the depth to the metric import as a .u16 and its .json', async () => {
    const [u16, json] = planRoomImport(landing, FIXTURE).depth!;
    expect([u16!.name, json!.name]).toEqual(['depth.u16', 'depth.json']);
    expect(JSON.parse(await json!.text())).toEqual({ depth_far: 80, w: 640, h: 480 });   // the 160×120 fixture, enlarged
    expect(decodeU16(new Uint8Array(await u16!.arrayBuffer()), 640, 480)[5 * 640 + 9]).toBe(FIXTURE.depth[1 * 160 + 2]);
    expect(planRoomImport(landing, FIXTURE).warnings).toContain('the depth is 160×120: enlarged to 640×480 for the front map');
  });

  it('hands a depth 640 wide or more on as it is', async () => {
    const plan = planRoomImport(landing, resized(800, 600));
    const [u16, json] = plan.depth!;
    expect(JSON.parse(await json!.text())).toEqual({ depth_far: 80, w: 800, h: 600 });
    expect(u16!.size).toBe(800 * 600 * 2);
    expect(plan.warnings.filter(w => w.startsWith('the depth is'))).toEqual([]);
  });

  it('widens the scene to a wide room bundle', () => {   // Plan 43
    const plan = planRoomImport(landing, wideBundle(2048, 960));
    expect(plan.action.width).toBe(1024);
    expect(plan.warnings.some(w => w.includes('not 4:3'))).toBe(false);
    expect(plan.warnings.filter(w => w.includes('left out'))).toEqual([]);
    // (the floor and the door out at the far end, past 640, are kept)
    expect(plan.floor).toEqual([[{ x: 10, y: 300 }, { x: 1014, y: 300 }, { x: 1014, y: 470 }, { x: 10, y: 470 }]]);
    expect(plan.doors.map(d => d.rect)).toEqual([[904, 20, 930, 59]]);
    const d = depthDraft(landing, plan);
    expect(d.width).toBe(1024);
    expect(d.hotspots.map(h => h.rect)).toEqual([[904, 20, 930, 59]]);
    expect(planRoomImport(landing, FIXTURE).action.width).toBe(640);
  });

  it('keeps a click scene 640 wide, saying why', () => {   // F22
    const plan = planRoomImport(clickScene, wideBundle(2048, 960));
    expect(plan.action.width).toBeUndefined();
    expect(plan.warnings).toContain('a click scene stays 640 wide');
    expect(plan.doors).toEqual([]);
    expect(plan.warnings).toContain('door hatch runs past the right edge (x 640): it is left out');
  });

  it('refuses a picture wider than the widest scene, before anything changes', () => {
    // (1200×120 is 4800 wide at 480 rows: squeezed into a 2048 scene, its floor, doors and depth wouldn't lie on the picture)
    const bundle = resized(1200, 120, [[{ x: 10, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 110 }, { x: 10, y: 110 }]]);
    expect(() => planRoomImport(landing, bundle)).toThrow(BundleError);
    expect(() => planRoomImport(landing, bundle)).toThrow("the picture is 1200×120: 4800 wide at the scene's 480 rows, wider than the widest scene (2048)");
    // (the widest that fits: 4096×960 makes a 2048 scene)
    expect(planRoomImport(landing, resized(4096, 960)).action.width).toBe(2048);
    // (a click scene stays 640 wide whatever its picture, and says so)
    expect(planRoomImport(clickScene, bundle).warnings).toContain('a click scene stays 640 wide');
  });

  it('warns that a picture narrower than 4:3 won\'t line up, and takes no depth from it', () => {
    const plan = planRoomImport(landing, resized(120, 120));
    expect(plan.action.width).toBe(640);
    expect(plan.depth).toBeNull();
    expect(plan.warnings).toContain("the picture is 120×120, narrower than 4:3: the scene is 640 wide, so the picture is stretched across it, and its floor and doors won't line up with it");
    expect(plan.warnings).toContain("the picture is 120×120, not 4:3: its depth isn't taken");
    expect(planRoomImport(landing, FIXTURE).warnings.filter(w => w.includes('4:3'))).toEqual([]);
  });

  it('enlarges the depth of a plate narrower than its wide scene to the scene\'s width × 480', async () => {   // F18
    const [, json] = planRoomImport(landing, wideBundle(512, 240)).depth!;
    expect(JSON.parse(await json!.text())).toEqual({ depth_far: 80, w: 1024, h: 480 });
    // (1000×400 makes a 1200 scene: wider than 640, and still narrower than the scene)
    const mid = planRoomImport(landing, resized(1000, 400));
    expect(mid.action.width).toBe(1200);
    const [u16, midJson] = mid.depth!;
    expect(JSON.parse(await midJson!.text())).toEqual({ depth_far: 80, w: 1200, h: 480 });
    expect(u16!.size).toBe(1200 * 480 * 2);
    expect(mid.warnings).toContain('the depth is 1000×400: enlarged to 1200×480 for the front map');
    // (one as wide as its scene goes on as it is)
    const [, full] = planRoomImport(landing, resized(2048, 960)).depth!;
    expect(JSON.parse(await full!.text())).toEqual({ depth_far: 80, w: 2048, h: 960 });
  });

  it('converts a plate that isn\'t 480 tall without making a floor polygon touch itself', () => {
    // (at 720×540 a scene pixel is 1.125 plate px: points half a plate pixel apart can round onto one scene pixel)
    const slot = [{ x: 100, y: 310 }, { x: 600, y: 310 }, { x: 600, y: 530 }, { x: 351.5, y: 530 }, { x: 351.5, y: 360 }, { x: 351, y: 360 }, { x: 351, y: 530 }, { x: 100, y: 530 }];
    const bump = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300.4, y: 150 }, { x: 300, y: 200 }, { x: 100, y: 200 }];
    const waist = [{ x: 500, y: 100 }, { x: 700, y: 100 }, { x: 600.8, y: 200 }, { x: 700, y: 300 }, { x: 500, y: 300 }, { x: 600.3, y: 200 }];
    const plan = planRoomImport(landing, resized(720, 540, [slot, bump, waist]));
    for (const polygon of plan.floor) {
      expect(polygon.every(p => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
      expect(selfCrossing(polygon)).toBeNull();
    }
    expect(() => buildScene(applyScene(landing, { type: 'setFloor', polygons: plan.floor }))).not.toThrow();
    // (the slot's sides round onto one column, and the slot folds away; the bump rounds onto its edge, and stays a corner there)
    expect(plan.floor).toEqual([
      [{ x: 89, y: 276 }, { x: 533, y: 276 }, { x: 533, y: 471 }, { x: 312, y: 471 }, { x: 89, y: 471 }],
      [{ x: 89, y: 89 }, { x: 267, y: 89 }, { x: 267, y: 133 }, { x: 267, y: 178 }, { x: 89, y: 178 }],
    ]);
    // (the waist's two sides round onto one point, where the polygon then touches itself: it is left out, and said where)
    expect(plan.warnings).toContain('the floor at scene (444, 89)-(622, 267) touches itself in whole scene pixels: it is left out');
  });

  it('takes out a fold at the loop\'s start that taking out one at its end leaves', () => {
    // (Z doubles back onto A, and once Z is gone, A doubles back from Y to B)
    const [A, B, C, D, Y, Z] = [{ x: 205, y: 300 }, { x: 202, y: 300 }, { x: 300, y: 400 }, { x: 100, y: 400 }, { x: 200, y: 300 }, { x: 210, y: 300 }];
    const plan = planRoomImport(landing, resized(640, 480, [[A, B, C, D, Y, Z]]));
    expect(plan.floor).toEqual([[B, C, D, Y]]);
    expect(plan.warnings.filter(w => w.startsWith('the floor at'))).toEqual([]);
  });

  it('proposes a floor the scene takes from a 1280×960 plate', () => {
    // (a scene pixel is two plate pixels: each corner a plate pixel off the fixture's, within the plate, lands on a half scene pixel)
    const polygons = FIXTURE.floor.polygons.map(polygon => polygon.map(p => ({ x: Math.min(p.x * 8 + 1, 1280), y: Math.min(p.y * 8 + 1, 960) })));
    const plan = planRoomImport(landing, resized(1280, 960, polygons));
    expect(plan.warnings.filter(w => w.startsWith('the floor at'))).toEqual([]);
    expect(plan.floor).toHaveLength(polygons.length);
    expect(() => buildScene(applyScene(landing, { type: 'setFloor', polygons: plan.floor }))).not.toThrow();
  });

  it('rounds a door at a plate height that isn\'t a multiple of 480 to whole scene pixels, never to nothing', () => {
    const plan = planRoomImport(landing, { ...resized(960, 720), doors: [{ door: { id: 'slit', rect: [301, 99, 1, 31], frames: 0 }, frames: [] }] });
    expect(plan.doors[0]!.rect).toEqual([201, 66, 202, 87]);
    expect(plan.doors[0]!.plateRect).toEqual([301, 99, 1, 31]);
  });

  it('refuses a door whose opening doesn\'t fit in a strip, before anything changes', () => {
    const frames = (n: number) => Array.from({ length: n }, () => new Uint8Array([1]));
    const tall = { ...FIXTURE, doors: [{ door: { id: 'tall', rect: [0, 0, 10, 4100] as [number, number, number, number], frames: 1 }, frames: frames(1) }] };
    expect(() => planRoomImport(landing, tall)).toThrow(BundleError);
    expect(() => planRoomImport(landing, tall)).toThrow("door tall: a door's frames are 10×4100: a strip's cell is at most 4096×4096");
    // (a wide one wraps into rows, and is taken)
    const wide = { ...FIXTURE, doors: [{ door: { id: 'wide', rect: [0, 0, 70, 10] as [number, number, number, number], frames: 70 }, frames: frames(70) }] };
    expect(planRoomImport(landing, wide).doors.map(d => d.id)).toEqual(['wide']);
  });

  it('refuses a camera that isn\'t above the floor', () => {
    expect(() => planRoomImport(landing, { ...FIXTURE, floor: { ...FIXTURE.floor, height: 1.6 } })).toThrow(BundleError);
  });
});

describe('the plan', () => {
  it('leaves the draft it is made on as it was', () => {
    const draft = deepFreeze(structuredClone({ ...landing, camera: { focalPx: 400, pitch: 10 } }));
    const before = structuredClone(draft);
    const plan = planRoomImport(draft, FIXTURE);
    depthDraft(draft, plan);
    depthDraft(draft, planRoomImport(draft, resized(160, 120)));
    expect(draft).toEqual(before);
  });
});

describe('cameraFigures', () => {
  it('keeps the near figure at the last row whose scale is at most 512', () => {   // Review Focus 3
    expect(cameraFigures({ focalPx: 514.682, pitch: 20 }, 1.6, { top: 120, bottom: 470 })).toEqual({ near: { y: 325, scale: 512 }, far: { y: 120, scale: 127 } });
  });

  it('puts the near figure on the floor\'s bottom row when the scale there is under 512, and the far one 40 rows above it at most', () => {
    const sc = { focalPx: 514.682, pitch: 20 };
    const f = cameraFigures(sc, 3, { top: 300, bottom: 400 });
    expect(f.near.y).toBe(400);
    expect(f.far.y).toBe(300);
    expect(cameraFigures(sc, 3, { top: 380, bottom: 400 }).far.y).toBe(360);
    // (never on or above the horizon, ~52.7)
    expect(cameraFigures(sc, 3, { top: 0, bottom: 60 }).far.y).toBe(55);
  });
});

describe('cameraFigures on a floor at the horizon', () => {
  it('refuses a floor on or above the horizon, rather than two figures on one row', () => {
    const sc = { focalPx: 514.682, pitch: 20 };   // (its horizon is on row ~52.7)
    expect(() => cameraFigures(sc, 3, { top: 10, bottom: 50 })).toThrow(BundleError);
    expect(() => cameraFigures(sc, 3, { top: 10, bottom: 50 })).toThrow('the floor is on or above the horizon');
    // (the far figure keeps 2 rows below it: a floor ending 1 row lower has no room for both)
    expect(() => cameraFigures(sc, 3, { top: 50, bottom: 54 })).toThrow('the floor is on or above the horizon');
    expect(cameraFigures(sc, 3, { top: 50, bottom: 56 })).toMatchObject({ near: { y: 56 }, far: { y: 55 } });
    // (a camera tilted up: the horizon is below the picture)
    expect(() => cameraFigures({ focalPx: 514.682, pitch: -30 }, 3, { top: 0, bottom: 479 })).toThrow(BundleError);
    // (a camera a centimetre above the floor: the scale passes 512 within 2 rows of the horizon)
    expect(() => cameraFigures(sc, 0.01, { top: 100, bottom: 400 })).toThrow('the camera is 0.01 m above the floor: too near it for scale figures, as the scale passes 512 within 2 rows of the horizon (row 52.7)');
  });
});

describe('depthDraft', () => {
  it('is the draft the import and its proposed floor leave: what the depth is fitted on', () => {   // F11
    const plan = planRoomImport(landing, FIXTURE);
    const d = depthDraft(landing, plan);
    expect(d.camera).toEqual(plan.action.camera);
    expect(d.scale).toEqual(plan.action.scale);
    expect(d.floor.map(f => f.points)).toEqual(plan.floor);
    expect(depthProjection(d)).not.toHaveProperty('refusal');
    // (without a proposed floor, the scene's own)
    expect(depthDraft(landing, planRoomImport(landing, resized(160, 120))).floor).toEqual(landing.floor);
  });
});
