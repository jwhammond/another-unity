// SPDX-License-Identifier: GPL-3.0-or-later
import { makeGame, settle, type GameRules } from '@another-unity/engine';
import { describe, expect, it } from 'vitest';
import { Play } from './play';

describe('Play', () => {
  it("keeps to the game's walking speed when loaded from a save", async () => {
    const rules: GameRules = { walkSpeed: 1, items: {}, lines: {} };
    const content = makeGame([], { rules });
    const play = Play.fromSave(content, Play.from(content).world.save());
    const before = play.world.clock.now;
    void play.world.act('walk', { to: { x: 2, z: 0 } });
    await settle(play.world);
    const fresh = Play.from(makeGame([], { rules: { items: {}, lines: {} } }));
    const start = fresh.world.clock.now;
    void fresh.world.act('walk', { to: { x: 2, z: 0 } });
    await settle(fresh.world);
    expect(play.world.clock.now - before).toBe(2 * (fresh.world.clock.now - start));
  });

  it("takes as long over a walk as the game's walking speed says", async () => {
    const ticks = async (rules: GameRules) => {
      const play = Play.from(makeGame([], { rules }));
      const before = play.world.clock.now;
      void play.world.act('walk', { to: { x: 2, z: 0 } });
      await settle(play.world);
      return play.world.clock.now - before;
    };
    expect(await ticks({ walkSpeed: 1, items: {}, lines: {} })).toBe(2 * (await ticks({ items: {}, lines: {} })));
  });
});
