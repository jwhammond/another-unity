// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { parseGame, type GameContent, type ObjectDef, type ScreenDef } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import type { GameFile } from '../api';
import { checkGame } from '../model/checks';
import { sceneGraph } from '../model/graph';
import { buildScene, type SceneDraft } from '../model/scene';
import { game, object, screen } from '../model/testGame';
import { addFlag, addScene, crewOrder, linkScenes, moveCard, playEntry, playTeam, playUrl } from './mapEdits';

const LANDING: SceneDraft = {
  id: 'away.landing',
  world: 'away',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 200 }, { x: 600, y: 200 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [],
};
// (its floor is off to one side, so its centroid is not the picture's centre)
const CAVE: SceneDraft = {
  ...LANDING,
  id: 'away.cave',
  floor: [{ region: 'ledge', open: true, points: [{ x: 400, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 450 }, { x: 400, y: 450 }] }],
  entries: {},
};
const BRIDGE: SceneDraft = { id: 'ship.bridge', world: 'ship', kind: 'click', scale: null, floor: [], entries: {}, hotspots: [] };

function gameFiles(): Map<string, GameFile> {
  const files: Record<string, string> = {
    'game.yaml': stringify({ id: 'mine', start: { screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain'], leader: 'captain' } }),
    'objects/crew/captain.yaml': stringify({ id: 'captain', name: 'Captain', screen: null, crew: true }),
    'editor.yaml': 'layout: {}\n',
  };
  for (const draft of [LANDING, CAVE, BRIDGE]) {
    const { screen, room } = buildScene(draft);
    const path = draft.id.replace('.', '/');
    files[`screens/${path}.yaml`] = stringify(screen);
    files[`rooms/${path}.json`] = `${JSON.stringify(room, null, 2)}\n`;
  }
  return new Map(Object.entries(files).map(([path, text]) => [path, { path, text, hash: `h-${path}` }]));
}

const contentOf = (files: Map<string, GameFile>): GameContent =>
  parseGame([...files.values()].filter(f => f.path.endsWith('.yaml')).map(({ path, text }) => ({ path, text })));

function apply(files: Map<string, GameFile>, changes: { path: string; text: string }[]): Map<string, GameFile> {
  const out = new Map(files);
  for (const { path, text } of changes) out.set(path, { path, text, hash: 'new' });
  return out;
}

const roomsOf = (files: Map<string, GameFile>): Record<string, RoomFile> => Object.fromEntries([...files.values()]
  .filter(f => f.path.startsWith('rooms/'))
  .map(f => JSON.parse(f.text) as RoomFile)
  .map(r => [r.screen, r]));

describe('moveCard', () => {
  it('moveCard writes the position under layout.positions', () => {
    const text = '# Where the map\'s cards are.\nlayout: { positions: { away.cave: { x: 5, y: 6 } } }\n';
    const moved = moveCard(text, 'away.landing', { x: 120, y: 40 });
    expect(moved).toContain("# Where the map's cards are.");
    expect((parse(moved) as { layout: unknown }).layout).toEqual({ positions: { 'away.cave': { x: 5, y: 6 }, 'away.landing': { x: 120, y: 40 } } });
    expect(parse(moveCard('layout: {}\n', 'away.cave', { x: 1, y: 2 }))).toEqual({ layout: { positions: { 'away.cave': { x: 1, y: 2 } } } });
    // (a game without an editor.yaml yet)
    expect(parse(moveCard('', 'away.cave', { x: 1, y: 2 }))).toEqual({ layout: { positions: { 'away.cave': { x: 1, y: 2 } } } });
  });
});

describe('linkScenes', () => {
  it('linkScenes creates an exit object and a from_ entry', () => {
    const files = gameFiles();
    const changes = linkScenes(contentOf(files), files, 'away.landing', 'away.cave', 'exit');
    expect(changes.map(c => c.path).sort()).toEqual([
      'objects/away/landing/to_away.cave.yaml', 'rooms/away/cave.json', 'rooms/away/landing.json', 'screens/away/cave.yaml', 'screens/away/landing.yaml',
    ]);
    const after = apply(files, changes);
    const c = contentOf(after);
    const id = 'away.landing.to_away.cave';
    expect(c.objects[id]).toMatchObject<Partial<ObjectDef>>({
      id, screen: 'away.landing', at: id,
      // (the hotspot panel's exit: only a use with no item walks through)
      on: { use: [{ when: { other: '$none' }, do: [{ screen: { to: 'away.cave', entrance: 'from_landing' }, stop: true }] }] },
    });

    const rooms = roomsOf(after);
    // (a 40×60 box at the picture's centre, walked to at its bottom's middle)
    expect(rooms['away.landing'].hotspots).toEqual([expect.objectContaining({ object: id, kind: 'transition', rect: [300, 210, 340, 270] })]);
    expect(rooms['away.landing'].editor?.points[id]).toEqual({ x: 320, y: 270 });
    expect(c.screens['away.landing'].markers[id]).toEqual(rooms['away.landing'].markers[id]);
    // (the cave's floor centroid)
    expect(rooms['away.cave'].editor?.points.from_landing).toEqual({ x: 500, y: 375 });
    expect(c.screens['away.cave'].markers.from_landing).toBeDefined();

    expect(sceneGraph(c).edges).toEqual([expect.objectContaining({ from: 'away.landing', to: 'away.cave', entry: 'from_landing', via: id, kind: 'exit' })]);
    expect(checkGame(c, [], rooms).filter(p => p.severity === 'error')).toEqual([]);
  });

  it('keeps an entry the destination already has', () => {
    const files = gameFiles();
    const back = linkScenes(contentOf(files), files, 'away.landing', 'away.cave', 'exit');
    const linked = apply(files, back);
    const again = linkScenes(contentOf(linked), linked, 'away.cave', 'away.landing', 'exit');
    const roomOf = (path: string) => JSON.parse(again.find(c => c.path === path)!.text) as RoomFile;
    expect(roomOf('rooms/away/landing.json').editor?.points.arrival).toEqual({ x: 320, y: 400 });
    expect(roomOf('rooms/away/landing.json').editor?.points.from_cave).toEqual({ x: 320, y: 335 });
    // (with the team's places beside it, as the Entry tool puts them)
    expect(roomOf('rooms/away/landing.json').editor?.points).toMatchObject({ 'from_cave.1': { x: 360, y: 335 }, 'from_cave.2': { x: 280, y: 335 }, 'from_cave.3': { x: 400, y: 335 } });
    expect(sceneGraph(contentOf(apply(linked, again))).edges.map(e => e.twoWay)).toEqual([true, true]);
    expect(() => linkScenes(contentOf(linked), linked, 'away.landing', 'away.cave', 'exit')).toThrow(/already/);
  });

  it('a fresh link raises no problem: its walk-to point and entry are on the floor', () => {
    // (as the new-game skeleton's landing: the floor starts at row 300, below the exit box's bottom)
    const landing: SceneDraft = { ...LANDING, floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }] };
    // (an L whose centroid, about (465, 340), is outside it)
    const cave: SceneDraft = { ...CAVE, floor: [{ region: 'ledge', open: true, points: [{ x: 400, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 320 }, { x: 420, y: 320 }, { x: 420, y: 450 }, { x: 400, y: 450 }] }] };
    const files = gameFiles();
    for (const d of [landing, cave]) {
      const { screen, room } = buildScene(d);
      const path = d.id.replace('.', '/');
      files.set(`screens/${path}.yaml`, { path: `screens/${path}.yaml`, text: stringify(screen), hash: 'h' });
      files.set(`rooms/${path}.json`, { path: `rooms/${path}.json`, text: JSON.stringify(room), hash: 'h' });
    }
    const after = apply(files, linkScenes(contentOf(files), files, 'away.landing', 'away.cave', 'exit'));
    const rooms = roomsOf(after);
    const id = 'away.landing.to_away.cave';
    expect(rooms['away.landing'].editor?.points[id]).toEqual({ x: 320, y: 300 });
    const arrival = rooms['away.cave'].editor!.points.from_landing;
    expect(Number.isInteger(arrival.x) && Number.isInteger(arrival.y)).toBe(true);
    const problems = checkGame(contentOf(after), [], rooms);
    expect(problems.filter(p => p.object === id || p.message.includes('from_landing'))).toEqual([]);
    // (the team's places too: moved onto the narrow ledge)
    expect(Object.keys(rooms['away.cave'].editor!.points).filter(m => m.startsWith('from_landing.'))).toEqual(['from_landing.1', 'from_landing.2', 'from_landing.3']);
  });

  it('linkScenes for a beam writes a beamTo reaction', () => {
    const files = gameFiles();
    const changes = linkScenes(contentOf(files), files, 'away.landing', 'ship.bridge', 'beam');
    const after = apply(files, changes);
    const c = contentOf(after);
    const id = 'away.landing.to_ship.bridge';
    expect(c.objects[id]?.on?.use).toEqual([{ when: { other: '$none' }, do: [{ react: { who: 'team', do: { beamTo: { screen: 'ship.bridge', entrance: 'from_landing' } } }, stop: true }] }]);
    expect(roomsOf(after)['away.landing'].editor?.beams).toEqual([id]);
    // (a click scene has no floor: the entry is at the picture's centre)
    expect(roomsOf(after)['ship.bridge'].editor?.points.from_landing).toEqual({ x: 320, y: 240 });
    // (and no team places: a click scene has no floor to stand on)
    expect(Object.keys(roomsOf(after)['ship.bridge'].editor!.points).filter(m => m.startsWith('from_landing.'))).toEqual([]);
    expect(sceneGraph(c).edges).toEqual([expect.objectContaining({ from: 'away.landing', to: 'ship.bridge', kind: 'beam' })]);
  });

  it('an exit on a click scene has no walk-to point', () => {
    const files = gameFiles();
    const after = apply(files, linkScenes(contentOf(files), files, 'ship.bridge', 'away.landing', 'exit'));
    const id = 'ship.bridge.to_away.landing';
    expect(contentOf(after).objects[id]?.at).toBeUndefined();
    expect(contentOf(after).screens['ship.bridge'].markers[id]).toBeUndefined();
    expect(roomsOf(after)['ship.bridge'].hotspots.map(h => h.object)).toEqual([id]);
  });
});

describe('addScene', () => {
  it('addScene writes a screen, a room and nothing else', () => {
    const files = gameFiles();
    const changes = addScene(contentOf(files), 'away.ridge', 'walkable');
    expect(changes.map(c => c.path)).toEqual(['screens/away/ridge.yaml', 'rooms/away/ridge.json']);
    const c = contentOf(apply(files, changes));
    expect(c.screens['away.ridge']).toMatchObject<Partial<ScreenDef>>({ id: 'away.ridge', world: 'away' });
    expect(c.screens['away.ridge'].startup).toBeUndefined();
    expect((JSON.parse(changes[1].text) as RoomFile).screen).toBe('away.ridge');

    const room = addScene(contentOf(files), 'ship.ready-room', 'click');
    expect(contentOf(apply(files, room)).screens['ship.ready-room'].startup).toEqual({ closeup: true });
  });

  it('refuses an id the game has, or one that is not <world>.<name>', () => {
    const c = contentOf(gameFiles());
    expect(() => addScene(c, 'away.cave', 'walkable')).toThrow(/already/);
    for (const bad of ['cave', 'Away.cave', 'away.', 'away/cave', 'a.b.c']) expect(() => addScene(c, bad, 'click')).toThrow(/<world>\.<name>/);
  });
});

describe('playUrl', () => {
  it('playUrl builds the game app URL', () => {
    expect(playUrl('mine', 'away.landing', 'arrival')).toBe('http://localhost:5173/?game=mine&dev&start=away.landing&entrance=arrival');
    expect(playUrl('mine', 'away.landing', 'arrival', 'away.landing.guard'))
      .toBe('http://localhost:5173/?game=mine&dev&start=away.landing&entrance=arrival&talkTo=away.landing.guard');
  });

  it('playUrl names a chosen team, the leader first', () => {
    expect(playUrl('mine', 'away.landing', 'arrival', undefined, ['officer', 'doctor']))
      .toBe('http://localhost:5173/?game=mine&dev&start=away.landing&entrance=arrival&team=officer,doctor');
    expect(playUrl('mine', 'away.landing', 'arrival', 'away.landing.guard', ['officer']))
      .toBe('http://localhost:5173/?game=mine&dev&start=away.landing&entrance=arrival&team=officer&talkTo=away.landing.guard');
  });

  it('playUrl plays a cutscene there', () => {
    expect(playUrl('g', 'room', 'door', undefined, undefined, 'intro')).toBe('http://localhost:5173/?game=g&dev&start=room&entrance=door&cutscene=intro');
    expect(playUrl('g', 'room', 'door', undefined, ['picard'], 'intro')).toMatch(/&team=picard&cutscene=intro$/);
  });

  it('playEntry starts the start scene at its entrance, another at its first entry', () => {
    const c = game({ screens: [screen('away.landing', ['arrival']), screen('away.hall', ['north', 'south'])] });
    expect(playEntry(c, 'away.landing', ['other'])).toBe('arrival');
    expect(playEntry(c, 'away.hall', ['north', 'south'])).toBe('north');
    expect(playEntry(c, 'away.hall', [])).toBeUndefined();
  });

  it('playUrl goes to VITE_EDITOR_PLAY_URL when it is set', () => {
    vi.stubEnv('VITE_EDITOR_PLAY_URL', 'http://localhost:5293');
    try {
      expect(playUrl('mine', 'away.landing', 'arrival')).toBe('http://localhost:5293/?game=mine&dev&start=away.landing&entrance=arrival');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('the team a Play button starts with', () => {
  const crew = (id: string) => object(id, null, [], { crew: true });
  const g = game({ screens: [screen('away.landing')], objects: [crew('doctor'), crew('officer'), crew('captain'), crew('ensign'), object('rock', null)] });
  const c = { ...g, start: { ...g.start, awayTeam: ['officer', 'captain'], leader: 'captain' } };

  it('the crew in the order a team is led: the start leader, the start team, then the rest by id', () => {
    expect(crewOrder(c)).toEqual(['captain', 'officer', 'doctor', 'ensign']);
  });

  it("none for the start team (the game's own start, its leader and all); else the chosen crew in that order", () => {
    expect(playTeam(c, undefined)).toBeUndefined();
    expect(playTeam(c, ['captain', 'officer'])).toBeUndefined();
    expect(playTeam(c, ['officer', 'captain'])).toBeUndefined();
    expect(playTeam(c, ['ensign', 'officer'])).toEqual(['officer', 'ensign']);
    expect(playTeam(c, ['doctor', 'captain', 'officer'])).toEqual(['captain', 'officer', 'doctor']);
    // (crew no longer in the game drop out; with nobody left, the start team)
    expect(playTeam(c, ['rock', 'gone', 'doctor'])).toEqual(['doctor']);
    expect(playTeam(c, ['gone'])).toBeUndefined();
  });
});

describe('addFlag', () => {
  const flags = { met: { id: 'met', kind: 'bool' as const } };

  it("declares a flag in flags.yaml, keeping the file's text, with a start only when it isn't 0", () => {
    const text = '# the story so far\nmet: { kind: bool }\n';
    expect(addFlag(text, flags, 'trust', 'counter', 2)).toBe(`${text}trust: { kind: counter, start: 2 }\n`);
    expect(addFlag(text, flags, 'door_open', 'bool', 0)).toBe(`${text}door_open: { kind: bool }\n`);
    expect(addFlag(text, flags, 'awake', 'bool', 1)).toBe(`${text}awake: { kind: bool, start: 1 }\n`);
  });

  it("writes a new game's empty flags.yaml as a block, and makes one where there is none", () => {
    expect(addFlag('{}\n', {}, 'met', 'bool', 0)).toBe('met: { kind: bool }\n');
    expect(addFlag(undefined, {}, 'met', 'bool', 0)).toBe('met: { kind: bool }\n');
    expect(parse(addFlag('# none yet\n{}\n', {}, 'trust', 'counter', -1))).toEqual({ trust: { kind: 'counter', start: -1 } });
  });

  it('refuses a bad id, one already declared, and a start the kind can\'t have', () => {
    expect(() => addFlag('{}\n', flags, 'Met', 'bool', 0)).toThrow('a lowercase letter, then lowercase letters, digits and _');
    expect(() => addFlag('{}\n', flags, 'door-open', 'bool', 0)).toThrow('lowercase letters, digits and _');
    expect(() => addFlag('{}\n', flags, 'met', 'bool', 0)).toThrow('there is already a flag met');
    expect(() => addFlag('{}\n', flags, 'lit', 'bool', 2)).toThrow('a bool flag starts at 0 or 1');
    expect(() => addFlag('{}\n', flags, 'count', 'counter', 1.5)).toThrow('a whole number');
  });
});
