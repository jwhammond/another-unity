// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildScene, type SceneDraft } from '../model/scene';
import { openGame } from './gameApi';

const GAME = {
  'game.yaml': 'id: demo\nstart: { screen: room, entrance: door, awayTeam: [picard], leader: picard }\n',
  'screens/room.yaml': '# The only room.\nid: room\nmarkers: { door: { x: 0, z: 0 } }\nregions: { bridge: false }\n',
  'objects/crew/picard.yaml': 'id: picard\nname: Picard\nscreen: room\ncrew: true\n',
};

const ruins: SceneDraft = {
  id: 'kessa.ruins',
  world: 'kessa',
  kind: 'walkable',
  scale: { near: { y: 440, scale: 256 }, far: { y: 300, scale: 140 } },
  floor: [{ region: 'courtyard', points: [{ x: 100, y: 420 }, { x: 540, y: 420 }, { x: 460, y: 310 }, { x: 180, y: 310 }], open: true }],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [{ object: 'kessa.ruins.statue', kind: 'look', rect: [280, 250, 340, 330] }],
};
const roomJson = `${JSON.stringify(buildScene(ruins).room, null, 2)}\n`;

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

let repo: string;
let game: string;

/** Every file under the game, relative, with '/' separators. */
function filesIn(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) filesIn(p, out);
    else out.push(relative(game, p).split('\\').join('/'));
  }
  return out.sort();
}

function put(path: string, text: string): void {
  mkdirSync(dirname(join(game, path)), { recursive: true });
  writeFileSync(join(game, path), text);
}

const read = (path: string) => readFileSync(join(game, path), 'utf8');

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'au-editor-'));
  game = join(repo, 'games', 'mine');
  for (const [path, text] of Object.entries(GAME)) put(path, text);
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('the game API', () => {
  it('loads the YAML, the rooms and the media', () => {
    put('rooms/kessa/ruins.json', roomJson);
    put('art/backgrounds/ruins.webp', 'webp');
    const loaded = openGame(repo, 'mine').load();
    expect(loaded.id).toBe('mine');
    expect(loaded.files.map(f => f.path).sort()).toEqual(['game.yaml', 'objects/crew/picard.yaml', 'rooms/kessa/ruins.json', 'screens/room.yaml']);
    expect(loaded.files.find(f => f.path === 'screens/room.yaml')).toEqual({ path: 'screens/room.yaml', text: GAME['screens/room.yaml'], hash: sha(GAME['screens/room.yaml']) });
    expect(loaded.media).toEqual(['art/backgrounds/ruins.webp']);
  });

  it("lists the voice files under audio/voice/ with the media, and no other audio", () => {
    put('art/backgrounds/ruins.webp', 'webp');
    put('audio/voice/kessa/vsh_021.ogg', 'ogg');
    put('audio/music/theme.ogg', 'ogg');
    expect(openGame(repo, 'mine').load().media).toEqual(['art/backgrounds/ruins.webp', 'audio/voice/kessa/vsh_021.ogg']);
  });

  it('saves a valid change atomically and returns new hashes', async () => {
    const g = openGame(repo, 'mine');
    const text = GAME['screens/room.yaml'].replace('door: { x: 0, z: 0 }', 'door: { x: 0, z: 0 }, window: { x: 2, z: 1 }');
    const result = await g.save([{ path: 'screens/room.yaml', text, baseHash: sha(GAME['screens/room.yaml']) }]);
    expect(result).toEqual({ ok: true, hashes: { 'screens/room.yaml': sha(text) } });
    expect(read('screens/room.yaml')).toBe(text);
    expect(filesIn(game).filter(f => f.endsWith('.tmp'))).toEqual([]);
    expect(g.load().files.find(f => f.path === 'screens/room.yaml')?.hash).toBe(sha(text));
  });

  it('saves a new file with a null base hash', async () => {
    const text = 'id: lamp\nname: Lamp\nscreen: room\n';
    const result = await openGame(repo, 'mine').save([{ path: 'objects/lamp.yaml', text, baseHash: null }]);
    expect(result).toEqual({ ok: true, hashes: { 'objects/lamp.yaml': sha(text) } });
    expect(read('objects/lamp.yaml')).toBe(text);
  });

  it('deletes a YAML file given a null text over its hash', async () => {
    const lamp = 'id: lamp\nname: Lamp\nscreen: room\n';
    put('objects/lamp.yaml', lamp);
    const result = await openGame(repo, 'mine').save([{ path: 'objects/lamp.yaml', text: null, baseHash: sha(lamp) }]);
    expect(result).toEqual({ ok: true, hashes: {} });
    expect(filesIn(game)).not.toContain('objects/lamp.yaml');
  });

  it('refuses a deletion without a base hash, of a room file, or that breaks references', async () => {
    put('rooms/kessa/ruins.json', roomJson);
    const g = openGame(repo, 'mine');
    await g.ready;
    const before = filesIn(game);
    expect(await g.save([{ path: 'objects/lamp.yaml', text: null, baseHash: null }])).toMatchObject({ ok: false, status: 400 });
    expect(await g.save([{ path: 'rooms/kessa/ruins.json', text: null, baseHash: sha(roomJson) }])).toMatchObject({ ok: false, status: 400 });
    const broken = await g.save([{ path: 'screens/room.yaml', text: null, baseHash: sha(GAME['screens/room.yaml']) }]);
    expect(broken).toMatchObject({ ok: false, status: 422 });
    expect(filesIn(game)).toEqual(before);
  });

  it('refuses a change that breaks references', async () => {
    const before = filesIn(game);
    const text = GAME['screens/room.yaml'].replace('door:', 'hatch:');
    const result = await openGame(repo, 'mine').save([{ path: 'screens/room.yaml', text, baseHash: sha(GAME['screens/room.yaml']) }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.problems.join('\n')).toMatch(/unknown marker "door"/);
    expect(read('screens/room.yaml')).toBe(GAME['screens/room.yaml']);
    expect(filesIn(game)).toEqual(before);
  });

  it('refuses a room file that is not JSON', async () => {
    const result = await openGame(repo, 'mine').save([{ path: 'rooms/kessa/ruins.json', text: '{ nope', baseHash: null }]);
    expect(result.ok === false && result.status).toBe(422);
    expect(result.ok === false && result.problems.join('\n')).toMatch(/rooms\/kessa\/ruins\.json/);
    expect(filesIn(game).some(f => f.startsWith('rooms/'))).toBe(false);
  });

  it("refuses a presentation.yaml or voices.yaml the game app couldn't read", async () => {
    const g = openGame(repo, 'mine');
    const before = filesIn(game);
    const refused = async (path: string, text: string) => {
      const result = await g.save([{ path, text, baseHash: null }]);
      expect(result.ok === false && result.status, text).toBe(422);
      return result.ok ? '' : result.problems.join('\n');
    };
    expect(await refused('presentation.yaml', 'musik: {}\n')).toMatch(/^presentation\.yaml: .*musik/);
    expect(await refused('presentation.yaml', 'art: { rooms: { kessa.ruins: { plate: 7 } } }\n')).toMatch(/^presentation\.yaml: art\.rooms\.kessa\.ruins\.plate: /);
    expect(await refused('presentation.yaml', 'art: [\n')).toMatch(/^presentation\.yaml: YAML error: /);
    expect(await refused('voices.yaml', 'speakers: { picard: 0 }\n')).toMatch(/^voices\.yaml: speakers\.picard: /);
    expect(filesIn(game)).toEqual(before);
    const ok = await g.save([
      { path: 'presentation.yaml', text: 'art: { rooms: { kessa.ruins: { plate: art/rooms/kessa/ruins/plate.png } } }\n', baseHash: null },
      { path: 'voices.yaml', text: 'speakers: { picard: "00" }\nother: ff\nlines: {}\n', baseHash: null },
    ]);
    expect(ok.ok).toBe(true);
  });

  it('refuses a stale base hash', async () => {
    const before = filesIn(game);
    const lamp = 'id: lamp\nname: Lamp\nscreen: room\n';
    const result = await openGame(repo, 'mine').save([
      { path: 'objects/lamp.yaml', text: lamp, baseHash: null },
      { path: 'screens/room.yaml', text: `${GAME['screens/room.yaml']}# edited\n`, baseHash: sha('an older text') },
      { path: 'game.yaml', text: GAME['game.yaml'], baseHash: null },
    ]);
    expect(result).toEqual({ ok: false, status: 409, problems: [expect.stringContaining('screens/room.yaml'), expect.stringContaining('game.yaml')] });
    expect(read('screens/room.yaml')).toBe(GAME['screens/room.yaml']);
    expect(filesIn(game)).toEqual(before);
  });

  it('refuses ../, absolute and non-yaml paths', async () => {
    const g = openGame(repo, 'mine');
    const before = filesIn(game);
    for (const path of ['../escape.yaml', 'screens/../game.yaml', '/tmp/abs.yaml', 'screens/room.txt', 'art/ruins.png', 'Screens/Room.yaml', 'screens\\room.yaml', '']) {
      const result = await g.save([{ path, text: 'id: x\n', baseHash: null }]);
      expect(result.ok === false && result.status, path).toBe(400);
    }
    const twice = await g.save([
      { path: 'objects/lamp.yaml', text: 'id: lamp\nname: Lamp\nscreen: room\n', baseHash: null },
      { path: 'objects/lamp.yaml', text: 'id: lamp\nname: Lamp\nscreen: room\n', baseHash: null },
    ]);
    expect(twice.ok === false && twice.status).toBe(400);
    expect(filesIn(game)).toEqual(before);
  });

  it('refuses to open games/unity, or demo', () => {
    expect(() => openGame(repo, 'unity')).toThrow(/unity/);
    expect(() => openGame(repo, 'demo')).toThrow("demo is the game app's built-in demo");
    expect(() => openGame(repo, '../games/mine')).toThrow();
    expect(() => openGame(repo, 'missing')).toThrow(/missing/);
  });

  it('refuses a game that is games/unity, or reaches into it, through a link', () => {
    mkdirSync(join(repo, 'games/unity/art'), { recursive: true });
    writeFileSync(join(repo, 'games/unity/game.yaml'), 'id: unity\n');
    symlinkSync('unity', join(repo, 'games/alias'));
    expect(() => openGame(repo, 'alias')).toThrow("games/alias is games/unity's, through a link: the editor never opens games/unity");
    symlinkSync('../unity/art', join(game, 'art'));
    // (a link to nothing reaches nowhere)
    symlinkSync('../gone', join(game, 'screens/gone'));
    expect(() => openGame(repo, 'mine')).toThrow("games/mine/art is games/unity's, through a link");
  });

  it('imports media only under art/ with picture extensions', () => {
    const g = openGame(repo, 'mine');
    const bytes = new Uint8Array([1, 2, 3, 4]);
    expect(g.importMedia('art/backgrounds/ruins.webp', bytes)).toEqual({ ok: true });
    expect(g.importMedia('art/viewscreen/kessa.png', bytes)).toEqual({ ok: true });
    expect(g.importMedia('art/depth/ruins.jpg', bytes)).toEqual({ ok: true });
    expect(new Uint8Array(readFileSync(join(game, 'art/backgrounds/ruins.webp')))).toEqual(bytes);
    for (const path of ['audio/ruins.png', 'art/ruins.gif', 'art/../game.yaml', 'art/../ruins.png', 'screens/room.png', '/art/ruins.png', 'art/Ruins.png']) {
      const result = g.importMedia(path, bytes);
      expect(result.ok, path).toBe(false);
    }
    expect(g.load().media).toEqual(['art/backgrounds/ruins.webp', 'art/depth/ruins.jpg', 'art/viewscreen/kessa.png']);
    expect(filesIn(game).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a saved room json rebuilds models/rooms/<world>/<s>.glb', async () => {
    const result = await openGame(repo, 'mine').save([{ path: 'rooms/kessa/ruins.json', text: roomJson, baseHash: null }]);
    expect(result).toEqual({ ok: true, hashes: { 'rooms/kessa/ruins.json': sha(roomJson) } });
    const glb = await new NodeIO().readBinary(new Uint8Array(readFileSync(join(game, 'models/rooms/kessa/ruins.glb'))));
    expect(glb.getRoot().listNodes().map(n => n.getName())).toContain('camera:main');
    expect(filesIn(game).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('opening a game builds the rooms whose model is missing or older than the room', async () => {
    put('rooms/kessa/ruins.json', roomJson);
    expect(await openGame(repo, 'mine').ready).toEqual(['models/rooms/kessa/ruins.glb']);
    expect(await openGame(repo, 'mine').ready).toEqual([]);
    const glb = join(game, 'models/rooms/kessa/ruins.glb');
    const old = statSync(glb).mtime.getTime() / 1000 - 60;
    utimesSync(glb, old, old);
    expect(await openGame(repo, 'mine').ready).toEqual(['models/rooms/kessa/ruins.glb']);
  });
});
