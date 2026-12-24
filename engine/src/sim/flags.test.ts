// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseGame } from '../content/parse';
import type { Effect, FlagTest } from '../content/types';
import { checkCondition } from './conditions';
import { runEffect } from './effects';
import { HeadlessPresenter } from './presenter';
import { R } from './result';
import { createInitialState } from './state';
import { World } from './world';

const files = Object.entries({
  'game.yaml': 'id: demo\nstart: { screen: room, entrance: door, awayTeam: [picard], leader: picard }\n',
  'screens/room.yaml': 'id: room\nmarkers: { door: { x: 0, z: 0 } }\n',
  'objects/picard.yaml': 'id: picard\nname: Picard\nscreen: room\ncrew: true\n',
  'flags.yaml': 'door_open: { kind: bool }\ntrust: { kind: counter, start: 2 }\n',
}).map(([path, text]) => ({ path, text }));

function world(): World {
  const content = parseGame(files);
  return new World(content, createInitialState(content), w => new HeadlessPresenter(w.clock));
}

const ctx = { verb: 'use' as const, target: null, who: 'picard', other: null, walked: false };
const run = (w: World, fx: Effect) => runEffect(w, fx, ctx, 'k');
const test = (w: World, ...flags: FlagTest[]) => checkCondition(w, { flags }, ctx, 'k');

describe('story flags', () => {
  it('starts each flag at its start value, 0 without one', () => {
    expect(world().state.flags).toEqual({ door_open: 0, trust: 2 });
  });

  it('a set flag passes an is-true test', async () => {
    const w = world();
    await run(w, { flag: { set: 'door_open' } });
    expect(test(w, { flag: 'door_open', is: true })).toBe(0);
  });

  it('an unset flag fails with FAILSTATE', () => {
    const w = world();
    expect(test(w, { flag: 'door_open', is: true }) & R.FAILSTATE).toBe(R.FAILSTATE);
    expect(test(w, { flag: 'door_open', is: false })).toBe(0);
  });

  it('add accumulates on a counter and atLeast reads it', async () => {
    const w = world();
    await run(w, { flag: { add: { flag: 'trust', by: 1 } } });
    await run(w, { flag: { add: { flag: 'trust', by: 1 } } });
    expect(w.state.flags.trust).toBe(4);
    expect(test(w, { flag: 'trust', atLeast: 4 })).toBe(0);
    expect(test(w, { flag: 'trust', equals: 4 })).toBe(0);
    expect(test(w, { flag: 'trust', atMost: 3 })).toBe(R.FAILSTATE);
    expect(test(w, { flag: 'trust', atLeast: 1 }, { flag: 'door_open', is: true })).toBe(R.FAILSTATE);
  });

  it('clear sets a bool flag to 0', async () => {
    const w = world();
    await run(w, { flag: { set: 'door_open' } });
    await run(w, { flag: { clear: 'door_open' } });
    expect(w.state.flags.door_open).toBe(0);
  });

  it('tests flags even when a passIfInactive check passes the condition early', () => {
    const w = world();
    w.state.objects.picard!.active = false;
    const cond = { checks: [{ object: 'picard', passIfInactive: true as const }], flags: [{ flag: 'door_open', is: true }] };
    expect(checkCondition(w, cond, ctx, 'k')).toBe(R.FAILSTATE);
  });
});
