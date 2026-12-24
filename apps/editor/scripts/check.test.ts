// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { check } from './check';
import { newGame } from './newGame';

let repo: string;
const put = (path: string, text: string) => writeFileSync(join(repo, 'games/mine', path), text);

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'au-check-'));
  newGame(repo, 'mine');
});
afterEach(() => { rmSync(repo, { recursive: true, force: true }); });

describe('editor:check', () => {
  const BRIDGE = 'warning: ship.bridge: no way from the start reaches this scene';

  it('passes a new game, and builds nothing', () => {
    // (the bridge is there to link to)
    expect(check(repo, 'mine')).toEqual({ lines: [BRIDGE], errors: 0 });
    expect(existsSync(join(repo, 'games/mine/models'))).toBe(false);
  });

  it("names each room file that isn't JSON or that greybox can't build, as an error", () => {
    put('rooms/away/landing.json', '{ "screen": "away.landing", ');
    put('rooms/ship/bridge.json', '{ "screen": "ship.bridge" }\n');
    const { lines, errors } = check(repo, 'mine');
    expect(errors).toBe(2);
    expect(lines.slice(0, 2)).toEqual([
      expect.stringMatching(/^error: rooms\/away\/landing\.json: JSON error: /),
      expect.stringMatching(/^error: rooms\/ship\/bridge\.json: not a room: /),
    ]);
    expect(existsSync(join(repo, 'games/mine/models'))).toBe(false);
  });

  it("reports a game the engine can't read, and presentation.yaml and voices.yaml the game app can't, as errors", () => {
    put('game.yaml', 'id: mine\n');
    put('presentation.yaml', 'art: [\n');
    put('voices.yaml', 'other: 7\n');
    const { lines, errors } = check(repo, 'mine');
    expect(errors).toBe(lines.length);
    expect(lines).toContainEqual(expect.stringMatching(/^error: presentation\.yaml: YAML error: /));
    expect(lines).toContainEqual(expect.stringMatching(/^error: voices\.yaml: other: /));
    expect(lines).toContainEqual(expect.stringMatching(/^error: game\.yaml: /));
  });

  it('lists warnings without counting them as errors', () => {
    put('flags.yaml', 'unused: { kind: bool, start: 1 }\n');
    put('objects/crew/captain.yaml', 'id: captain\nname: Captain\nscreen: null\ncrew: true\non:\n  look:\n    - do: [{ flag: { set: unused } }]\n');
    const { lines, errors } = check(repo, 'mine');
    expect(errors).toBe(0);
    expect(lines).toEqual([BRIDGE, 'warning: flag "unused" is set but never used']);
  });
});
