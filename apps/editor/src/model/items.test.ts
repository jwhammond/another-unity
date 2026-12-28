// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  carryCheck, checkCarry, effectFx, fxEffect, isItem, itemRefs, items, itemState, objectPaths, PICKUP_REACH, pickupGroups, readPickup,
} from './items';
import { choice, conversation, exit, game, object, screen } from './testGame';

/** A panel that 'rod' is used on, a choice that gives it, and a door that needs it carried; a badge and a key besides. */
const c = game({
  screens: [screen('kessa.ruins'), screen('kessa.cave')],
  objects: [
    object('rod', null),
    object('panel', 'kessa.ruins', [{ when: { other: 'rod' }, do: [{ say: { who: 'captain', text: 'It fits.' } }] }]),
    object('door', 'kessa.ruins', [{ ...exit('kessa.cave'), when: { other: '$none', checks: [{ object: 'rod', status: 'inInventory' }] } }]),
    object('badge', null, [], { inventory: true }),
    object('key', null),
  ],
  conversations: [conversation('talk', choice(0, 1, {
    results: [[{ do: [{ alter: { object: 'rod', get: true, active: true } }, { alter: { object: 'key', get: true, active: true } }] }]],
  }))],
});

it('turns give, take and flag effects into the engine\'s and back', () => {
  expect(fxEffect({ give: 'rod' })).toEqual({ alter: { object: 'rod', get: true, active: true } });
  expect(fxEffect({ take: 'rod' })).toEqual({ alter: { object: 'rod', active: false } });
  expect(fxEffect({ flag: { set: 'met' } })).toEqual({ flag: { set: 'met' } });
  expect(effectFx({ alter: { object: 'rod', get: true, active: true }, stop: true })).toEqual({ give: 'rod' });
  expect(effectFx({ alter: { object: 'rod', active: false } })).toEqual({ take: 'rod' });
  expect(effectFx({ alter: { object: 'rod', get: true } })).toBeNull();
  expect(effectFx({ alter: { object: 'rod', active: false, state: 1 } })).toBeNull();
  expect(effectFx({ say: { who: 'captain', text: 'No.' } })).toBeNull();
  expect(effectFx({ flag: { set: 'met' } })).toEqual({ flag: { set: 'met' } });
  expect(fxEffect({ cutscene: 'intro' })).toEqual({ cutscene: 'intro' });
  expect(effectFx({ cutscene: 'intro', stop: true })).toEqual({ cutscene: 'intro' });
});

it('writes carrying as a check, and reads nothing else back as one', () => {
  expect(carryCheck({ item: 'rod' })).toEqual({ object: 'rod', status: 'inInventory' });
  expect(checkCarry({ object: 'rod', status: 'inInventory' })).toEqual({ item: 'rod' });
  // ("not carrying" the engine can't say: passIfInactive passes only an object that is inactive)
  expect(checkCarry({ object: 'rod', status: 'notInInventory', passIfInactive: true })).toBeNull();
  expect(checkCarry({ object: 'rod', status: 'notInInventory' })).toBeNull();
  expect(checkCarry({ object: 'rod', status: 'inInventory', passIfInactive: true })).toBeNull();
  expect(checkCarry({ object: 'rod', status: 'inInventory', state: 1 })).toBeNull();
  expect(checkCarry({ emptyAt: 'arrival' })).toBeNull();
});

it('reads the three states', () => {
  expect(itemState(object('rod', null, [], { inventory: true }))).toBe('carried');
  expect(itemState(object('rod', 'kessa.ruins'))).toBe('placed');
  expect(itemState(object('rod', null))).toBe('none');
});

describe('the pick-up rules', () => {
  const near = { dist: 0.6, at: 'rod' };
  const said = { speaker: 'captain', line: { text: 'Mine.', voice: 'v1' } };

  it('makes and reads them for both gestures', () => {
    const { get, use } = pickupGroups('rod', near, null);
    expect(get).toEqual([{ when: { near }, do: [{ alter: { object: 'rod', get: true }, stop: true }] }]);
    expect(use[0]!.when).toEqual({ other: '$none', near });
    expect(readPickup(object('rod', 'kessa.ruins', use, { on: { get, use } }))).toEqual({ said: null, walks: true, at: 'rod' });
  });

  it('keeps the marker it read', () => {
    const on = pickupGroups('rod', { dist: PICKUP_REACH, at: 'shelf' }, null);
    expect(readPickup(object('rod', 'kessa.ruins', [], { on }))).toEqual({ said: null, walks: true, at: 'shelf' });
  });

  it('has a line first and no walk on a click-only scene', () => {
    const { get, use } = pickupGroups('rod', null, said);
    expect(get).toEqual([{ do: [{ say: { who: 'captain', text: 'Mine.', voice: 'v1' } }, { alter: { object: 'rod', get: true }, stop: true }] }]);
    expect(use[0]!.when).toEqual({ other: '$none' });
    // (the author's own uses follow)
    const own = { when: { other: 'key' }, do: [{ flag: { set: 'met' } }] };
    expect(readPickup(object('rod', 'kessa.ruins', [], { on: { get, use: [...use, own] } }))).toEqual({ said, walks: false, at: null });
  });

  it('does not read rules of other shapes', () => {
    const { get, use } = pickupGroups('rod', near, null);
    const read = (on: Parameters<typeof object>[3]) => readPickup(object('rod', 'kessa.ruins', [], on));
    expect(read({})).toBeNull();
    expect(read({ on: { get } })).toBeNull();
    expect(read({ on: { get, use: pickupGroups('rod', null, null).use } })).toBeNull();
    expect(read({ on: { get: [...get, ...get], use } })).toBeNull();
    expect(read({ on: { get: pickupGroups('key', near, null).get, use: pickupGroups('key', near, null).use } })).toBeNull();
    // (hand-tuned reaches, which rewriting would lose)
    for (const tuned of [{ dist: 3, at: 'rod' }, { dist: PICKUP_REACH } as typeof near]) {
      expect(read({ on: pickupGroups('rod', tuned, null) })).toBeNull();
    }
    const more = [{ ...get[0]!, do: [...get[0]!.do, { flag: { set: 'met' } }] }];
    expect(read({ on: { get: more, use } })).toBeNull();
  });
});

it('finds where an item is used', () => {
  expect(itemRefs(c, 'rod').map(r => [r.kind, r.id])).toEqual([['use', 'panel'], ['give', 'talk'], ['carrying', 'door']]);
  expect(itemRefs(c, 'rod').map(r => r.label)).toEqual(['panel · use', 'talk · menu 0, choice 1', 'door · use']);
  expect(itemRefs(c, 'rod').map(r => r.source)).toEqual(['object', 'conversation', 'object']);
});

it('says which scene an item lies in', () => {
  const g = game({ screens: [screen('kessa.ruins')], objects: [object('rod', 'kessa.ruins')] });
  expect(itemRefs(g, 'rod')).toEqual([{ kind: 'placed', source: 'object', id: 'rod', label: 'ruins' }]);
});

it('finds takes inside a choice the player is offered, once per list', () => {
  const take = { do: [{ alter: { object: 'rod', active: false } }] };
  const g = game({
    screens: [screen('kessa.ruins')],
    objects: [object('rod', null), object('altar', 'kessa.ruins', [
      { do: [{ choose: { question: 'Leave it?', options: [{ text: 'Yes', do: [take] }, { text: 'No', do: [] }] } }] },
      take,
    ])],
  });
  expect(itemRefs(g, 'rod')).toEqual([{ kind: 'take', source: 'object', id: 'altar', label: 'altar · use' }]);
});

it('knows an item by its folder, its flag, or a rule about it', () => {
  expect(isItem(c, 'door', 'objects/items/door.yaml')).toBe(true);
  expect(isItem(c, 'door', 'objects/inventory/door.yaml')).toBe(true);
  expect(isItem(c, 'badge', 'objects/kessa/badge.yaml')).toBe(true); // inventory: true
  expect(isItem(c, 'key', 'objects/kessa/key.yaml')).toBe(true); // only given by a choice
  expect(isItem(c, 'rod')).toBe(true); // given, and tested as carried
  expect(isItem(c, 'panel', 'objects/kessa/panel.yaml')).toBe(false);
});

it('does not take an object for an item because a rule switches it off', () => {
  const g = game({
    screens: [screen('kessa.ruins')],
    objects: [object('door', 'kessa.ruins'), object('lever', 'kessa.ruins', [{ do: [{ alter: { object: 'door', active: false } }] }])],
  });
  expect(isItem(g, 'door', 'objects/kessa/door.yaml')).toBe(false);
  expect(items(g, {})).toEqual([]);
  expect(itemRefs(g, 'door').map(r => r.kind)).toEqual(['placed', 'take']);
});

it('lists the items, sorted', () => {
  expect(items(c, { panel: 'objects/items/panel.yaml' })).toEqual(['badge', 'key', 'panel', 'rod']);
  expect(items(c, {})).toEqual(['badge', 'key', 'rod']);
});

it('reads which file each object is in', () => {
  const files = [
    ['objects/items/rod.yaml', 'id: rod\nname: Rod\n'],
    ['objects/kessa/door.yaml', 'id: door\n'],
    ['objects/kessa/bad.yaml', 'id: [unclosed\n'],
    ['objects/kessa/anon.yaml', 'name: Nobody\n'],
    ['objects/kessa/empty.yaml', ''],
    ['screens/kessa.yaml', 'id: kessa\n'],
  ].map(([path, text]) => [path!, { path: path!, text: text! }] as const);
  expect(objectPaths(new Map(files))).toEqual({ rod: 'objects/items/rod.yaml', door: 'objects/kessa/door.yaml' });
});
