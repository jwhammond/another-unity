// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * This engine's own away-team weapons, past the original's phaser (a game names them in rules.items): a grenade, thrown to burst
 * where it lands and hurt everyone round it, crew too, and gone once thrown; and a stun baton, a blow up close. The phaser rifle fires as the phaser does
 * (phaser.ts firePhaser).
 */
import { tooFar } from './conditions';
import { distance } from './geometry';
import { damageObject } from './phaser';
import { R } from './result';
import type { ActionContext, World } from './world';

/** How far a grenade's burst reaches (the floor's metres), and the damage at its middle and at its edge. */
export const GRENADE_REACH = 2.5;
export const GRENADE_NEAR = 1;
export const GRENADE_DAMAGE = { near: 8, far: 4 };
/** How close a blow is struck from (the floor's metres), and what it does. */
export const BATON_REACH = 1.2;
export const BATON_DAMAGE = 3;

/**
 * Throws the grenade (`item`) at `target`: it leaves the inventory for good, bursts there, and everyone with health on this screen
 * within GRENADE_REACH is hurt by the blast.
 */
export async function throwGrenade(world: World, actor: string, target: string, ctx: ActionContext, item?: string): Promise<number> {
  if (world.isIncapacitated(actor)) return R.FAILPHASER;
  const at = world.obj(target).pos;
  if (item !== undefined) {
    // (used up: out of the inventory and nowhere, as an object a script takes away is)
    const g = world.obj(item);
    g.inventory = false;
    g.active = false;
    g.screen = null;
    world.bus.emit({ type: 'objectChanged', id: item });
  }
  await world.presenter.show({ kind: 'grenade', from: actor, to: target });
  const screen = world.state.screen;
  for (const id of Object.keys(world.state.phaser)) {
    const o = world.state.objects[id];
    if (!o || o.screen !== screen || !world.content.objects[id]?.phaser) continue;
    const d = distance(o.pos, at);
    if (d > GRENADE_REACH) continue;
    await damageObject(world, id, d <= GRENADE_NEAR ? GRENADE_DAMAGE.near : GRENADE_DAMAGE.far, 'blast');
  }
  void ctx;
  return R.DIDSOMETHING;
}

/** Strikes `target` with the baton: walks up to it first if it is out of reach. Crew aren't struck, as they aren't phasered. */
export async function strike(world: World, actor: string, target: string, ctx: ActionContext): Promise<number> {
  const def = world.content.objects[target];
  if (!world.state.phaser[target] || !def?.phaser || def.crew || world.isIncapacitated(actor)) return R.FAILPHASER;
  const from = world.obj(actor).pos;
  const to = world.obj(target).pos;
  if (!ctx.walked && tooFar(world, from, to, BATON_REACH) && world.walkThenAct(actor, { ...to }, ctx, BATON_REACH)) return R.WALKING | R.DIDSOMETHING;
  await world.presenter.show({ kind: 'strike', from: actor, to: target });
  await damageObject(world, target, BATON_DAMAGE, 'blow');
  return R.DIDSOMETHING;
}
