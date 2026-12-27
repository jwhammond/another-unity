// SPDX-License-Identifier: GPL-3.0-or-later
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
