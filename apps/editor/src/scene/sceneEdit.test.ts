// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { parseGame, type GameContent, type ScreenDef } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { buildScene, entryPoints, SceneError, type DraftHotspot, type SceneDraft } from '../model/scene';
import { applyScene, draftOf, sceneFiles, type SceneAction } from './sceneEdit';

const LANDING: SceneDraft = {
  id: 'away.landing',
  world: 'away',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [],
};
const BRIDGE: SceneDraft = { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } }, hotspots: [] };

function gameFiles(): Map<string, GameFile> {
  const files: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } }),
    'objects/crew/captain.yaml': stringify({ id: 'captain', name: 'Captain', screen: null, crew: true }),
  };
  for (const d of [LANDING, BRIDGE]) {
    const { screen, room } = buildScene(d);
    const path = d.id.replace('.', '/');
    files[`screens/${path}.yaml`] = `# ${d.id}, as the editor drew it.\n${stringify(screen)}`;
    files[`rooms/${path}.json`] = `${JSON.stringify(room, null, 2)}\n`;
  }
  return new Map(Object.entries(files).map(([path, text]) => [path, { path, text, hash: `h-${path}` }]));
}

const contentOf = (files: Map<string, GameFile>): GameContent =>
  parseGame([...files.values()].filter(f => f.path.endsWith('.yaml')).map(({ path, text }) => ({ path, text })));

/** The files with the changes made (a null text deletes one). */
function apply(files: Map<string, GameFile>, changes: { path: string; text: string | null }[]): Map<string, GameFile> {
  const out = new Map(files);
  for (const { path, text } of changes) {
    if (text === null) out.delete(path);
    else out.set(path, { path, text, hash: 'new' });
  }
  return out;
}

const run = (d: SceneDraft, ...actions: SceneAction[]) => actions.reduce(applyScene, d);
const box = (rect: [number, number, number, number], kind: DraftHotspot['kind'] = 'look'): SceneAction => ({ type: 'hotspot', rect, kind });

describe('applyScene', () => {
  it('closing a floor with three or more points adds an open region', () => {
    const d = run(LANDING,
      { type: 'floorPoint', at: { x: 100.4, y: 200.6 } },
      { type: 'floorPoint', at: { x: 200, y: 200 } },
      { type: 'floorPoint', at: { x: 150, y: 260 } });
    expect(d.drawing).toEqual([{ x: 100, y: 201 }, { x: 200, y: 200 }, { x: 150, y: 260 }]);
    expect(d.floor).toEqual(LANDING.floor);
    const closed = applyScene(d, { type: 'floorClose' });
    expect(closed.drawing).toBeUndefined();
    expect(closed.floor.at(-1)).toEqual({ region: 'floor', open: true, points: [{ x: 100, y: 201 }, { x: 200, y: 200 }, { x: 150, y: 260 }] });
    // (the draft it was made from is unchanged)
    expect(LANDING.floor).toHaveLength(1);
  });

  it('a corner on the last one is not added again', () => {
    const d = run(LANDING, { type: 'floorPoint', at: { x: 100, y: 200 } }, { type: 'floorPoint', at: { x: 100.2, y: 199.8 } });
    expect(d.drawing).toEqual([{ x: 100, y: 200 }]);
  });

  it('closing with two points throws', () => {
    const d = run(LANDING, { type: 'floorPoint', at: { x: 100, y: 200 } }, { type: 'floorPoint', at: { x: 200, y: 200 } });
    expect(() => applyScene(d, { type: 'floorClose' })).toThrow(SceneError);
  });

  it('refuses a vertex move that makes a floor polygon cross itself', () => {
    expect(() => applyScene(LANDING, { type: 'moveVertex', region: 'ground', index: 0, to: { x: 620, y: 400 } })).toThrow(SceneError);
  });

  it('a hotspot drawn on a click scene has no walkTo', () => {
    const d = applyScene(BRIDGE, box([300, 100, 200, 180]));
    expect(d.hotspots).toEqual([{ object: 'ship.bridge.hotspot', kind: 'look', rect: [200, 100, 300, 180] }]);
    expect(() => applyScene(d, { type: 'walkTo', object: 'ship.bridge.hotspot', at: { x: 250, y: 200 } })).toThrow(SceneError);
  });

  it("a hotspot on a walkable scene is walked to on the floor below its bottom's middle", () => {
    const d = run(LANDING, box([200, 150, 260, 250]), box([300, 150, 360, 250]));
    expect(d.hotspots.map(h => h.object)).toEqual(['away.landing.hotspot', 'away.landing.hotspot_2']);
    // (its bottom's middle, (230, 250), is above the floor's back edge)
    expect(d.hotspots[0].walkTo).toEqual({ x: 230, y: 300 });
    const moved = applyScene(d, { type: 'moveHotspot', object: 'away.landing.hotspot', rect: [210, 260, 270, 360] });
    expect(moved.hotspots[0]).toMatchObject({ rect: [210, 260, 270, 360], walkTo: { x: 240, y: 410 } });
  });

  it('entry names are unique (a second "arrival" becomes "arrival_2")', () => {
    const d = applyScene(LANDING, { type: 'entry', name: 'arrival', at: { x: 200, y: 420 } });
    expect(d.entries.arrival).toEqual(LANDING.entries.arrival);
    expect(d.entries.arrival_2).toEqual({ x: 200, y: 420 });
    expect(() => applyScene(LANDING, { type: 'entry', name: 'Arrival!', at: { x: 200, y: 420 } })).toThrow(SceneError);
  });

  it("a new entry has its team's slots beside it on the floor, which move and go with it", () => {
    // (near the floor's right edge: the slot 80 to its right would be off it)
    const d = applyScene(LANDING, { type: 'entry', name: 'gate', at: { x: 560, y: 420 } });
    expect(d.entries).toMatchObject({ gate: { x: 560, y: 420 }, 'gate.1': { x: 600, y: 420 }, 'gate.2': { x: 520, y: 420 }, 'gate.3': { x: 600, y: 420 } });
    const moved = applyScene(d, { type: 'moveEntry', name: 'gate', to: { x: 300, y: 380 } });
    expect(moved.entries).toMatchObject({ gate: { x: 300, y: 380 }, 'gate.1': { x: 340, y: 380 }, 'gate.2': { x: 260, y: 380 }, 'gate.3': { x: 340, y: 380 } });
    const gone = applyScene(moved, { type: 'delete', target: { entry: 'gate' } });
    expect(Object.keys(gone.entries)).toEqual(['arrival']);
  });

  it('places an item: a hotspot of its own id, walked to just below it on the floor; placing it again moves it', () => {
    const d = applyScene(LANDING, { type: 'placeItem', item: 'rod', rect: [300, 200, 320, 230] });
    // (its bottom middle, (310, 230), is above the floor: the walk-to point is on its back edge)
    expect(d.hotspots).toEqual([{ object: 'rod', kind: 'item', rect: [300, 200, 320, 230], walkTo: { x: 310, y: 300 } }]);
    const again = applyScene(d, { type: 'placeItem', item: 'rod', rect: [100, 400, 120, 430] });
    expect(again.hotspots).toEqual([{ object: 'rod', kind: 'item', rect: [100, 400, 120, 430], walkTo: { x: 110, y: 442 } }]);
    expect(applyScene(BRIDGE, { type: 'placeItem', item: 'rod', rect: [100, 100, 120, 130] }).hotspots)
      .toEqual([{ object: 'rod', kind: 'item', rect: [100, 100, 120, 130] }]);
    // (an item isn't drawn as a box)
    expect(() => applyScene(LANDING, box([1, 1, 50, 50], 'item'))).toThrow(SceneError);
  });

  it('takes a figure up to twice full size, and no more', () => {
    expect(applyScene(LANDING, { type: 'scale', which: 'near', y: 460, scale: 512 }).scale?.near).toEqual({ y: 460, scale: 512 });
    expect(() => applyScene(LANDING, { type: 'scale', which: 'near', y: 460, scale: 513 }))
      .toThrow("a figure's scale is a whole number from 1 to 512 (twice full size): not 513");
  });

  /** LANDING 1024 wide, its ground reaching x 1020. */
  const wide = (): SceneDraft => ({
    ...structuredClone(LANDING),
    width: 1024,
    floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 1020, y: 300 }, { x: 1020, y: 470 }, { x: 40, y: 470 }] }],
  });

  it("lets points reach the scene's width, and no further", () => {
    expect(applyScene(wide(), { type: 'entry', name: 'east', at: { x: 1010, y: 400 } }).entries.east!.x).toBe(1010);
    expect(applyScene(LANDING, { type: 'entry', name: 'east', at: { x: 1010, y: 400 } }).entries.east!.x).toBeLessThanOrEqual(640);
    // (every tool's points: a box, a floor corner, a polygon being drawn)
    expect(applyScene(wide(), box([900, 100, 1100, 200])).hotspots[0].rect).toEqual([900, 100, 1024, 200]);
    expect(applyScene(LANDING, box([500, 100, 1100, 200])).hotspots[0].rect).toEqual([500, 100, 640, 200]);
    expect(applyScene(wide(), { type: 'moveVertex', region: 'ground', index: 1, to: { x: 1500, y: 300 } }).floor[0].points[1]).toEqual({ x: 1024, y: 300 });
    expect(applyScene(wide(), { type: 'floorPoint', at: { x: 700.4, y: 100 } }).drawing).toEqual([{ x: 700, y: 100 }]);
  });

  it('widens a walkable scene, and a width of 640 is no width at all', () => {
    expect(applyScene(LANDING, { type: 'width', width: 1280 }).width).toBe(1280);
    const narrowed = applyScene(wide(), { type: 'width', width: 640 + 380 });
    expect(narrowed.width).toBe(1020);
    const back = applyScene({ ...wide(), floor: structuredClone(LANDING.floor) }, { type: 'width', width: 640 });
    expect(back).toEqual(LANDING);
    expect('width' in back).toBe(false);
  });

  it('refuses to narrow a scene past what lies in it', () => {
    const wideScene = applyScene(wide(), { type: 'entry', name: 'east', at: { x: 950, y: 400 } });
    expect(() => applyScene(wideScene, { type: 'width', width: 640 })).toThrow('entry east lies past x 640: move it first');
    expect(() => applyScene(BRIDGE, { type: 'width', width: 1024 })).toThrow('a click scene is 640 wide');
    // (the floor, and then a hotspot, once nothing else is in the way)
    expect(() => applyScene(wide(), { type: 'width', width: 1000 })).toThrow('floor polygon ground lies past x 1000: move it first');
    const boxed = applyScene({ ...wide(), floor: structuredClone(LANDING.floor) }, box([700, 100, 760, 200]));
    expect(() => applyScene(boxed, { type: 'width', width: 720 })).toThrow('away.landing.hotspot lies past x 720: move it first');
    expect(applyScene(boxed, { type: 'width', width: 760 }).width).toBe(760);
    // (a polygon still being drawn, Floor's or Mask's)
    const drawing: SceneDraft = { ...structuredClone(LANDING), width: 1024, drawing: [{ x: 100, y: 100 }, { x: 900, y: 100 }] };
    expect(() => applyScene(drawing, { type: 'width', width: 640 })).toThrow('the polygon being drawn lies past x 640: finish or drop it first');
    expect(applyScene(drawing, { type: 'width', width: 900 }).width).toBe(900);
  });

  it('takes a width that is a whole number of pixels from 640 to 2048', () => {
    for (const width of [639, 2049, 1000.5, Number.NaN]) {
      expect(() => applyScene(wide(), { type: 'width', width })).toThrow(`a scene's width is a whole number of pixels from 640 to 2048: not ${width}`);
    }
    expect(applyScene(wide(), { type: 'width', width: 2048 }).width).toBe(2048);
  });

  it('a click scene has no floor or scale figures', () => {
    expect(() => applyScene(BRIDGE, { type: 'floorPoint', at: { x: 1, y: 2 } })).toThrow(SceneError);
    expect(() => applyScene(BRIDGE, { type: 'scale', which: 'far', y: 200, scale: 100 })).toThrow(SceneError);
  });
});

describe('sceneFiles', () => {
  it('writes the screen (keeping its text), the room and a stub object for a new hotspot', () => {
    const files = gameFiles();
    const d = applyScene(LANDING, box([200, 150, 260, 250]));
    const changes = sceneFiles(d, contentOf(files), files);
    expect(changes.map(c => c.path).sort()).toEqual(['objects/away/landing/hotspot.yaml', 'rooms/away/landing.json', 'screens/away/landing.yaml']);
    const after = apply(files, changes);
    expect(after.get('screens/away/landing.yaml')!.text).toMatch(/^# away.landing, as the editor drew it\./);
    const c = contentOf(after);
    expect(c.objects['away.landing.hotspot']).toEqual({ id: 'away.landing.hotspot', name: 'Hotspot', screen: 'away.landing', at: 'away.landing.hotspot' });
    expect(entryPoints(c.screens['away.landing'], c.objects)).toEqual(['arrival']);
    expect(draftOf(after, 'away.landing').hotspots).toEqual(d.hotspots);
  });

  it('deleting a hotspot removes its object file from sceneFiles', () => {
    let files = gameFiles();
    const drawn = applyScene(LANDING, box([200, 150, 260, 250], 'exit'));
    files = apply(files, sceneFiles(drawn, contentOf(files), files));
    expect(files.has('objects/away/landing/exit.yaml')).toBe(true);
    const d = applyScene(draftOf(files, 'away.landing'), { type: 'delete', target: { object: 'away.landing.exit' } });
    const changes = sceneFiles(d, contentOf(files), files);
    expect(changes).toContainEqual({ path: 'objects/away/landing/exit.yaml', text: null });
    const after = apply(files, changes);
    const c = contentOf(after);
    expect(c.objects['away.landing.exit']).toBeUndefined();
    expect(c.screens['away.landing'].markers['away.landing.exit']).toBeUndefined();
  });

  it("a walk-to point given to a hotspot without one sets its object's at", () => {
    let files = gameFiles();
    // (a hand-written object, as a hotspot without a walk-to point)
    files.set('objects/away/landing/rock.yaml', { path: 'objects/away/landing/rock.yaml', text: 'id: away.landing.rock\nname: Rock\nscreen: away.landing\n', hash: 'h' });
    const rock = { ...LANDING, hotspots: [{ object: 'away.landing.rock', kind: 'look' as const, rect: [100, 320, 140, 360] as [number, number, number, number] }] };
    files = apply(files, sceneFiles(rock, contentOf(files), files));
    const d = applyScene(draftOf(files, 'away.landing'), { type: 'walkTo', object: 'away.landing.rock', at: { x: 120, y: 380 } });
    const c = contentOf(apply(files, sceneFiles(d, contentOf(files), files)));
    expect(c.objects['away.landing.rock']).toMatchObject({ name: 'Rock', at: 'away.landing.rock' });
  });

  it('setting the far scale refits on save', () => {
    const files = gameFiles();
    const d = applyScene(LANDING, { type: 'scale', which: 'far', y: 300, scale: 100 });
    expect(d.scale?.far).toEqual({ y: 300, scale: 100 });
    const changes = sceneFiles(d, contentOf(files), files);
    const room = JSON.parse(changes.find(c => c.path === 'rooms/away/landing.json')!.text!) as RoomFile;
    const before = JSON.parse(files.get('rooms/away/landing.json')!.text) as RoomFile;
    expect(room.projection).not.toEqual(before.projection);
    expect(room.projection).toEqual(buildScene(d).room.projection);
    expect(room.editor?.scale?.far).toEqual({ y: 300, scale: 100 });
    const screen = parse(changes.find(c => c.path === 'screens/away/landing.yaml')!.text!) as ScreenDef;
    expect(screen.pixelMetric).toEqual(buildScene(d).screen.pixelMetric);
  });
});

describe("a scene's width in its files", () => {
  it("writes a wide scene's width and centre column, and takes them away again at 640", () => {
    const files = gameFiles();
    const before = files.get('screens/away/landing.yaml')!.text;
    const widened = applyScene(draftOf(files, 'away.landing'), { type: 'width', width: 1024 });
    const after = apply(files, sceneFiles(widened, contentOf(files), files));
    const screen = contentOf(after).screens['away.landing'];
    expect(screen.width).toBe(1024);
    expect(screen.pixelMetric!.centerX).toBe(512);
    expect(draftOf(after, 'away.landing').width).toBe(1024);
    const narrowed = applyScene(draftOf(after, 'away.landing'), { type: 'width', width: 640 });
    const again = apply(after, sceneFiles(narrowed, contentOf(after), after));
    expect(again.get('screens/away/landing.yaml')!.text).toBe(before);
    expect(again.get('rooms/away/landing.json')!.text).toBe(files.get('rooms/away/landing.json')!.text);
  });
});

/** A committed editor game's script, as the editor loads it: its YAML and its room files. */
function committedGame(id: string): Map<string, GameFile> {
  const dir = fileURLToPath(new URL(`../../../../games/${id}`, import.meta.url));
  const out = new Map<string, GameFile>();
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = relative(dir, join(e.parentPath, e.name));
    if (e.isFile() && (path.endsWith('.yaml') || (path.startsWith('rooms/') && path.endsWith('.json')))) {
      out.set(path, { path, text: readFileSync(join(dir, path), 'utf8'), hash: `h-${path}` });
    }
  }
  return out;
}

describe('a 640 scene saved again (Plan 43)', () => {
  it("writes games/hazard-borg's walkable chamber back byte for byte, with no width", () => {
    const files = committedGame('hazard-borg');
    const c = contentOf(files);
    expect(c.screens['away.chamber']!.pixelMetric!.kind).toBe('perspective');
    const d = draftOf(files, 'away.chamber');
    expect(d.kind).toBe('walkable');
    expect(d.width).toBeUndefined();
    const changes = sceneFiles(d, c, files);
    expect(changes.map(f => f.path)).toEqual(expect.arrayContaining(['screens/away/chamber.yaml', 'rooms/away/chamber.json']));
    // (but for the floor's two nearest corners: the chamber was saved while floor scales stopped at 256, before 0a08747c let them
    // reach 512, so its scale figures now give them 283. The editor before Plan 43 writes the same bytes)
    const committed = (path: string) => {
      const text = files.get(path)?.text;
      return path === 'screens/away/chamber.yaml' ? text?.replaceAll('y: 470\n          scale: 256', 'y: 470\n          scale: 283') : text;
    };
    expect(committed('screens/away/chamber.yaml')).not.toBe(files.get('screens/away/chamber.yaml')!.text);
    for (const f of changes) expect({ path: f.path, text: f.text }).toEqual({ path: f.path, text: committed(f.path) });
  });
});

describe("the scene's depth map", () => {
  it("sets and clears the depth map's notes", () => {
    const depth = { kind: 'relative' as const, size: [1280, 960] as [number, number], p90: 2.4, basis: 'basis' };
    const d = applyScene(LANDING, { type: 'depth', depth });
    expect(d.depth).toEqual(depth);
    expect(applyScene(d, { type: 'depth', depth: null })).not.toHaveProperty('depth');
  });
});

describe("the scene's camera", () => {
  it('sets and clears a scene camera, and refuses a bad one', () => {
    expect(applyScene(LANDING, { type: 'camera', camera: { focalPx: 500, pitch: 20 } }).camera).toEqual({ focalPx: 500, pitch: 20 });
    expect(applyScene({ ...LANDING, camera: { focalPx: 500, pitch: 20 } }, { type: 'camera', camera: null })).not.toHaveProperty('camera');
    expect(() => applyScene(LANDING, { type: 'camera', camera: { focalPx: 0, pitch: 20 } })).toThrow("a camera's focal length is a number of pixels above 0: not 0");
    expect(() => applyScene(LANDING, { type: 'camera', camera: { focalPx: 500, pitch: 90 } })).toThrow("a camera's pitch is in degrees down, between -90 and 90: not 90");
    expect(() => applyScene(BRIDGE, { type: 'camera', camera: { focalPx: 500, pitch: 20 } })).toThrow('a click scene has no camera');
  });
});

describe('a room import', () => {
  const camera = { focalPx: 514.682, pitch: 20 };
  const scale = { near: { y: 325, scale: 512 }, far: { y: 168, scale: 217 } };
  const exits = [{ object: 'away.landing.door_hatch', rect: [268, 20, 372, 176] as [number, number, number, number] }];

  it("sets the camera and the scale figures, and adds each door's exit, walked to on the floor below it", () => {
    const d = applyScene(LANDING, { type: 'roomImport', camera, scale, exits });
    expect([d.camera, d.scale]).toEqual([camera, scale]);
    // (its bottom middle, (320, 176), is above the floor's back edge)
    expect(d.hotspots).toEqual([{ object: 'away.landing.door_hatch', kind: 'exit', rect: [268, 20, 372, 176], walkTo: { x: 320, y: 300 } }]);
  });

  it('leaves a hotspot already in the scene as it is', () => {
    const moved = applyScene(applyScene(LANDING, { type: 'roomImport', camera, scale, exits }), { type: 'moveHotspot', object: 'away.landing.door_hatch', rect: [100, 100, 140, 200] });
    const again = applyScene(moved, { type: 'roomImport', camera, scale, exits });
    expect(again.hotspots).toEqual(moved.hotspots);
  });

  it('checks the camera and the figures as their own actions do', () => {
    expect(() => applyScene(LANDING, { type: 'roomImport', camera: { focalPx: 0, pitch: 20 }, scale, exits: [] })).toThrow("a camera's focal length is a number of pixels above 0: not 0");
    expect(() => applyScene(LANDING, { type: 'roomImport', camera, scale: { ...scale, near: { y: 325, scale: 513 } }, exits: [] }))
      .toThrow("a figure's scale is a whole number from 1 to 512 (twice full size): not 513");
  });

  it("sets the scene's width first, so an exit out past 640 stays where the bundle puts it (Plan 43)", () => {
    const far = [{ object: 'away.landing.door_far', rect: [900, 20, 980, 176] as [number, number, number, number] }];
    const d = applyScene(LANDING, { type: 'roomImport', width: 1024, camera, scale, exits: far });
    expect(d.width).toBe(1024);
    expect(d.hotspots[0]!.rect).toEqual([900, 20, 980, 176]);
    // (a 4:3 bundle narrows a wide scene back to 640)
    expect(applyScene({ ...d, hotspots: [] }, { type: 'roomImport', width: 640, camera, scale, exits }).width).toBeUndefined();
  });

  it('leaves a width that stays the same alone, so things already past it don\'t stop the import', () => {
    // (a 640 scene with an entry past 640, as a file edited by hand can have it)
    const past: SceneDraft = { ...structuredClone(LANDING), entries: { ...LANDING.entries, east: { x: 700, y: 400 } } };
    expect(() => applyScene(past, { type: 'width', width: 640 })).toThrow('entry east lies past x 640: move it first');
    const d = applyScene(past, { type: 'roomImport', width: 640, camera, scale, exits });
    expect([d.width, d.camera, d.entries.east]).toEqual([undefined, camera, { x: 700, y: 400 }]);
  });

  it("refuses the whole import when the scene can't be narrowed to the bundle's width", () => {
    const wideScene: SceneDraft = { ...structuredClone(LANDING), width: 1024, entries: { ...LANDING.entries, east: { x: 950, y: 400 } } };
    expect(() => applyScene(wideScene, { type: 'roomImport', width: 640, camera, scale, exits })).toThrow('entry east lies past x 640: move it first');
  });

  it('on a click scene adds only the exits, with no walk-to points, and refuses a camera or figures', () => {
    const d = applyScene(BRIDGE, { type: 'roomImport', camera: null, scale: null, exits: [{ object: 'ship.bridge.door_hatch', rect: [268, 20, 372, 176] }] });
    expect(d.hotspots).toEqual([{ object: 'ship.bridge.door_hatch', kind: 'exit', rect: [268, 20, 372, 176] }]);
    expect(d).not.toHaveProperty('camera');
    expect(() => applyScene(BRIDGE, { type: 'roomImport', camera, scale: null, exits: [] })).toThrow('a click scene has no camera');
    expect(() => applyScene(BRIDGE, { type: 'roomImport', camera: null, scale, exits: [] })).toThrow('a click scene has no scale figures');
    expect(() => applyScene(BRIDGE, { type: 'roomImport', width: 1024, camera: null, scale: null, exits: [] })).toThrow('a click scene is 640 wide');
  });
});

describe('setting the floor', () => {
  it('replaces the floor with open polygons named floor, floor_2…, in whole pixels', () => {
    const d = applyScene(LANDING, { type: 'setFloor', polygons: [
      [{ x: 40, y: 300 }, { x: 300.4, y: 300 }, { x: 300, y: 470 }, { x: 40, y: 470 }],
      [{ x: 340, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }],
    ] });
    expect(d.floor).toEqual([
      { region: 'floor', open: true, points: [{ x: 40, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 470 }, { x: 40, y: 470 }] },
      { region: 'floor_2', open: true, points: [{ x: 340, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }] },
    ]);
    expect(applyScene(LANDING, { type: 'setFloor', polygons: [] }).floor).toEqual([]);
  });

  it('refuses a polygon the scene can\'t take, and a click scene', () => {
    expect(() => applyScene(LANDING, { type: 'setFloor', polygons: [[{ x: 40, y: 300 }, { x: 600, y: 470 }, { x: 600, y: 300 }, { x: 40, y: 470 }]] })).toThrow(SceneError);
    expect(() => applyScene(BRIDGE, { type: 'setFloor', polygons: [] })).toThrow('a click scene has no floor');
  });
});
