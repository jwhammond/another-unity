// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { flagsIndex } from './flagsIndex';
import { choice, conversation, exit, game, object, screen } from './testGame';

describe('flagsIndex', () => {
  it('lists setters and users', () => {
    const open = { id: 'open', kind: 'bool' as const };
    const seen = { id: 'seen', kind: 'counter' as const };
    const c = game({
      screens: [screen('away.a')],
      objects: [
        object('away.a.lever', 'away.a', [{ do: [{ flag: { set: 'open' } }, { flag: { set: 'open' } }] }], { name: 'Lever' }),
        object('away.a.door', 'away.a', [exit('away.a', 'arrival', 'open')], { name: 'Door' }),
      ],
      conversations: [conversation('talk', choice(2, 1, { results: [[{ when: { flags: [{ flag: 'open' }] }, do: [{ flag: { add: { flag: 'seen', by: 1 } } }] }]] }))],
      flags: { open, seen },
    });
    const talk = { kind: 'conversation', id: 'talk', label: 'talk: menu 2, choice 1' };
    expect(flagsIndex(c)).toEqual({
      open: {
        def: open,
        setBy: [{ kind: 'object', id: 'away.a.lever', label: 'Lever (use)' }],
        usedBy: [{ kind: 'object', id: 'away.a.door', label: 'Door (use)' }, talk],
      },
      seen: { def: seen, setBy: [talk], usedBy: [] },
    });
  });
});
