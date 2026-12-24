// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseGame, type ScreenDef } from '@another-unity/engine';
import type { RoomFile } from '@another-unity/lift/room';
import { openGame } from '../src/server/gameApi';
import { newGame } from './newGame';

let repo: string;
beforeEach(() => { repo = mkdtempSync(join(tmpdir(), 'au-new-game-')); });
afterEach(() => { rmSync(repo, { recursive: true, force: true }); });

describe('newGame', () => {
  it('newGame writes a game parseGame accepts', async () => {
    const written = newGame(repo, 'scratch-test');
    const read = (path: string) => readFileSync(join(repo, 'games/scratch-test', path), 'utf8');
    const content = parseGame(written.filter(p => p.endsWith('.yaml')).map(path => ({ path, text: read(path) })));
    expect(content.start).toEqual({ screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain', 'officer'], leader: 'captain' });
    expect(Object.keys(content.screens).sort()).toEqual(['away.landing', 'ship.bridge']);
    expect(read('game.yaml')).toContain('public: true');
    expect([...written].sort()).toEqual([
      '.gitignore', 'editor.yaml', 'flags.yaml', 'game.yaml', 'objects/crew/captain.yaml', 'objects/crew/officer.yaml', 'presentation.yaml',
      'rooms/away/landing.json', 'rooms/ship/bridge.json', 'screens/away/landing.yaml', 'screens/ship/bridge.yaml', 'voices.yaml',
    ]);
    // (opening it builds the rooms' models)
    expect((await openGame(repo, 'scratch-test').ready).sort()).toEqual(['models/rooms/away/landing.glb', 'models/rooms/ship/bridge.glb']);
  });

  it('the team arrives side by side: the second has a slot of its own on the floor', () => {
    newGame(repo, 'mine');
    const read = (path: string) => readFileSync(join(repo, 'games/mine', path), 'utf8');
    const screen = parse(read('screens/away/landing.yaml')) as ScreenDef;
    const { points } = (JSON.parse(read('rooms/away/landing.json')) as RoomFile).editor!;
    expect(screen.markers['arrival.1']).not.toEqual(screen.markers.arrival);
    // (the floor is a rectangle)
    const corners = screen.pixelMetric!.floor![0].points;
    const xs = corners.map(p => p.x);
    const ys = corners.map(p => p.y);
    const slot = points['arrival.1'];
    expect(slot.x).toBeGreaterThan(Math.min(...xs));
    expect(slot.x).toBeLessThan(Math.max(...xs));
    expect(slot.y).toBeGreaterThan(Math.min(...ys));
    expect(slot.y).toBeLessThan(Math.max(...ys));
  });

  it('refuses an existing directory', () => {
    mkdirSync(join(repo, 'games/mine'), { recursive: true });
    writeFileSync(join(repo, 'games/mine/keep.txt'), 'mine');
    expect(() => newGame(repo, 'mine')).toThrow(/already exists/);
    expect(existsSync(join(repo, 'games/mine/game.yaml'))).toBe(false);
  });

  it('refuses the id unity', () => {
    expect(() => newGame(repo, 'unity')).toThrow(/unity/);
    expect(existsSync(join(repo, 'games/unity'))).toBe(false);
    for (const bad of ['', 'Big', '1st', '-a', 'a_b', '../x', 'a/b']) expect(() => newGame(repo, bad)).toThrow(/not a game id/);
    expect(() => newGame(repo, 'demo')).toThrow(/built-in demo/);
    expect(existsSync(join(repo, 'games/demo'))).toBe(false);
  });

  it('the .gitignore excludes art, audio, models, movies and space', () => {
    newGame(repo, 'mine');
    expect(readFileSync(join(repo, 'games/mine/.gitignore'), 'utf8')).toBe('/art/\n/audio/\n/models/\n/movies/\n/space/\n');
  });
});
