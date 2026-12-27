// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { checkGame } from './checks';
import { fxEffect } from './items';
import { buildScene, type SceneDraft } from './scene';
import { beam, choice, conversation, exit, game, object, screen } from './testGame';

const start = () => screen('away.a');
const messages = (...args: Parameters<typeof checkGame>) => checkGame(...args).map(p => `${p.severity}: ${p.message}`);

const draft = (more: Partial<SceneDraft> = {}): SceneDraft => ({
  id: 'away.a',
  world: 'away',
  kind: 'walkable',
  scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 160 } },
  floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 470 }, { x: 40, y: 470 }] }],
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [],
  ...more,
});

/** checkGame on a game of one scene drawn by the editor. */
function checkDraft(d: SceneDraft) {
  const built = buildScene(d);
  return checkGame(game({ screens: [built.screen] }), [], { 'away.a': built.room });
}

describe('checkGame', () => {
  it('has nothing to say about a sound game', () => {
    expect(checkDraft(draft())).toEqual([]);
  });

  it('flags an unreachable scene', () => {
    const c = game({
      screens: [start(), screen('away.b'), screen('away.c')],
      objects: [object('away.a.pad', 'away.a', [beam('away.b')]), object('away.c.door', 'away.c', [exit('away.a')])],
    });
    expect(checkGame(c, [])).toEqual([{ severity: 'warning', screen: 'away.c', message: 'no way from the start reaches this scene' }]);
  });

  it('flags an exit to a missing entry', () => {
    const c = game({ screens: [start(), screen('away.b')], objects: [object('away.a.door', 'away.a', [exit('away.b', 'from_a')])] });
    expect(checkGame(c, [])).toEqual([
      { severity: 'error', screen: 'away.a', object: 'away.a.door', message: 'exit to away.b: it has no entry "from_a"' },
    ]);
  });

  it('flags a flag set but never used', () => {
    const c = game({
      screens: [start()],
      objects: [object('away.a.lever', 'away.a', [{ do: [{ flag: { set: 'open' } }] }])],
      flags: { open: { id: 'open', kind: 'bool' } },
    });
    expect(messages(c, [])).toEqual(['warning: flag "open" is set but never used']);
  });

  it('flags a flag used but never set', () => {
    const c = game({
      screens: [start()],
      objects: [object('away.a.door', 'away.a', [exit('away.a', 'arrival', 'open')])],
      flags: { open: { id: 'open', kind: 'bool' } },
    });
    expect(messages(c, [])).toEqual(['error: flag "open" is used but never set']);
  });

  it('flags a choice nothing turns on', () => {
    const c = game({
      screens: [start()],
      objects: [
        object('away.a.guard', 'away.a', [{ do: [{ converse: { conversation: 'talk', situation: 0, key: 3, to: 'enabled' } }] }], { talk: '@talk,0' }),
      ],
      conversations: [conversation('talk',
        choice(0, 0, { changes: [{ situation: 0, key: 1, to: 'set' }] }),
        choice(0, 1, { state: 'disabled' }),
        choice(0, 2, { state: 'disabled' }),
        choice(0, 3, { state: 'disabled' }),
      )],
    });
    expect(checkGame(c, [])).toEqual([
      { severity: 'warning', conversation: 'talk', message: 'menu 0, choice 2 starts off and nothing turns it on' },
    ]);
  });

  it('flags a menu nothing leads to', () => {
    const c = game({
      screens: [start()],
      objects: [
        object('away.a.guard', 'away.a', [{ do: [{ alter: { object: 'away.a.guard', converseNow: '@talk,5' } }] }], { talk: '1@talk,0' }),
        object('away.a.oracle', 'away.a', [], { talk: '@other,?1' }),
      ],
      conversations: [
        conversation('talk', choice(0, 0, { next: 1 }), choice(1, 0), choice(5, 0), choice(7, 0, { next: 8 }), choice(8, 0)),
        conversation('other', choice(0, 0), choice(1, 0)),
      ],
    });
    expect(messages(c, [])).toEqual(['warning: nothing leads to menu 7', 'warning: nothing leads to menu 8']);
  });

  it('flags a missing picture', () => {
    const c = game({ screens: [start()] });
    const presentation = { art: { rooms: { 'away.a': { plate: 'art/rooms/away/a/plate.webp', depth: 'art/rooms/away/a/depth.png' } } } };
    expect(checkGame(c, ['art/rooms/away/a/depth.png'], {}, presentation)).toEqual([
      { severity: 'error', screen: 'away.a', message: 'missing picture art/rooms/away/a/plate.webp' },
    ]);
  });

  it('flags an entry off the floor', () => {
    const problems = checkDraft(draft({
      entries: { arrival: { x: 320, y: 400 }, edge: { x: 40, y: 470 }, side: { x: 20, y: 400 }, sky: { x: 320, y: 200 } },
      hotspots: [{ object: 'away.a.rock', kind: 'look', rect: [100, 100, 200, 200], walkTo: { x: 630, y: 400 } }],
    }));
    expect(problems.map(p => [p.severity, p.object, p.message])).toEqual([
      ['error', undefined, 'entry "side" is off the floor'],
      ['error', undefined, 'entry "sky" is above the floor\'s back edge: it is moved down onto it'],
      ['error', 'away.a.rock', 'the walk-to point is off the floor'],
    ]);
  });

  it('counts only open floor', () => {
    const d = draft();
    d.floor[0].open = false;
    expect(checkDraft(d).map(p => p.message)).toEqual(['entry "arrival" is off the floor']);
  });

  it('flags scale figures the engine cannot use', () => {
    const flat = draft({ scale: { near: { y: 460, scale: 200 }, far: { y: 300, scale: 200 } } });
    expect(checkDraft(flat)).toContainEqual(
      { severity: 'error', screen: 'away.a', message: 'the far scale figure must be smaller than the near one' });
    expect(checkDraft(draft({ floor: [], entries: {} }))).toEqual([
      { severity: 'error', screen: 'away.a', message: 'scale figures but no floor polygon: the scene plays flat' },
    ]);
  });

  it.each([
    ['the far figure is lower down than the near one', { near: { y: 300, scale: 256 }, far: { y: 460, scale: 160 } }],
    ['the two scales are nearly equal', { near: { y: 460, scale: 256 }, far: { y: 300, scale: 255 } }],
  ])('flags a scene that plays flat: %s', (_, scale) => {
    expect(checkDraft(draft({ scale }))).toEqual([
      { severity: 'error', screen: 'away.a', message: 'the scale figures give no perspective, so the scene plays flat: put the far one higher up and clearly smaller' },
    ]);
  });

  it('warns that the horizon was moved', () => {
    const steep = draft({ scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 2 } } });
    expect(checkDraft(steep)).toEqual([expect.objectContaining({ severity: 'warning', screen: 'away.a', message: expect.stringContaining('horizon was moved') })]);
  });

  it('lists station placeholders', () => {
    const c = game({ screens: [start()], objects: [object('away.a.helm', 'away.a', [{ do: [{ call: { hook: 'station.helm' } }] }])] });
    expect(checkGame(c, [])).toEqual([
      { severity: 'warning', screen: 'away.a', object: 'away.a.helm', message: 'station placeholder "station.helm"' },
    ]);
  });

  it('warns of each voice id with no file under audio/voice/, in conversations and in rules alike', () => {
    const c = game({
      screens: [start()],
      objects: [object('away.a.door', 'away.a', [], { on: { look: [{ do: [{ say: { who: 'okafor', text: 'Old stone.', voice: 'oka_door' } }] }] } })],
      conversations: [conversation('talk',
        choice(1, 1, { voice: 'cap_001', exchange: [{ speaker: 'vashti', text: 'Explorers.', voice: 'vsh_021' }], variants: { tal: { text: 'Hi.', voice: 'tal_001' } } }),
      )],
    });
    const media = ['audio/voice/cap_001.ogg', 'audio/voice/kessa/vsh_021.opus', 'art/tal_001.png'];
    const voices = checkGame(c, media).filter(p => p.message.startsWith('voice'));
    expect(voices).toEqual([
      { severity: 'warning', conversation: 'talk', message: 'voice "tal_001" has no file under audio/voice/: the game shows the text alone' },
      { severity: 'warning', object: 'away.a.door', message: 'voice "oka_door" has no file under audio/voice/: the game shows the text alone' },
    ]);
  });
});

describe('item checks', () => {
  const icon = 'art/items/rod/icon.png';
  const picture = 'art/items/rod/picture.png';
  const plate = 'art/rooms/away/a/plate.webp';
  /** away.a has a background picture, so what lies in it is drawn. */
  const iconned = { art: { icons: { rod: icon }, rooms: { 'away.a': { plate } } } };
  /** The rod's icon, and its layer in away.a drawn with `image`. */
  const layered = (image: string) =>
    ({ art: { icons: { rod: icon }, rooms: { 'away.a': { plate, masks: [{ object: 'rod', image, rect: [1, 2, 3, 4], depth: 6, card: true }] } } } });
  const paths = { rod: 'objects/items/rod.yaml' };
  const rod = (on: string | null, more: Parameters<typeof object>[3] = {}) => object('rod', on, [], { name: 'Old rod', ...more });
  const usesRod = object('away.a.panel', 'away.a', [{ when: { other: 'rod' }, do: [{ say: { who: 'captain', text: 'It fits.' } }] }]);
  const gives = fxEffect({ give: 'rod' });
  const itemProblems = (objects: Parameters<typeof game>[0]['objects'], presentation: unknown, media: string[] = [icon, plate]) =>
    checkGame(game({ screens: [start()], objects }), media, {}, presentation, paths).filter(p => p.object === 'rod');

  const noIcon = { severity: 'warning', object: 'rod', message: 'Old rod has no icon' };
  const unobtainable = {
    severity: 'warning', object: 'rod',
    message: 'Old rod is used but the team can never get it: not carried at the start, lying nowhere, given by nothing',
  };
  const invisible = { severity: 'error', screen: 'away.a', object: 'rod', message: 'Old rod lies in away.a with no picture: it would be invisible' };

  it('has nothing to say about an item with an icon, placed with a layer', () => {
    expect(itemProblems([rod('away.a'), usesRod], layered(icon))).toEqual([]);
  });

  it('flags an item with no icon; one naming a picture the game has not is a missing picture, said once', () => {
    expect(itemProblems([rod(null)], {})).toEqual([noIcon]);
    expect(itemProblems([rod(null)], iconned, [])).toEqual([]);
    expect(messages(game({ screens: [start()], objects: [rod(null)] }), [plate], {}, iconned, paths).filter(m => /icon/.test(m)))
      .toEqual([`error: missing picture ${icon}`]);
  });

  it('flags an item used but never obtainable', () => {
    expect(itemProblems([rod(null), usesRod], iconned)).toEqual([unobtainable]);
    const takes = object('away.a.slot', 'away.a', [{ do: [{ alter: { object: 'rod', active: false } }] }]);
    expect(itemProblems([rod(null), takes], iconned)).toEqual([unobtainable]);
    const needs = object('away.a.door', 'away.a', [{ when: { other: '$none', checks: [{ object: 'rod', status: 'inInventory' }] }, do: [] }]);
    expect(itemProblems([rod(null), needs], iconned)).toEqual([unobtainable]);
  });

  it('does not count the item\'s own pick-up rules as giving it once it lies nowhere', () => {
    const own = rod(null, { on: { get: [{ do: [{ alter: { object: 'rod', get: true }, stop: true }] }] } });
    expect(itemProblems([own, usesRod], iconned)).toEqual([unobtainable]);
  });

  it('counts an item carried at the start or given by a rule as obtainable', () => {
    expect(itemProblems([rod(null, { inventory: true }), usesRod], iconned)).toEqual([]);
    const giver = object('away.a.crate', 'away.a', [{ do: [gives] }]);
    expect(itemProblems([rod(null), usesRod, giver], iconned)).toEqual([]);
    // (a hand-written give, without `active`)
    const own = object('away.a.crate', 'away.a', [{ do: [{ alter: { object: 'rod', get: true } }] }]);
    expect(itemProblems([rod(null), usesRod, own], iconned)).toEqual([]);
  });

  it('flags an item lying in a scene with no picture', () => {
    expect(itemProblems([rod('away.a')], iconned)).toEqual([invisible]);
    expect(itemProblems([rod('away.a')], layered(picture))).toEqual([invisible]);
    expect(itemProblems([rod('away.a')], layered(picture), [icon, picture, plate])).toEqual([]);
  });

  it('warns of an item lying in a scene the game draws no pictures in', () => {
    const greybox = { art: { icons: { rod: icon }, rooms: { 'away.a': { masks: layered(icon).art.rooms['away.a'].masks } } } };
    const undrawn = {
      severity: 'warning', screen: 'away.a', object: 'rod',
      message: "Old rod lies in away.a, which has no background picture yet: the game won't draw it until it has one",
    };
    expect(itemProblems([rod('away.a')], greybox)).toEqual([undrawn]);
    // (a plate the game has not is left out, as the engine leaves it)
    expect(itemProblems([rod('away.a')], layered(icon), [icon])).toEqual([undrawn]);
    // (an art model does as well as a plate)
    const modelled = { art: { icons: { rod: icon }, rooms: { 'away.a': { gltf: 'art/rooms/away/a/room.glb', masks: greybox.art.rooms['away.a'].masks } } } };
    expect(itemProblems([rod('away.a')], modelled, [icon, 'art/rooms/away/a/room.glb'])).toEqual([]);
  });

  it('warns of a give of an item lying in a scene', () => {
    const giver = object('away.a.crate', 'away.a', [{ do: [gives] }], { name: 'Crate' });
    expect(itemProblems([rod('away.a'), giver], layered(icon))).toEqual([{
      severity: 'warning', screen: 'away.a', object: 'rod',
      message: 'Crate · use gives Old rod, which lies in away.a: giving it takes it out of the scene',
    }]);
  });
});
