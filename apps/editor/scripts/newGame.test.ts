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

/** No renders: a game made without the crew's cards. */
const NONE = '/nonexistent/renders';

let repo: string;
beforeEach(() => { repo = mkdtempSync(join(tmpdir(), 'au-new-game-')); });
afterEach(() => { rmSync(repo, { recursive: true, force: true }); });

describe('newGame', () => {
  it('newGame writes a game parseGame accepts', async () => {
    const written = newGame(repo, 'scratch-test', NONE);
    const read = (path: string) => readFileSync(join(repo, 'games/scratch-test', path), 'utf8');
    const content = parseGame(written.filter(p => p.endsWith('.yaml')).map(path => ({ path, text: read(path) })));
    expect(content.start).toEqual({ screen: 'away.landing', entrance: 'arrival', awayTeam: ['captain', 'science', 'security'], leader: 'captain' });
    expect(Object.keys(content.screens).sort()).toEqual(['away.landing', 'ship.bridge']);
    expect(read('game.yaml')).toContain('public: true');
    expect([...written].sort()).toEqual([
      '.gitignore', 'editor.yaml', 'flags.yaml', 'game.yaml', 'objects/crew/captain.yaml', 'objects/crew/science.yaml', 'objects/crew/security.yaml', 'presentation.yaml',
      'rooms/away/landing.json', 'rooms/ship/bridge.json', 'screens/away/landing.yaml', 'screens/ship/bridge.yaml', 'voices.yaml',
    ]);
    // (opening it builds the rooms' models)
    expect((await openGame(repo, 'scratch-test').ready).sort()).toEqual(['models/rooms/away/landing.glb', 'models/rooms/ship/bridge.glb']);
    expect(parse(read('voices.yaml')).speakers).toEqual({ captain: '00', science: '01', security: '02' });
    expect(parse(read('objects/crew/science.yaml'))).toEqual({ id: 'science', name: 'Lieutenant Kesh', screen: null, crew: true });
    expect(read('presentation.yaml')).toBe('{}\n');
  });

  it("gives the crew their cards when they have been rendered", () => {
    const renders = join(repo, 'renders');
    for (const c of ['captain', 'science', 'security']) {
      mkdirSync(join(renders, c, 'card'), { recursive: true });
      writeFileSync(join(renders, c, 'card', 'card.json'), JSON.stringify({ image: './still.webp', frames: 1, anchor: [0.5, 0.94], pixelHeight: 180, anims: {} }));
      writeFileSync(join(renders, c, 'card', 'still.webp'), c);
    }
    const written = newGame(repo, 'mine', renders);
    expect(written.filter(p => p.startsWith('art/'))).toEqual(['art/cards/captain/still.webp', 'art/cards/science/still.webp', 'art/cards/security/still.webp']);
    const cards = parse(readFileSync(join(repo, 'games/mine/presentation.yaml'), 'utf8')).art.cards;
    expect(Object.keys(cards)).toEqual(['captain', 'science', 'security']);
    expect(cards.security.image).toBe('art/cards/security/still.webp');
  });

  it('the team arrives side by side: the second and third have slots of their own on the floor', () => {
    newGame(repo, 'mine', NONE);
    const read = (path: string) => readFileSync(join(repo, 'games/mine', path), 'utf8');
    const screen = parse(read('screens/away/landing.yaml')) as ScreenDef;
    const { points } = (JSON.parse(read('rooms/away/landing.json')) as RoomFile).editor!;
    expect(screen.markers['arrival.1']).not.toEqual(screen.markers.arrival);
    expect(screen.markers['arrival.2']).not.toEqual(screen.markers.arrival);
    expect(screen.markers['arrival.2']).not.toEqual(screen.markers['arrival.1']);
    // (the floor is a rectangle)
    const corners = screen.pixelMetric!.floor![0].points;
    const xs = corners.map(p => p.x);
    const ys = corners.map(p => p.y);
    for (const slot of [points['arrival.1'], points['arrival.2']]) {
      expect(slot.x).toBeGreaterThan(Math.min(...xs));
      expect(slot.x).toBeLessThan(Math.max(...xs));
      expect(slot.y).toBeGreaterThan(Math.min(...ys));
      expect(slot.y).toBeLessThan(Math.max(...ys));
    }
  });

  it('refuses an existing directory', () => {
    mkdirSync(join(repo, 'games/mine'), { recursive: true });
    writeFileSync(join(repo, 'games/mine/keep.txt'), 'mine');
    expect(() => newGame(repo, 'mine', NONE)).toThrow(/already exists/);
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
    newGame(repo, 'mine', NONE);
    expect(readFileSync(join(repo, 'games/mine/.gitignore'), 'utf8')).toBe('/art/\n/audio/\n/models/\n/movies/\n/space/\n');
  });
});
