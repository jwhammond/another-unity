// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeAll, describe, expect, it } from 'vitest';
import { Projection } from '../content/projection';
import type { Cue, CutsceneDef, GameContent, ObjectDef, ScreenDef } from '../content/types';
import { DEEP_FLOOR, DEEP_SCREEN, makeGame } from '../testing/fixture';
import { skipCutscene } from './cutscene';
import { poseAt, recordCutscene, type CutsceneRecording } from './cutsceneRecord';
import { pixelAt } from './pixels';
import { HeadlessPresenter } from './presenter';
import { flush, settle } from './settle';
import { createInitialState } from './state';
import { readingTime } from './talkLog';
import { World } from './world';

const fit = new Projection(DEEP_FLOOR);

/** Off every screen until a cue beams it in. */
const borg: ObjectDef = { id: 'borg', name: 'Borg', screen: null };
const guard: ObjectDef = { id: 'guard', name: 'Guard', screen: 'room', at: 'center' };

/**
 * The test game with `cutscenes`, its `room` on DEEP_FLOOR: the door at pixel (75, 300), the panel 490 pixels right of it on that
 * row (a hair under 10 m: a 2 s walk at 5 m/s, to the tick), the center at (320, 350).
 */
function game(cutscenes: CutsceneDef[], objects: ObjectDef[] = [borg, guard]): GameContent {
  const screens = makeGame([]).screens;
  const markers = { door: fit.toWorld(75, 300), panel: fit.toWorld(565, 300), center: fit.toWorld(320, 350) };
  const room: ScreenDef = { ...screens.room, ...DEEP_SCREEN, regions: { bridge: false, deck: true }, markers };
  return makeGame(objects, { screens: { ...screens, room }, cutscenes: Object.fromEntries(cutscenes.map(d => [d.id, d])) });
}

/** The test game with its `room` `width` pixels wide (Plan 43), its door at pixel (`doorX`, 300). */
function wideGame(width: number, doorX: number, cutscenes: CutsceneDef[]): GameContent {
  const c = game(cutscenes);
  // (its floor as wide as it is)
  const floor = DEEP_FLOOR.floor.map(f => ({ ...f, points: f.points.map(p => (p.x > 0 ? { ...p, x: width - 1 } : p)) }));
  const room = { ...c.screens.room, width, pixelMetric: { ...DEEP_FLOOR, floor }, markers: { ...c.screens.room.markers, door: fit.toWorld(doorX, 300) } };
  return { ...c, screens: { ...c.screens, room } };
}

const intro: CutsceneDef = {
  id: 'intro', screen: 'room', length: 4, cues: [
    { t: 0, do: { walk: { who: 'picard', to: 'panel', speed: 5 } } },
    { t: 1, do: { caption: { text: 'Stardate', seconds: 1 } } },
    { t: 1.5, do: { say: { who: 'data', text: 'Aye.' } } },
  ],
};

/** The recording's walks. */
function walksOf(rec: CutsceneRecording) {
  return rec.events.flatMap(e => (e.kind === 'walk' ? [e] : []));
}

/** The walk event the recording starts with. */
function firstWalk(rec: CutsceneRecording) {
  const e = rec.events[0];
  if (e.kind !== 'walk') throw new Error(`the first event is a ${e.kind}`);
  return e;
}

describe('recording a cutscene', () => {
  let rec: CutsceneRecording;
  beforeAll(async () => {
    rec = await recordCutscene(game([intro]), 'intro', { flush });
  });

  it('records each cue\'s start and length, and the walks in pixels', () => {
    expect(rec.cues).toEqual([{ index: 0, t: 0, seconds: 2 }, { index: 1, t: 1, seconds: 1 }, { index: 2, t: 1.5, seconds: readingTime('Aye.') }]);
    expect(rec.events[0]).toMatchObject({ at: 0, kind: 'walk', who: 'picard', seconds: 2 });
    expect(firstWalk(rec)).toMatchObject({ from: { x: 75, y: 300 }, to: { x: 565, y: 300 } });
    expect({ id: rec.id, screen: rec.screen, length: rec.length, warnings: rec.warnings }).toEqual({ id: 'intro', screen: 'room', length: 4, warnings: [] });
    expect(rec.start.picard).toEqual({ x: 75, y: 300, visible: true, anim: null });
    // (nobody off the screen whom no cue names)
    expect(rec.start.borg).toBeUndefined();
  });

  it('poses everyone at a time between keys', () => {
    const half = poseAt(rec, 1);
    const walk = firstWalk(rec);
    expect(half.actors.picard.x).toBeCloseTo((walk.from.x + walk.to.x) / 2);
    expect(half.caption).toEqual({ text: 'Stardate', style: 'plain' });
    expect(poseAt(rec, 2.5).caption).toBeNull();
    expect(poseAt(rec, 1.6).line).toEqual({ who: 'data', text: 'Aye.' });
    expect(poseAt(rec, 1.4).line).toBeNull();
    expect(poseAt(rec, 3).line).toBeNull();
    expect(poseAt(rec, 3).actors.picard).toMatchObject({ x: 565, y: 300 });
    expect(poseAt(rec, 0.5).t).toBe(0.5);
  });

  it('poses the end as a skip leaves it', async () => {
    const busy: CutsceneDef = {
      id: 'busy', screen: 'room', length: 4, cues: [
        // (a walk the end cuts short, a beam in, a beam out, and a crew member's beam out, for show)
        { t: 0, do: { walk: { who: 'picard', to: 'panel', speed: 1 } } },
        { t: 1, do: { beam: { who: 'borg', in: true, at: 'center' } } },
        { t: 2, do: { beam: { who: 'guard', out: true } } },
        { t: 2.5, do: { beam: { who: 'data', out: true } } },
      ],
    };
    const c = game([busy]);
    const recorded = await recordCutscene(c, 'busy', { flush });
    const w = makeLive(c);
    void w.queueCutscene('busy', { verb: 'use', target: null, who: 'picard', other: null, walked: false });
    await flush();
    w.tick();
    await flush();
    await skipCutscene(w);
    await settle(w);
    const end = poseAt(recorded, 4).actors;
    const live = Object.fromEntries(Object.keys(end).map(id => {
      const o = w.obj(id);
      return [id, { ...pixelAt(fit, o.pos), visible: o.active && o.screen === 'room' }];
    }));
    expect(Object.keys(end).sort()).toEqual(['borg', 'data', 'guard', 'picard']);
    expect(Object.fromEntries(Object.entries(end).map(([id, p]) => [id, { x: p.x, y: p.y, visible: p.visible }]))).toEqual(live);
    // (and the cues did something: the borg beamed in, the guard out, Picard is at the panel)
    expect(live).toMatchObject({ borg: { visible: true, x: 320, y: 350 }, guard: { visible: false }, picard: { x: 565, y: 300 } });
    expect(poseAt(recorded, 0.5).actors.borg.visible).toBe(false);
    expect(recorded.warnings).toEqual(['data is on the away team: a cutscene beams them out for show only']);
  });

  it('needs an entrance off the start screen', async () => {
    const c = game([{ id: 'hallScene', screen: 'hall', length: 1, cues: [] }]);
    await expect(recordCutscene(c, 'hallScene', { flush })).rejects.toThrow('recordCutscene: hall needs an entrance');
    const rec = await recordCutscene(c, 'hallScene', { entrance: 'entry', flush });
    expect(rec.start.picard).toMatchObject({ visible: true });
  });

  it('refuses a cutscene the game lacks', async () => {
    await expect(recordCutscene(game([intro]), 'nope', { flush })).rejects.toThrow('recordCutscene: no cutscene nope');
  });

  it('starts with the team given, the first leading', async () => {
    const c = game([intro]);
    const rec = await recordCutscene(c, 'intro', { team: ['data'], flush });
    expect(rec.start.data).toMatchObject({ x: 75, y: 300, visible: true });
    // (Picard isn't with the team: his walk is for a figure nobody sees)
    expect(rec.start.picard.visible).toBe(false);
  });

  it('is the same every time, and leaves the content as it was', async () => {
    const c = game([intro]);
    const before = structuredClone(c);
    const again = await recordCutscene(c, 'intro', { flush });
    expect(again).toEqual(rec);
    expect(c).toEqual(before);
  });

  it('lets promises run with a MessageChannel by default', async () => {
    expect(await recordCutscene(game([intro]), 'intro', {})).toEqual(rec);
  });

  it('orders a tick\'s cues before what else comes due then, as a live run does', async () => {
    // (the lamp's look says a line, 90 ticks, then moves it to the center; the cue at 1.5 s, that same tick, moves it to the panel
    // first, as World.tick starts that tick's cues before the line's end goes on. The line's continuation is a few promise hops
    // deep, so the run's waiter would get there first too: this pins the order to a live run's, it doesn't tell the two apart)
    const lamp: ObjectDef = {
      id: 'lamp', name: 'Lamp', screen: 'room', at: 'door',
      on: { look: [{ do: [{ say: { who: 'picard', text: 'Hm.' } }, { alter: { object: 'lamp', at: 'center' } }] }] },
    };
    // (the cue at 0.5 s has the run wait for 1.5 s only after the line has begun waiting for its end)
    const cues: Cue[] = [
      { t: 0, do: { act: { verb: 'look', object: 'lamp' } } }, { t: 0.5, do: { anim: { who: 'lamp', play: 1 } } },
      { t: 1.5, do: { alter: { object: 'lamp', at: 'panel' } } },
    ];
    const c = game([{ id: 'order', screen: 'room', length: 2, cues }], [lamp]);
    const recorded = await recordCutscene(c, 'order', { flush });

    const w = makeLive(c, Math.round(readingTime('Hm.') * 60));
    void w.queueCutscene('order', { verb: 'use', target: null, who: 'picard', other: null, walked: false });
    await flush();
    for (let i = 0; i < 150 && w.cutscene; i++) {
      w.tick();
      await flush();
    }
    expect(w.cutscene).toBeNull();
    expect(pixelAt(fit, w.obj('lamp').pos)).toEqual({ x: 320, y: 350 });
    expect(poseAt(recorded, 2).actors.lamp).toMatchObject({ x: 320, y: 350 });
    expect(recorded.cues.map(q => q.seconds)).toEqual([1.5, 0, 0]);
  });

  it('walks on from where a walk cut short got to', async () => {
    const c = game([{
      id: 'turn', screen: 'room', length: 4, cues: [
        { t: 0, do: { walk: { who: 'picard', to: 'panel', speed: 1 } } },
        { t: 1, do: { walk: { who: 'picard', to: 'center', speed: 5 } } },
      ],
    }]);
    const rec = await recordCutscene(c, 'turn', { flush });
    const walks = walksOf(rec);
    expect(walks).toHaveLength(2);
    const [first, second] = walks;
    // (from 1 s along the first, of its 10)
    expect(second).toMatchObject({ at: 1, to: { x: 320, y: 350 } });
    expect(second.from.x).toBeCloseTo(75 + (first.to.x - 75) / first.seconds);
    // (half way along the second, not standing where the first was stopped)
    const mid = poseAt(rec, 1 + second.seconds / 2).actors.picard;
    expect(mid.x).toBeCloseTo((second.from.x + 320) / 2);
    expect(mid.y).toBeCloseTo((300 + 350) / 2);
    expect(poseAt(rec, 4).actors.picard).toMatchObject({ x: 320, y: 350 });
  });

  it('glides a pan in and out, and fades linearly', async () => {
    const c = wideGame(1280, 75, [{
      id: 'look', screen: 'room', length: 6, cues: [
        { t: 0, do: { pan: { x: 200, seconds: 2 } } },
        { t: 2, do: { fade: { to: 'black', seconds: 2 } } },
        { t: 4, do: { fade: { to: 'clear', seconds: 1 } } },
        { t: 5, do: { pan: { x: 100, seconds: 0 } } },
      ],
    }]);
    const rec = await recordCutscene(c, 'look', { flush });
    // (from the left edge, where the view starts with the leader at the door)
    expect(poseAt(rec, 0).pan).toBe(0);
    // (smoothstep: a quarter of the way in time is 0.15625 of the way)
    expect(poseAt(rec, 0.5).pan).toBeCloseTo(200 * 0.15625);
    expect(poseAt(rec, 1).pan).toBeCloseTo(100);
    expect(poseAt(rec, 3).pan).toBe(200);
    expect(poseAt(rec, 5).pan).toBe(100);
    expect(poseAt(rec, 1).fade).toBeNull();
    expect(poseAt(rec, 3).fade).toEqual({ colour: 'black', opacity: 0.5 });
    expect(poseAt(rec, 4).fade).toEqual({ colour: 'black', opacity: 1 });
    expect(poseAt(rec, 4.5).fade).toEqual({ colour: 'black', opacity: 0.5 });
    expect(poseAt(rec, 5.5).fade).toBeNull();
    expect(rec.cues.map(q => q.seconds)).toEqual([2, 2, 1, 0]);
  });

  it('clips a cue at the length, and gives an instant one none', async () => {
    const c = game([{
      id: 'long', screen: 'room', length: 1, cues: [
        { t: 0, do: { walk: { who: 'picard', to: 'panel', speed: 1 } } },
        { t: 0.5, do: { anim: { who: 'guard', play: 2 } } },
        { t: 0.5, do: { caption: { text: 'A' } } },
        { t: 0.5, do: { caption: { text: 'B' } } },
      ],
    }]);
    const rec = await recordCutscene(c, 'long', { flush });
    // (the first caption is replaced at once by the second, which the end takes down)
    expect(rec.cues.map(q => q.seconds)).toEqual([1, 0, 0, 0.5]);
    expect(poseAt(rec, 0.75).actors.guard.anim).toBe(2);
    expect(poseAt(rec, 0.75).caption).toEqual({ text: 'B', style: 'plain' });
    // (the end puts the walk where it was going)
    expect(poseAt(rec, 1).actors.picard).toMatchObject({ x: 565, y: 300 });
    expect(poseAt(rec, 0.5).actors.picard.x).toBeGreaterThan(75);
    expect(poseAt(rec, 0.5).actors.picard.x).toBeLessThan(565);
  });
});

describe('recording a cutscene: the view, and where it stops', () => {
  it('starts the view where the game does: the leader in view, as near the left edge as allows', async () => {
    const pan: CutsceneDef = { id: 'pan', screen: 'room', length: 4, cues: [{ t: 1, do: { pan: { x: 0, seconds: 2 } } }] };
    const rec = await recordCutscene(wideGame(1280, 1000, [pan]), 'pan', { flush });
    // (panTarget: the leader 160 pixels inside the view's right edge)
    expect({ width: rec.width, startPan: rec.startPan }).toEqual({ width: 1280, startPan: 520 });
    expect(poseAt(rec, 0).pan).toBe(520);
    // (the pan glides from there: half way in time is half way, smoothstep)
    expect(poseAt(rec, 2).pan).toBeCloseTo(260);
    expect(poseAt(rec, 3).pan).toBe(0);
    const narrow = await recordCutscene(wideGame(640, 1000 - 640, [{ ...pan, cues: [{ t: 0, do: { pan: { x: 200, seconds: 0 } } }] }]), 'pan', { flush });
    expect({ width: narrow.width, startPan: narrow.startPan }).toEqual({ width: 640, startPan: 0 });
    // (and a 640 scene never pans, as the stage clamps a hold to the scene)
    expect(poseAt(narrow, 1).pan).toBe(0);
    // (a pan past the scene's edge stops at it)
    const far = await recordCutscene(wideGame(1280, 75, [{ ...pan, cues: [{ t: 0, do: { pan: { x: 5000, seconds: 0 } } }] }]), 'pan', { flush });
    expect(poseAt(far, 1).pan).toBe(640);
  });

  it('follows the leader across a wide scene as the stage does, until a pan cue holds the view', async () => {
    // (Picard walks from the door at column 75 to column 1000, with no pan: the view eases after him)
    const c = wideGame(1280, 75, []);
    const room = { ...c.screens.room, markers: { ...c.screens.room.markers, far: fit.toWorld(1000, 300) } };
    const walk: Cue = { t: 0, do: { walk: { who: 'picard', to: 'far', speed: 5 } } };
    const follow: CutsceneDef = { id: 'follow', screen: 'room', length: 10, cues: [walk] };
    const game2 = (def: CutsceneDef) => ({ ...c, screens: { ...c.screens, room }, cutscenes: { [def.id]: def } });
    const rec = await recordCutscene(game2(follow), 'follow', { flush });
    expect({ leader: rec.leader, startPan: rec.startPan }).toEqual({ leader: 'picard', startPan: 0 });
    const pans = [0, 1, 2, 3, 4, 6, 10].map(t => poseAt(rec, t).pan);
    expect(pans[0]).toBe(0);
    // (rising while he walks, never past keeping him 160 pixels inside the view's right edge)
    for (let i = 1; i < pans.length; i++) expect(pans[i]).toBeGreaterThanOrEqual(pans[i - 1]);
    expect(pans[2]).toBeGreaterThan(0);
    expect(pans.at(-1)).toBe(520);
    // (a pan cue later glides from where the following had the view)
    const held = await recordCutscene(game2({ ...follow, id: 'held', cues: [walk, { t: 3, do: { pan: { x: 0, seconds: 2 } } }] }), 'held', { flush });
    const at3 = poseAt(rec, 3).pan;
    expect(poseAt(held, 3).pan).toBeCloseTo(at3);
    expect(poseAt(held, 4).pan).toBeCloseTo(at3 / 2);
    expect(poseAt(held, 10).pan).toBe(0);
  });

  it('draws a screen with no pixel metric 640 wide, and warns it can place no one', async () => {
    const c = game([{ id: 'hallScene', screen: 'hall', length: 1, cues: [] }]);
    const rec = await recordCutscene(c, 'hallScene', { entrance: 'entry', flush });
    expect(rec.warnings).toEqual(['hall has no pixel metric: the preview can\'t place anyone']);
    expect({ width: rec.width, startPan: rec.startPan }).toEqual({ width: 640, startPan: 0 });
  });

  /** A lamp whose use waits `seconds`. */
  const waiting = (seconds: number): ObjectDef => ({ id: 'lamp', name: 'Lamp', screen: 'room', on: { use: [{ do: [{ wait: { seconds } }] }] } });

  it('follows a cutscene an act holds past its length a minute further, then stops with a warning', async () => {
    const held: CutsceneDef = { id: 'held', screen: 'room', length: 1, cues: [{ t: 0, do: { act: { verb: 'use', object: 'lamp' } } }] };
    const rec = await recordCutscene(game([held], [waiting(100)]), 'held', { flush });
    expect(rec.warnings).toEqual(['cutscene held still plays 60 s past its length: the recording stops']);
    // (the act's length is clipped at the cutscene's)
    expect(rec.cues).toEqual([{ index: 0, t: 0, seconds: 1 }]);
  });

  it('stops with a warning when the run waits on something that isn\'t the clock', async () => {
    // (a flush that lets nothing run: the act's end never comes, and the clock has nothing due)
    const held: CutsceneDef = { id: 'held', screen: 'room', length: 1, cues: [{ t: 0, do: { act: { verb: 'use', object: 'lamp' } } }] };
    const rec = await recordCutscene(game([held], [waiting(0.5)]), 'held', { flush: async () => {} });
    expect(rec.warnings).toContain('cutscene held waits on something that isn\'t the clock: the recording stops');
  });

  it('gives up on a startup action that takes longer than an hour, or waits on something else', async () => {
    const intro2: CutsceneDef = { ...intro, id: 'intro2' };
    const slow = (seconds: number): GameContent => {
      const c = game([intro2], [waiting(seconds)]);
      return { ...c, screens: { ...c.screens, room: { ...c.screens.room, startup: { action: { verb: 'use', target: 'lamp' } } } } };
    };
    await expect(recordCutscene(slow(60 * 60 + 1), 'intro2', { flush })).rejects.toThrow('recordCutscene: room\'s startup action doesn\'t finish');
    expect((await recordCutscene(slow(60 * 60 - 1), 'intro2', { flush })).warnings).toEqual([]);
    await expect(recordCutscene(slow(1), 'intro2', { flush: async () => {} }))
      .rejects.toThrow('recordCutscene: room\'s startup action waits on something that isn\'t the clock');
  });

  it('warns that a call cue failed: the preview has no game hooks', async () => {
    const hook: CutsceneDef = { id: 'hook', screen: 'room', length: 1, cues: [{ t: 0.5, do: { call: { hook: 'boom' } } }] };
    const rec = await recordCutscene(game([hook]), 'hook', { flush });
    expect(rec.warnings).toHaveLength(1);
    expect(rec.warnings[0]).toMatch(/^failed: .*boom/);
  });

  it('records a cutscene its screen\'s startup action plays from there, and plays it once', async () => {
    const lamp: ObjectDef = { id: 'lamp', name: 'Lamp', screen: 'room', on: { use: [{ do: [{ cutscene: 'intro' }] }] } };
    const c = game([intro], [lamp]);
    const own = { ...c, screens: { ...c.screens, room: { ...c.screens.room, startup: { action: { verb: 'use' as const, target: 'lamp' } } } } };
    const rec = await recordCutscene(own, 'intro', { flush });
    const plain = await recordCutscene(game([intro]), 'intro', { flush });
    expect(rec.events).toEqual(plain.events);
    expect(rec.cues).toEqual(plain.cues);
    expect(rec.warnings).toEqual(['cutscene intro is played by room\'s startup action: recorded from there']);
    // (once: a second run would walk Picard again, from the panel)
    expect(walksOf(rec)).toHaveLength(1);
  });
});

/** A world playing `c` live, from the start, its lines `sayTicks` long. */
function makeLive(c: GameContent, sayTicks = 60): World {
  const w = new World(c, createInitialState(c), world => new HeadlessPresenter(world.clock, 2, sayTicks));
  w.start();
  return w;
}
