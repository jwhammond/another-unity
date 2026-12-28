// SPDX-License-Identifier: GPL-3.0-or-later
import { parseGame } from '@another-unity/engine';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { game, object, screen } from '../model/testGame';
import { deleteRefusal, ITEM_ID, ItemError, itemHeight, itemId, newItemFile, setCarried, setItemHeight } from './itemEdits';

describe('itemId', () => {
  it('makes an id from the name, numbered past any taken', () => {
    expect(itemId('Isolinear rod', () => false)).toBe('isolinear_rod');
    expect(itemId('Rod', id => id === 'rod')).toBe('rod_2');
    expect(itemId('Rod', id => id === 'rod' || id === 'rod_2')).toBe('rod_3');
  });

  it('always makes a valid id', () => {
    for (const [name, id] of [["Picard's  flûte!", 'picard_s_flute'], ['3D chess', 'd_chess'], ['  ', 'item']]) {
      expect(itemId(name!, () => false)).toBe(id);
      expect(id).toMatch(ITEM_ID);
    }
  });
});

it('newItemFile is an item file the game reads: neither carried nor anywhere', () => {
  const { path, text } = newItemFile('rod', 'Rod: the "good" one');
  expect(path).toBe('objects/items/rod.yaml');
  const c = parseGame([
    { path: 'game.yaml', text: 'id: test\nstart: { screen: a.b, entrance: arrival, awayTeam: [captain], leader: captain }\n' },
    { path: 'screens/a/b.yaml', text: 'id: a.b\nworld: a\nmarkers: { arrival: { x: 0, z: 0 } }\n' },
    { path: 'objects/captain.yaml', text: 'id: captain\nname: Captain\nscreen: a.b\ncrew: true\n' },
    { path, text },
  ]);
  expect(c.objects.rod).toEqual({ id: 'rod', name: 'Rod: the "good" one', screen: null });
});

describe('setCarried', () => {
  const text = '# the rod\nid: rod\nname: Rod # engraved\nscreen: null\n';

  it('sets and removes inventory, keeping comments', () => {
    const carried = setCarried(text, true);
    expect(carried).toBe(`${text}inventory: true\n`);
    expect(setCarried(carried, false)).toBe(text);
    expect(setCarried(text, false)).toBe(text);
  });

  it('refuses an item lying in a scene', () => {
    const placed = 'id: rod\nname: Rod\nscreen: a.b\ninventory: false\n';
    expect(() => setCarried(placed, true)).toThrow(ItemError);
    expect(() => setCarried(placed, false)).toThrow(ItemError);
  });
});

describe('deleteRefusal', () => {
  const uses = (id: string) => object(id, 'a.b', [{ when: { other: 'rod' }, do: [] }]);

  it('is null for an unused item', () => {
    const c = game({ screens: [screen('a.b')], objects: [object('rod', null, [], { name: 'Rod', inventory: true })] });
    expect(deleteRefusal(c, 'rod')).toBeNull();
    expect(deleteRefusal(c, 'no_such')).toBeNull();
  });

  it('names the rules that use it', () => {
    const rod = object('rod', null, [], { name: 'Rod' });
    expect(deleteRefusal(game({ screens: [screen('a.b')], objects: [rod, uses('panel')] }), 'rod'))
      .toBe('Rod is used by 1 rule: panel · use');
    const giver = object('giver', 'a.b', [{ when: { other: 'rod' }, do: [{ alter: { object: 'rod', active: false } }] }]);
    expect(deleteRefusal(game({ screens: [screen('a.b')], objects: [rod, giver, uses('panel')] }), 'rod'))
      .toBe('Rod is used by 2 rules: giver · use, panel · use');
  });

  it('counts two objects of the same name apart', () => {
    const door = (id: string) => ({ ...uses(id), name: 'Door' });
    const c = game({ screens: [screen('a.b')], objects: [object('rod', null, [], { name: 'Rod' }), door('door1'), door('door2')] });
    expect(deleteRefusal(c, 'rod')).toBe('Rod is used by 2 rules: Door · use, Door · use');
  });

  it('lists five and counts the rest', () => {
    const many = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(uses);
    const c = game({ screens: [screen('a.b')], objects: [object('rod', null, [], { name: 'Rod' }), ...many] });
    expect(deleteRefusal(c, 'rod')).toBe('Rod is used by 7 rules: p1 · use, p2 · use, p3 · use, p4 · use, p5 · use and 2 more');
  });

  it('says where a placed item lies', () => {
    const c = game({ screens: [screen('a.b')], objects: [object('rod', 'a.b', [], { name: 'Rod' }), uses('panel')] });
    expect(deleteRefusal(c, 'rod')).toBe('Rod lies in a.b');
  });
});

describe("an item's height", () => {
  it('is 0.15 m until set', () => {
    expect(itemHeight(undefined, 'rod')).toBe(0.15);
    expect(itemHeight('layout: {}\n', 'rod')).toBe(0.15);
    expect(itemHeight('items:\n  rod: {}\n', 'rod')).toBe(0.15);
  });

  it('is kept in editor.yaml beside what is there', () => {
    const text = '# arranged\nlayout:\n  positions:\n    a.b: { x: 1, y: 2 }\nitems:\n  key:\n    height: 0.05 # small\n';
    const out = setItemHeight(text, 'rod', 0.4);
    expect(out).toBe(`${text}  rod:\n    height: 0.4\n`);
    expect(itemHeight(out, 'rod')).toBe(0.4);
    expect(itemHeight(out, 'key')).toBe(0.05);
  });

  it('makes the file, or the maps in block style', () => {
    const alone = 'items:\n  rod:\n    height: 0.4\n';
    expect(setItemHeight(undefined, 'rod', 0.4)).toBe(alone);
    expect(setItemHeight('{}\n', 'rod', 0.4)).toBe(alone);
    expect(parse(setItemHeight('layout: {}\n', 'rod', 0.4))).toEqual({ layout: {}, items: { rod: { height: 0.4 } } });
    expect(setItemHeight('layout: {}\n', 'rod', 0.4)).toBe(`layout: {}\n${alone}`);
  });
});
