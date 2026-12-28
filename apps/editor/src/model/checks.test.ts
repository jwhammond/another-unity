// SPDX-License-Identifier: GPL-3.0-or-later
import type { ChoiceOption, Cue, Effect, ObjectDef, RuleGroup, ScreenDef } from '@another-unity/engine';
import { describe, expect, it } from 'vitest';
import { checkGame, cutsceneChecks, lookChecks } from './checks';
import { NEW_FLOOR } from '../map/mapEdits';
import { fxEffect, itemRefs } from './items';
import { flagsIndex } from './flagsIndex';
import { ruleSources } from './rules';
import type { DepthNotes } from '@another-unity/lift/room';
import { frontBasis } from '../scene/frontMap';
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

  /** A scene 1024 wide, its ground reaching x 1020, with an entry and a crate out east, as the editor draws it. */
  const wide = () => buildScene(draft({
    width: 1024,
    floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 1020, y: 300 }, { x: 1020, y: 470 }, { x: 40, y: 470 }] }],
    entries: { arrival: { x: 320, y: 400 }, east: { x: 1000, y: 400 } },
    hotspots: [{ object: 'away.a.crate', kind: 'look', rect: [900, 300, 960, 380], walkTo: { x: 930, y: 400 } }],
  }));
  const geometry = (built: ReturnType<typeof wide>, presentation: unknown = {}, media: string[] = []) =>
    checkGame(game({ screens: [built.screen] }), media, { 'away.a': built.room }, presentation).map(p => [p.severity, p.object, p.message]);

  it("has nothing to say about a wide scene with everything within its width", () => {
    expect(geometry(wide())).toEqual([]);
  });

  it("reports a hotspot beyond the scene's width", () => {
    const built = wide();
    // (a room edited by hand)
    built.room.hotspots[0].rect = [1100, 300, 1160, 380];
    expect(geometry(built)).toEqual([['error', 'away.a.crate', "the hotspot lies beyond the scene's width (1024)"]]);
    // (one reaching past the edge can still be clicked where it is in the scene)
    built.room.hotspots[0].rect = [1000, 300, 1060, 380];
    expect(geometry(built)).toEqual([]);
  });

  it("reports floor corners, entries and hotspots beyond a screen's width, and masks and their strips past it", () => {
    const built = wide();
    // (the screen narrowed by hand)
    built.screen.width = 800;
    built.screen.pixelMetric!.centerX = 400;
    // (a mask's rect, and its strips', is x, y, w, h)
    const strip = (rect: number[]) => ({ image: 'art/rooms/away/a/door.1.png', frames: 2, cell: [40, 200], rect, delays: [100, 100], loop: false });
    const presentation = { art: { rooms: { 'away.a': { masks: [
      { object: 'away.a.mask_post', image: 'art/rooms/away/a/post.png', rect: [820, 100, 40, 200], depth: 300 },
      { object: 'away.a.mask_pillar', image: 'art/rooms/away/a/pillar.png', rect: [700, 100, 160, 200], depth: 300 },
      { object: 'away.a.mask_door', image: 'art/rooms/away/a/door.png', rect: [700, 100, 40, 200], depth: 300, strips: { 1: strip([820, 100, 40, 200]), 2: strip([700, 100, 40, 200]) } },
    ] } } } };
    const media = ['post', 'pillar', 'door', 'door.1'].map(name => `art/rooms/away/a/${name}.png`);
    expect(geometry(built, presentation, media)).toEqual([
      ['error', undefined, "floor polygon ground lies beyond the scene's width (800)"],
      ['error', 'away.a.crate', "the hotspot lies beyond the scene's width (800)"],
      ['error', 'away.a.mask_post', "the mask lies beyond the scene's width (800)"],
      ['error', 'away.a.mask_door', "the mask's strip 1 lies beyond the scene's width (800)"],
      ['error', undefined, 'entry "east" lies beyond the scene\'s width (800)'],
      ['error', 'away.a.crate', "the walk-to point lies beyond the scene's width (800)"],
    ]);
  });

  it('says a wide scene needs a floor, not only that its screen is refused', () => {
    expect(checkDraft(draft({ width: 1024, floor: [], entries: {} }))).toEqual([
      { severity: 'error', screen: 'away.a', message: 'a wide scene needs a floor' },
    ]);
    // (its last floor polygon deleted in the editor: the screen no longer parses, so the content is from before, and
    // the room, written alongside it, has no floor)
    const built = wide();
    built.room = buildScene(draft({ width: 1024, floor: [], entries: {} })).room;
    expect(geometry(built)).toEqual([['error', undefined, 'a wide scene needs a floor']]);
  });

  it('says a floorless scene widened by a picture needs a floor', () => {
    // (a 640 scene with no floor takes a wide picture: its room is written wide, its screen refused, so the content's
    // screen is still the 640 one)
    const built = buildScene(draft({ floor: [], entries: {} }));
    built.room = buildScene(draft({ width: 1024, floor: [], entries: {} })).room;
    expect(built.room.projection.centerX).toBe(512);
    expect(geometry(built)).toEqual([['error', undefined, 'a wide scene needs a floor']]);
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

  it('warns where the floor needs figures over twice full size', () => {
    const big = draft({
      id: 'away.a',
      scale: { near: { y: 460, scale: 480 }, far: { y: 300, scale: 160 } },
      floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 479 }, { x: 40, y: 479 }] }],
    });
    expect(checkDraft(big).filter(p => p.message.includes('full size'))).toEqual([{
      severity: 'warning', screen: 'away.a',
      message: 'the floor at row 479 needs figures drawn at 203% of full size: the engine draws at most 200%, so they stop growing there',
    }]);
    expect(checkDraft(draft({ scale: NEW_FLOOR.scale, floor: NEW_FLOOR.floor }))).toEqual([]);
  });

  it('rounds the needed size up, so a need just over the most never reads as the most', () => {
    // (a scale of 513 at row 479: 200.4% of full size)
    const over = draft({
      id: 'away.a',
      scale: { near: { y: 460, scale: 475 }, far: { y: 300, scale: 155 } },
      floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 600, y: 300 }, { x: 600, y: 479 }, { x: 40, y: 479 }] }],
    });
    expect(checkDraft(over).filter(p => p.message.includes('full size'))).toEqual([{
      severity: 'warning', screen: 'away.a',
      message: 'the floor at row 479 needs figures drawn at 201% of full size: the engine draws at most 200%, so they stop growing there',
    }]);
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

describe('depth checks', () => {
  const DEPTH = 'art/rooms/away/a/depth.png';
  const FRONT = 'art/rooms/away/a/front.png';
  const presentation = { art: { rooms: { 'away.a': { depth: DEPTH, front: FRONT } } } };
  /** Notes of a depth map imported into the scene as drawn: a good fit, made for it. */
  const notesOf = (d: SceneDraft, more: Partial<DepthNotes> = {}): DepthNotes =>
    ({ kind: 'relative', size: [640, 480], p90: 0.6, samples: 5000, basis: frontBasis(d), ...more });
  /** checkGame's problems about the scene's depth, with its depth map and front map named and in the game. */
  function depthProblems(d: SceneDraft) {
    const built = buildScene(d);
    return checkGame(game({ screens: [built.screen] }), [DEPTH, FRONT], { 'away.a': built.room }, presentation)
      .map(p => `${p.severity} ${p.screen}: ${p.message}`);
  }

  it('has nothing to say about a front map made for the scene as it is, that fits its floor', () => {
    expect(depthProblems(draft({ depth: notesOf(draft()) }))).toEqual([]);
    expect(depthProblems(draft({ depth: notesOf(draft(), { kind: 'metric', far: 80 }) }))).toEqual([]);
  });

  it('flags a depth map that is not 4:3 and at least 640×480', () => {
    expect(depthProblems(draft({ depth: notesOf(draft(), { size: [800, 480] }) }))).toEqual([
      'error away.a: the depth map is 800×480: a depth map is 4:3, at least 640×480',
    ]);
    expect(depthProblems(draft({ depth: notesOf(draft(), { size: [320, 240] }) }))).toEqual([
      'error away.a: the depth map is 320×240: a depth map is 4:3, at least 640×480',
    ]);
  });

  it("flags a wide scene's depth map that is not its shape, or smaller than it (Plan 43)", () => {
    const wide = draft({ width: 1024 });
    expect(depthProblems({ ...wide, depth: notesOf(wide, { size: [2048, 960] }) })).toEqual([]);
    expect(depthProblems({ ...wide, depth: notesOf(wide, { size: [1280, 960] }) })).toEqual([
      "error away.a: the depth map is 1280×960: a depth map has the scene's shape, at least 1024×480",
    ]);
    expect(depthProblems({ ...wide, depth: notesOf(wide, { size: [512, 240] }) })).toEqual([
      "error away.a: the depth map is 512×240: a depth map has the scene's shape, at least 1024×480",
    ]);
    // (a shape whose width rounds to the scene's: 2000×900 paints a scene 1067 wide)
    const rounded = draft({ width: 1067 });
    expect(depthProblems({ ...rounded, depth: notesOf(rounded, { size: [2000, 900] }) })).toEqual([]);
  });

  it('warns of an estimate that fits the floor poorly', () => {
    expect(depthProblems(draft({ depth: notesOf(draft(), { p90: 9.5 }) }))).toEqual([
      'warning away.a: the depth map fits the floor to within 9.5 rows (90th percentile): over 6, it is unreliable and masks may be needed',
    ]);
  });

  it("warns of a rendered depth that disagrees with the floor's scale", () => {
    expect(depthProblems(draft({ depth: notesOf(draft(), { kind: 'metric', far: 80, p90: 7.2 }) }))).toEqual([
      "warning away.a: the rendered depth disagrees with the floor's scale by 7.2 rows (90th percentile): check the scale figures and the camera",
    ]);
  });

  it('warns of a front map out of date with the floor, scale or camera', () => {
    const before = draft();
    const stale = (more: Partial<SceneDraft>) => depthProblems(draft({ ...more, depth: notesOf(before) }));
    const out = ['warning away.a: the front map is out of date with the floor, scale or camera: saving makes it again'];
    expect(stale({ floor: [{ ...before.floor[0], points: before.floor[0].points.map(p => (p.y === 470 && p.x === 600 ? { x: 600, y: 474 } : p)) }] })).toEqual(out);
    expect(stale({ scale: { near: { y: 460, scale: 256 }, far: { y: 300, scale: 150 } } })).toEqual(out);
    expect(stale({ camera: { focalPx: 600, pitch: 10 } })).toEqual(out);
  });

  it('warns that a click-only scene does not use its front map', () => {
    const click = draft({ kind: 'click', scale: null, floor: [], entries: { arrival: { x: 320, y: 240 } } });
    expect(depthProblems({ ...click, depth: notesOf(draft()) })).toEqual([
      'warning away.a: a click-only scene has no per-pixel depth: its front map is not used',
    ]);
    // (named in presentation.yaml without notes: still not used)
    expect(depthProblems(click)).toEqual(['warning away.a: a click-only scene has no per-pixel depth: its front map is not used']);
  });

  it('warns that a walkable scene with no perspective does not use its front map, and is never stale', () => {
    expect(depthProblems(draft({ scale: null, depth: notesOf(draft()) }))).toEqual([
      'warning away.a: per-pixel depth needs a walkable scene with its scale set: its front map is not used',
    ]);
  });

  it('says nothing of a scene without a depth map', () => {
    const built = buildScene(draft());
    expect(checkGame(game({ screens: [built.screen] }), [], { 'away.a': built.room }, {})).toEqual([]);
  });
});

describe('route checks', () => {
  const card = { art: { cards: { 'away.a.guard': {} } } };
  const points = [{ x: 100, y: 400 }, { x: 500, y: 400 }];

  /** checkGame on a drawn scene with a routed guard in it. */
  function checkRoute(route: ObjectDef['route'], presentation: unknown = card, d = draft()) {
    const built = buildScene(d);
    const guard = object('away.a.guard', 'away.a', [], { name: 'Guard', route });
    return checkGame(game({ screens: [built.screen], objects: [guard] }), [], { 'away.a': built.room }, presentation);
  }
  const warning = (message: string) => ({ severity: 'warning', screen: 'away.a', object: 'away.a.guard', message });

  it('has nothing to say about a route on the floor with a card', () => {
    expect(checkRoute({ points, loop: true })).toEqual([]);
  });

  it('warns of a point off the floor', () => {
    expect(checkRoute({ points: [points[0]!, { x: 20, y: 400 }], loop: true })).toEqual([warning("Guard's route point 2 is off the floor")]);
  });

  it("warns of a point beyond the scene's width, and not also of its being off the floor", () => {
    const wide = draft({ width: 1024, floor: [{ region: 'ground', open: true, points: [{ x: 40, y: 300 }, { x: 1020, y: 300 }, { x: 1020, y: 470 }, { x: 40, y: 470 }] }] });
    expect(checkRoute({ points: [points[0]!, { x: 1000, y: 400 }], loop: true }, card, wide)).toEqual([]);
    expect(checkRoute({ points: [points[0]!, { x: 1100, y: 400 }], loop: true }, card, wide))
      .toEqual([warning("Guard's route point 2 lies beyond the scene's width (1024)")]);
    // (as on a scene narrowed after its route was drawn)
    expect(checkRoute({ points: [points[0]!, { x: 700, y: 400 }], loop: true })).toEqual([warning("Guard's route point 2 lies beyond the scene's width (640)")]);
  });

  it('counts only the floor open as the screen starts, as the game does', () => {
    const d = draft();
    d.floor.push({ region: 'ledge', open: false, points: [{ x: 40, y: 200 }, { x: 600, y: 200 }, { x: 600, y: 280 }, { x: 40, y: 280 }] });
    expect(checkRoute({ points: [points[0]!, { x: 100, y: 240 }], loop: true }, card, d))
      .toEqual([warning("Guard's route point 2 is off the floor")]);
  });

  it('warns of a route with a single point', () => {
    expect(checkRoute({ points: [points[0]!], loop: true })).toEqual([warning("Guard's route has a single point: it stands there")]);
  });

  it('says only that the route is ignored on a click-only scene', () => {
    const click = draft({ kind: 'click', scale: null, floor: [], entries: {} });
    expect(checkRoute({ points: [points[0]!], loop: true }, {}, click))
      .toEqual([warning('Guard has a route on a click-only scene: the game ignores it')]);
  });

  it('warns of a walker with no card', () => {
    expect(checkRoute({ points, loop: true }, {})).toEqual([warning('Guard walks a route but has no card: the game draws it as a capsule')]);
  });

  it("warns of a point's animation or facing that never shows, as it has no wait", () => {
    expect(checkRoute({ points: [{ ...points[0]!, anim: 'scan' }, { ...points[1]!, face: 3 }], loop: true })).toEqual([
      warning("Guard's route point 1 has an animation but no wait: the game never shows it, as Guard walks straight on"),
      warning("Guard's route point 2 has a facing but no wait: the game never shows it, as Guard walks straight on"),
    ]);
    expect(checkRoute({ points: [{ ...points[0]!, anim: 'scan', face: 3, wait: 0.001 }, points[1]!], loop: true })).toEqual([
      warning("Guard's route point 1 has an animation and a facing but no wait: the game never shows them, as Guard walks straight on"),
    ]);
  });

  it('has nothing to say of an animation at a point that waits, or at the end of a route that stops there', () => {
    expect(checkRoute({ points: [{ ...points[0]!, anim: 'scan', face: 3, wait: 2 }, { ...points[1]!, anim: 'kneeling', face: 6 }], loop: false })).toEqual([]);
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

describe('cutscene checks', () => {
  const floorScreen = (id: string, closeup = false): ScreenDef => ({
    ...screen(id),
    regions: { ground: true, pit: false },
    pixelMetric: {
      ...buildScene(draft()).screen.pixelMetric!,
      floor: [
        { region: 'ground', points: [{ x: 40, y: 300, scale: 256 }, { x: 600, y: 300, scale: 256 }, { x: 600, y: 470, scale: 256 }, { x: 40, y: 470, scale: 256 }] },
        { region: 'pit', points: [{ x: 610, y: 300, scale: 256 }, { x: 639, y: 300, scale: 256 }, { x: 639, y: 470, scale: 256 }] },
      ],
    },
    ...(closeup ? { startup: { closeup: true } } : {}),
  });
  const plays = object('away.a.panel', 'away.a', [{ do: [{ cutscene: 'intro' }] }]);
  const borg = object('borg', 'away.b');
  const run = (cues: Cue[], { screens = [floorScreen('away.a'), screen('away.b')], objects = [plays, borg, object('data', 'away.a'), object('picard', null)], length = 10 } = {}) => {
    const c = game({ screens, objects });
    c.start.awayTeam = ['picard'];
    c.cutscenes = { intro: { id: 'intro', screen: 'away.a', length, cues } };
    return cutsceneChecks(c);
  };
  const warning = (message: string) => ({ severity: 'warning', screen: 'away.a', cutscene: 'intro', message });

  it('has nothing to say about a cutscene a hotspot plays whose actors are on its screen or the team', () => {
    expect(run([
      { t: 0, do: { walk: { who: 'data', to: { x: 320, y: 400 } } } },
      { t: 1, do: { say: { who: 'picard', text: 'Engage.' } } },
      { t: 2, do: { walk: { who: 'data', to: 'arrival' } } },
      { t: 3, do: { alter: { object: 'borg', active: false } } },
    ])).toEqual([]);
  });

  it('warns about a cutscene no rule plays, wherever the rules are', () => {
    expect(run([], { objects: [] })).toEqual([warning('cutscene intro is never played')]);
    const choose = object('away.a.panel', 'away.a', [{ do: [{ choose: { question: 'Q', options: [
      { text: 'A', do: [{ do: [{ cutscene: 'intro' }] }] }, { text: 'B', do: [] }] } }] }]);
    expect(run([], { objects: [choose] })).toEqual([]);
  });

  it('warns about a cue for someone who is elsewhere, until a beam brings them', () => {
    const elsewhere = warning("cutscene intro: borg isn't in away.a and isn't on the away team");
    expect(run([{ t: 1, do: { anim: { who: 'borg', play: 1 } } }])).toEqual([elsewhere]);
    // (by time, not file order)
    expect(run([{ t: 2, do: { anim: { who: 'borg', play: 1 } } }, { t: 1, do: { beam: { who: 'borg', in: true } } }])).toEqual([]);
    expect(run([{ t: 0, do: { say: { who: 'borg', text: 'Resist.' } } }, { t: 1, do: { beam: { who: 'borg', in: true } } }])).toEqual([elsewhere]);
  });

  it('warns about a walk on a click-only scene', () => {
    expect(run([{ t: 1.5, do: { walk: { who: 'data', to: { x: 1, y: 1 } } } }], { screens: [floorScreen('away.a', true)] }))
      .toEqual([warning('cutscene intro: the walk at 1.5 s is on a click-only scene: there is no floor to walk on')]);
  });

  it('warns about a walk that ends off every open floor polygon', () => {
    const off = warning('cutscene intro: the walk at 2 s ends off the floor');
    expect(run([{ t: 2, do: { walk: { who: 'data', to: { x: 320, y: 100 } } } }])).toEqual([off]);
    // (a closed region is no floor)
    expect(run([{ t: 2, do: { walk: { who: 'data', to: { x: 635, y: 320 } } } }])).toEqual([off]);
  });

  const may = (what: string, t: number) => warning(`cutscene intro: the ${what} at ${t} s may outlast the length: input stays locked until it ends`);

  it('warns about a react less than 3 s before the end', () => {
    const react = (t: number) => run([{ t, do: { react: { who: 'team', do: 'beamUp' } } }]);
    expect(react(7.5)).toEqual([may('react', 7.5)]);
    expect(react(7)).toEqual([]);
  });

  /** An act looking at a panel with these rules, `t` seconds into ten. */
  const act = (t: number, look: RuleGroup[]) => run(
    [{ t, do: { act: { verb: 'look', object: 'panel' } } }], { objects: [plays, object('panel', 'away.a', [], { on: { look } })] });
  const say = (text: string) => ({ say: { who: 'data', text } });

  it('warns about an act whose longest rule group, with 2 s to spare, does not fit before the end', () => {
    // (40 letters read for 2.8 s, and the wait is 2: 4.8 s; the other group is shorter)
    const look = [{ do: [say('x'.repeat(40)), { wait: { seconds: 2 } }] }, { do: [say('Hm.')] }];
    expect(act(3.5, look)).toEqual([may('act', 3.5)]);
    expect(act(3, look)).toEqual([]);
    // (nothing to say: only the 2 s)
    expect(act(8.5, [])).toEqual([may('act', 8.5)]);
    expect(act(8, [])).toEqual([]);
  });

  it('warns about an act whose rules wait on something open-ended', () => {
    const choose = { choose: { question: 'Q', options: [{ text: 'A', do: [] }, { text: 'B', do: [] }] as [ChoiceOption, ChoiceOption] } };
    const open: Effect[] = [choose, { converse: { conversation: 'c', situation: 0, key: 0, to: 'enabled' } }, { call: { hook: 'puzzle' } }];
    for (const fx of open) expect(act(0, [{ do: [fx] }])).toContainEqual(may('act', 0));
    expect(act(0, [{ do: [{ flag: { set: 'met' } }] }])).toEqual([]);
  });

  it('always warns about an act that talks, and takes a walk as its 2 s alone', () => {
    const of = (verb: 'talk' | 'walk') => run([{ t: 0, do: { act: { verb, object: 'data' } } }]);
    expect(of('talk')).toEqual([may('act', 0)]);
    expect(of('walk')).toEqual([]);
  });

  it('always warns about a talkTo, as a conversation waits for the player', () => {
    expect(run([{ t: 0, do: { alter: { object: 'data', talkTo: true } } }])).toEqual([may('talkTo', 0)]);
    expect(run([{ t: 0, do: { alter: { object: 'data', active: false } } }])).toEqual([]);
  });

  it('warns about a talkTo cue in a cutscene played on arrival, which has no one to talk to', () => {
    const door = object('away.b.door', 'away.b', [{ do: [{ screen: { to: 'away.a', entrance: 'arrival' } }, { cutscene: 'intro' }] }]);
    const found = run([{ t: 3, do: { alter: { object: 'data', talkTo: true } } }], { objects: [door, object('data', 'away.a')] });
    expect(found).toContainEqual(warning('cutscene intro: the talkTo at 3 s has no one to talk to when it plays on arrival: it would be silent'));
  });

  it('is part of checkGame, and names what a cue says or calls by the cutscene', () => {
    const c = game({ screens: [screen('away.a')] });
    c.cutscenes = { intro: { id: 'intro', screen: 'away.a', length: 2, cues: [
      { t: 0, do: { say: { who: 'x', text: 'Hi.', voice: 'v1' } } }, { t: 1, do: { call: { hook: 'station.helm' } } }] } };
    const found = checkGame(c, []);
    expect(found).toContainEqual(warning('cutscene intro is never played'));
    expect(found).toContainEqual(warning('voice "v1" has no file under audio/voice/: the game shows the text alone'));
    expect(found).toContainEqual(warning('station placeholder "station.helm"'));
  });

  it('lists a cutscene with its effect cues as a rule source, so flags and items see them', () => {
    const c = game({ screens: [screen('away.a')], flags: { met: { id: 'met', kind: 'bool' } } });
    c.cutscenes = { intro: { id: 'intro', screen: 'away.a', length: 2, cues: [
      { t: 0, do: { caption: { text: 'Later' } } }, { t: 1, do: { flag: { set: 'met' } } },
      { t: 1, do: { beam: { who: 'x', out: true } } }, { t: 2, do: { alter: { object: 'rod', get: true, active: true } } }] } };
    expect(ruleSources(c)).toEqual([{ kind: 'cutscene', id: 'intro', label: 'cutscene intro', groups: [{ do: [
      { flag: { set: 'met' } }, { alter: { object: 'rod', get: true, active: true } }] }] }]);
    expect(flagsIndex(c).met.setBy).toEqual([{ kind: 'cutscene', id: 'intro', label: 'cutscene intro' }]);
    expect(itemRefs(c, 'rod')).toEqual([{ kind: 'give', source: 'cutscene', id: 'intro', label: 'cutscene intro' }]);
  });
});

describe('look checks', () => {
  const doors = (to: string): RuleGroup => ({ do: [{ screen: { to, entrance: 'arrival', transition: 'doors' } }] });
  const panel = (scene: string) => ({ [scene]: { doorPanel: `art/rooms/${scene.replace('.', '/')}/doors.png` } });
  const media = ['art/rooms/away/a/doors.png', 'art/rooms/away/b/doors.png'];
  const hatch = object('away.a.hatch', 'away.a', [doors('away.b')], { name: 'Hatch' });

  it('warns of an exit closing doors whose scene has no door panel: plain panels are drawn', () => {
    const c = game({ screens: [start(), screen('away.b')], objects: [hatch, object('away.b.back', 'away.b', [exit('away.a')])] });
    const warning = { severity: 'warning', screen: 'away.a', object: 'away.a.hatch', message: 'Hatch closes doors, but away.a has no door panel: plain panels are drawn' };
    expect(lookChecks(c, {})).toEqual([warning]);
    expect(checkGame(c, media, {}, {})).toContainEqual(warning);
    // (the doors close over the scene left, so only its panel is drawn)
    expect(lookChecks(c, { art: { rooms: panel('away.b') } })).toEqual([warning]);
    expect(lookChecks(c, { art: { rooms: panel('away.a') } })).toEqual([]);
    expect(checkGame(c, media, {}, { art: { rooms: panel('away.a') } }).filter(p => p.message.includes('doors'))).toEqual([]);
  });

  it('has nothing to say of other transitions, nor of a game with none', () => {
    const fade: RuleGroup = { do: [{ screen: { to: 'away.b', entrance: 'arrival', transition: 'fade' } }] };
    const c = game({ screens: [start(), screen('away.b')], objects: [object('away.a.door', 'away.a', [fade]), object('away.a.way', 'away.a', [exit('away.b')])] });
    expect(lookChecks(c, {})).toEqual([]);
  });

  it("warns of a cutscene's screen change closing doors on its screen", () => {
    const c = game({ screens: [start(), screen('away.b')], objects: [object('away.a.panel', 'away.a', [{ do: [{ cutscene: 'intro' }] }])] });
    c.cutscenes = { intro: { id: 'intro', screen: 'away.a', length: 2, cues: [{ t: 1, do: { screen: { to: 'away.b', entrance: 'arrival', transition: 'doors' } } }] } };
    expect(lookChecks(c, {})).toEqual([
      { severity: 'warning', screen: 'away.a', cutscene: 'intro', message: 'cutscene intro closes doors, but away.a has no door panel: plain panels are drawn' },
    ]);
    expect(lookChecks(c, { art: { rooms: panel('away.a') } })).toEqual([]);
  });
});
