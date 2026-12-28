// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { sceneGraph } from './graph';
import { beam, exit, game, object, screen } from './testGame';

describe('sceneGraph', () => {
  it('lists the scenes with what is in them', () => {
    const c = game({
      screens: [screen('away.a'), { ...screen('ship.bridge'), startup: { closeup: true } }, { ...screen('away.plain'), width: 1024 }],
      objects: [object('away.a.guard', 'away.a', [], { talk: 'Halt.' }), object('away.a.rock', 'away.a')],
    });
    expect(sceneGraph(c).nodes).toEqual([
      { id: 'away.a', world: 'away', kind: 'walkable', width: 640, hotspots: 2, talks: 1 },
      { id: 'ship.bridge', world: 'ship', kind: 'click', width: 640, hotspots: 0, talks: 0 },
      { id: 'away.plain', world: 'away', kind: 'walkable', width: 1024, hotspots: 0, talks: 0 },
    ]);
  });

  it('marks a guarded exit conditional', () => {
    const c = game({
      screens: [screen('away.a'), screen('away.b')],
      objects: [object('away.a.door', 'away.a', [exit('away.b', 'arrival', 'open')])],
    });
    expect(sceneGraph(c).edges).toEqual([
      { from: 'away.a', to: 'away.b', entry: 'arrival', via: 'away.a.door', kind: 'exit', condition: { flags: [{ flag: 'open', is: true }], carrying: [] }, twoWay: false },
    ]);
  });

  it('is unconditional when any rule leads there without a flag, and looks inside choices', () => {
    const c = game({
      screens: [screen('away.a'), screen('away.b')],
      objects: [object('away.a.door', 'away.a', [
        exit('away.b', 'arrival', 'open'),
        { do: [{ choose: { question: 'Go?', options: [{ text: 'Yes', do: [exit('away.b')] }, { text: 'No', do: [] }] } }] },
      ])],
    });
    expect(sceneGraph(c).edges.map(e => e.condition)).toEqual([null]);
  });

  it('marks an exit gated on carrying conditional, with the items, inside choices too', () => {
    const held = (item: string) => ({ object: item, status: 'inInventory' as const });
    const c = game({
      screens: [screen('away.a'), screen('away.b'), screen('away.c')],
      objects: [object('away.a.door', 'away.a', [
        { ...exit('away.b'), when: { checks: [held('key')] } },
        { when: { checks: [held('rod')] }, do: [{ choose: { question: 'Go?', options: [{ text: 'Yes', do: [exit('away.c')] }, { text: 'No', do: [] }] } }] },
      ])],
    });
    expect(sceneGraph(c).edges.map(e => [e.to, e.condition])).toEqual([
      ['away.b', { flags: [], carrying: ['key'] }],
      ['away.c', { flags: [], carrying: ['rod'] }],
    ]);
  });

  it('marks a beam', () => {
    const c = game({
      screens: [screen('away.a'), screen('ship.bridge')],
      objects: [object('away.a.pad', 'away.a', [beam('ship.bridge')])],
    });
    expect(sceneGraph(c).edges).toMatchObject([{ to: 'ship.bridge', kind: 'beam', condition: null }]);
  });

  it('pairs two exits as two-way', () => {
    const c = game({
      screens: [screen('away.a'), screen('away.b'), screen('away.c')],
      objects: [
        object('away.a.to_b', 'away.a', [exit('away.b')]),
        object('away.b.to_a', 'away.b', [exit('away.a')]),
        object('away.b.to_c', 'away.b', [exit('away.c')]),
      ],
    });
    expect(sceneGraph(c).edges.map(e => [e.via, e.twoWay])).toEqual([['away.a.to_b', true], ['away.b.to_a', true], ['away.b.to_c', false]]);
  });

  it('leads where the cues of a cutscene that an object plays do, from the cutscene\'s screen', () => {
    const c = game({
      screens: [screen('away.a'), screen('away.b')],
      objects: [object('away.a.door', 'away.a', [{ do: [{ cutscene: 'leave' }] }])],
    });
    c.cutscenes = { leave: { id: 'leave', screen: 'away.a', length: 2, cues: [
      { t: 0, do: { caption: { text: 'Later' } } }, { t: 1, do: { screen: { to: 'away.b', entrance: 'arrival' } } }] } };
    expect(sceneGraph(c).edges).toEqual([
      { from: 'away.a', to: 'away.b', entry: 'arrival', via: 'away.a.door', kind: 'exit', condition: null, twoWay: false },
    ]);
  });
});
