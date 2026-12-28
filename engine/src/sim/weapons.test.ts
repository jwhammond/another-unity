// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Effect, ObjectDef } from '../content/types';
import { makeWorld } from '../testing/fixture';
import { firePhaser } from './phaser';
import type { HeadlessPresenter } from './presenter';
import { R } from './result';
import { settle } from './settle';
import { BATON_DAMAGE, GRENADE_DAMAGE, strike, throwGrenade } from './weapons';
import type { ActionContext, World } from './world';

const mark = (n: string): Effect => ({ call: { hook: 'mark', args: { n } } });
// (the guard stands at the panel, (10, 0); the crew at the door, (0, 0))
const guard: ObjectDef = {
  id: 'guard', name: 'Guard', screen: 'room', at: 'panel',
  phaser: { health: 4, threshold: 1, damageFrom: 2, gtpFrom: 9, on: { stun: [{ do: [mark('stun')] }], kill: [{ do: [mark('kill')] }] } },
};
const kit = ['phaser', 'rifle', 'grenade', 'baton'].map((id): ObjectDef => ({ id, name: id, screen: null, inventory: true }));

function setup(): { w: World; seen: string[]; events: unknown[] } {
  const w = makeWorld([guard, ...kit], { rules: { items: { phaser: 'phaser', rifle: 'rifle', grenade: 'grenade', baton: 'baton' }, lines: {} } });
  const seen: string[] = [];
  const events: unknown[] = [];
  w.hooks.register('mark', (_w, _ctx, args) => {
    seen.push(String(args.n));
    return 0;
  });
  w.bus.on(e => { if (e.type === 'collapsed' || e.type === 'hurt') events.push(e); });
  return { w, seen, events };
}

const ctx = (target: string, other: string, over: Partial<ActionContext> = {}): ActionContext => ({ verb: 'use', target, who: 'picard', other, walked: false, ...over });

async function run(w: World, f: () => Promise<number>): Promise<number> {
  let r = -1;
  void w.enqueue(async () => {
    r = await f();
  });
  await settle(w);
  return r;
}

const log = (w: World) => (w.presenter as HeadlessPresenter).log;

describe('the weapons past the phaser', () => {
  it('the rifle fires as the phaser does, a point harder', async () => {
    const { w } = setup();
    w.state.phaserSetting = 2;
    await run(w, () => firePhaser(w, 'picard', 'guard', ctx('guard', 'rifle'), 'rifle'));
    expect(w.state.phaser.guard!.health).toBe(2);
    expect(log(w)).toContain('rifle picard -> guard');
  });

  it('a grenade bursts where it lands and hurts everyone near it, crew too, by a blast', async () => {
    const { w, seen, events } = setup();
    expect(await run(w, () => throwGrenade(w, 'picard', 'guard', ctx('guard', 'grenade')))).toBe(R.DIDSOMETHING);
    expect(log(w)).toContain('grenade picard -> guard');
    // (the guard took the middle of it; the crew at the door, ten metres off, nothing)
    expect(w.state.phaser.guard!.health).toBe(Math.max(-1, 4 - GRENADE_DAMAGE.near));
    expect(seen).toEqual(['kill']);
    expect(w.state.phaser.picard!.health).toBe(10);
    // (Data beside the guard is caught by it too, and goes down to it)
    w.obj('data').pos = { x: 10.5, z: 0 };
    w.state.phaser.guard!.health = 4;
    await run(w, () => throwGrenade(w, 'picard', 'guard', ctx('guard', 'grenade')));
    expect(events).toContainEqual({ type: 'collapsed', id: 'data', cause: 'blast' });
  });

  it('a grenade thrown from the inventory is used up', async () => {
    const { w } = setup();
    expect(w.obj('grenade').inventory).toBe(true);
    await run(w, () => throwGrenade(w, 'picard', 'guard', ctx('guard', 'grenade'), 'grenade'));
    expect(w.obj('grenade')).toMatchObject({ inventory: false, active: false, screen: null });
  });

  it('the baton strikes a blow (walking up first where there is a floor to walk on); it is never used on the crew', async () => {
    const { w, seen } = setup();
    // (this room has no walkable floor: as for any action that wants to be near, it goes on as if it were)
    w.obj('picard').pos = { x: 9.5, z: 0 };
    await run(w, () => strike(w, 'picard', 'guard', ctx('guard', 'baton')));
    expect(log(w)).toContain('strike picard -> guard');
    expect(w.state.phaser.guard!.health).toBe(4 - BATON_DAMAGE);
    expect(seen).toEqual(['stun']);
    expect(await run(w, () => strike(w, 'picard', 'data', ctx('data', 'baton')))).toBe(R.FAILPHASER);
  });

  it('a game without these weapons uses its items as it always did', async () => {
    const w = makeWorld([guard, ...kit], { rules: { items: { phaser: 'phaser' }, lines: {} } });
    void w.act('use', { target: 'guard', other: 'grenade' });
    await settle(w);
    expect((w.presenter as HeadlessPresenter).log.some(l => l.startsWith('grenade'))).toBe(false);
  });
});
