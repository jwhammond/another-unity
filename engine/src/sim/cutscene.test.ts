// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { Projection } from '../content/projection';
import type { Cue, CueDo, CutsceneDef, Effect, GameContent, ObjectDef } from '../content/types';
import { DEEP_FLOOR, DEEP_SCREEN, makeGame, makeWorld, routedExtra } from '../testing/fixture';
import { cueOrder, cuesDue, cutsceneNextTick, runCutscene, skipCutscene } from './cutscene';
import type { SimEvent } from './events';
import type { HeadlessPresenter } from './presenter';
import { advance, flush, settle } from './settle';
import { CUE_SAVE_REFUSED, type World } from './world';

const mark = (n: string): Effect => ({ call: { hook: 'mark', args: { n } } });
const cue = (t: number, d: CueDo = mark(`t${t}`)): Cue => ({ t, do: d });

/** The `starter` object: using it plays `intro`, then marks `after` (or runs `rule` instead). */
const starter = (rule: Effect[] = [{ cutscene: 'intro' }, mark('after')]): ObjectDef =>
  ({ id: 'starter', name: 'Starter', screen: 'room', on: { use: [{ do: rule }] } });

/** `order`: the marks, in the order they ran. */
interface Setup { w: World; ticks: Record<string, number>; order: string[]; events: SimEvent[]; warnings: string[] }

/** A world with `intro` (on `room` unless it says), the `starter`, and `mark`, `slow` and `boom` hooks. */
function setup(intro: Partial<CutsceneDef>, objects: ObjectDef[] = [starter()], extra: Partial<GameContent> = {}): Setup {
  const def: CutsceneDef = { id: 'intro', screen: 'room', length: 3, cues: [], ...intro };
  const w = makeWorld(objects, { ...extra, cutscenes: { ...extra.cutscenes, intro: def } });
  const ticks: Record<string, number> = {};
  const order: string[] = [];
  const events: SimEvent[] = [];
  const warnings: string[] = [];
  w.hooks.register('mark', (world, _ctx, args) => {
    ticks[String(args.n)] = world.clock.now;
    order.push(String(args.n));
    return 0;
  });
  w.hooks.register('slow', async world => {
    await world.clock.wait(600);
    ticks['slow done'] = world.clock.now;
    return 0;
  });
  w.hooks.register('boom', () => {
    throw new Error('bang');
  });
  w.bus.on(e => {
    events.push(e);
    if (e.type === 'warning') warnings.push(e.message);
    if (e.type === 'cutsceneStarted') ticks.started = w.clock.now;
  });
  return { w, ticks, order, events, warnings };
}

/** Ticks the world `ticks` times, as the game loop does, without settling. */
async function tickFor(w: World, ticks: number): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    w.tick();
    await flush();
  }
}

/** The ctx a cutscene started straight from runCutscene plays its cues in. */
const direct = { verb: 'use' as const, target: null, who: 'picard', other: null, walked: false };

/** Off every screen until a cue beams it in. */
const borg: ObjectDef = { id: 'borg', name: 'Borg', screen: null };

/** The ticks of the objectChanged events for `id`, from now on. */
function changes(w: World, id: string): number[] {
  const at: number[] = [];
  w.bus.on(e => {
    if (e.type === 'objectChanged' && e.id === id) at.push(w.clock.now);
  });
  return at;
}

/** Uses the starter at tick 0 and lets the rule start. */
async function start(w: World): Promise<void> {
  void w.act('use', { target: 'starter' });
  await flush();
}

describe('the cutscene runner', () => {
  it('orders cues by time, file order among equals, and says which are due', () => {
    const cues = [cue(2), cue(0.5), cue(0.5), cue(0)];
    expect(cueOrder(cues)).toEqual([3, 1, 2, 0]);
    expect(cuesDue(cues, [3, 1, 2, 0], 0, 0.5)).toBe(3);
    expect(cuesDue(cues, [3, 1, 2, 0], 3, 1.9)).toBe(3);
    expect(cuesDue(cues, [3, 1, 2, 0], 3, 2)).toBe(4);
  });

  it('starts each cue at its time without waiting for the one before, and the rule goes on at the end', async () => {
    const { w, ticks, events } = setup({ cues: [cue(0, { say: { who: 'picard', text: 'One' } }), cue(0.5, mark('a')), cue(2, mark('b'))] });
    await start(w);
    await advance(w, 4);
    expect({ a: ticks.a, b: ticks.b, after: ticks.after }).toEqual({ a: 30, b: 120, after: 180 });
    expect(events.filter(e => e.type === 'cutsceneStarted' || e.type === 'cutsceneEnded')).toEqual([
      { type: 'cutsceneStarted', id: 'intro' }, { type: 'cutsceneEnded', id: 'intro', skipped: false }]);
    expect(w.cutscene).toBeNull();
  });

  it('keeps time when the clock jumps, as settle jumps it', async () => {
    const { w, ticks } = setup({ cues: [cue(0.5, mark('a')), cue(2, mark('b'))] });
    await start(w);
    await settle(w);
    expect({ a: ticks.a, b: ticks.b, after: ticks.after }).toEqual({ a: 30, b: 120, after: 180 });
  });

  it('starts a cue on the first tick at or after its time', async () => {
    const { w, ticks } = setup({ length: 1, cues: [cue(0.7, mark('a')), cue(0.71, mark('b'))] });
    await start(w);
    await settle(w);
    expect({ a: ticks.a, b: ticks.b, after: ticks.after }).toEqual({ a: 42, b: 43, after: 60 });
  });

  it('holds triggers, timers and advice until it ends', async () => {
    const alarmTicks: number[] = [];
    const alarm: ObjectDef = { id: 'alarm', name: 'Alarm', screen: 'room', timer: 1, on: { timer: [{ do: [{ call: { hook: 'alarm' } }] }] } };
    const { w } = setup({}, [starter(), alarm]);
    w.hooks.register('alarm', world => {
      alarmTicks.push(world.clock.now);
      return 0;
    });
    await start(w);
    await advance(w, 4);
    expect(alarmTicks.length).toBeGreaterThan(0);
    expect(alarmTicks[0]).toBeGreaterThanOrEqual(180);
  });

  it('ends at its length with an effect still running', async () => {
    const { w, ticks } = setup({ length: 2, cues: [cue(0, { call: { hook: 'slow' } })] });
    await start(w);
    await advance(w, 3);
    expect(ticks.after).toBe(120);
    expect(w.cutscene).toBeNull();
    // (and the effect goes on)
    expect(ticks['slow done']).toBeUndefined();
    expect(w.cueEffects).toBe(1);
  });

  it('refuses a save while a cue outlasts it, and takes one once the cue is done', async () => {
    const { w, ticks } = setup({ length: 2, cues: [cue(0, { call: { hook: 'slow' } })] });
    await start(w);
    await advance(w, 3);
    expect(w.busy).toBe(false);
    expect(() => w.save()).toThrow(CUE_SAVE_REFUSED);
    await tickFor(w, 600 - w.clock.now);
    expect(ticks['slow done']).toBe(600);
    expect(w.cueEffects).toBe(0);
    expect(() => w.save()).not.toThrow();
  });

  it('waits at its length for an act cue still running', async () => {
    const slowpoke: ObjectDef = { id: 'slowpoke', name: 'Slowpoke', screen: 'room', on: { use: [{ do: [{ call: { hook: 'slow' } }] }] } };
    const { w, ticks, events } = setup({ length: 2, cues: [cue(0, { act: { verb: 'use', object: 'slowpoke' } })] }, [starter(), slowpoke]);
    const ended: number[] = [];
    w.bus.on(e => {
      if (e.type === 'cutsceneEnded') ended.push(w.clock.now);
    });
    await start(w);
    await tickFor(w, 300);
    expect(w.cutscene).not.toBeNull();
    await settle(w);
    expect(ticks['slow done']).toBe(600);
    expect(ended).toEqual([600]);
    expect(ticks.after).toBe(600);
    expect(events.filter(e => e.type === 'cutsceneEnded')).toEqual([{ type: 'cutsceneEnded', id: 'intro', skipped: false }]);
    expect(w.actionDepth).toBe(0);
  });

  it('logs a cue that throws and still ends at its length', async () => {
    const { w, ticks, events } = setup({ length: 2, cues: [cue(0, { call: { hook: 'boom' } }), cue(1, mark('a'))] });
    await start(w);
    await advance(w, 3);
    expect(w.errors.map(String)).toEqual([expect.stringContaining('hook boom failed')]);
    expect(events).toContainEqual({ type: 'actionFailed', error: 'hook boom failed: bang' });
    expect({ a: ticks.a, after: ticks.after }).toEqual({ a: 60, after: 120 });
  });

  it('starts on arrival when the rule changed to its screen first', async () => {
    const rule: Effect[] = [{ screen: { to: 'hall', entrance: 'entry' } }, { cutscene: 'intro' }, mark('after')];
    const { w, ticks, order, events } = setup({ screen: 'hall', length: 2, cues: [cue(1, mark('cue'))] }, [starter(rule)]);
    w.bus.on(e => {
      if (e.type === 'screenChanged' || e.type === 'cutsceneStarted') order.push(e.type);
    });
    await start(w);
    await advance(w, 3);
    expect(events.filter(e => e.type === 'screenChanged' || e.type === 'cutsceneStarted').map(e => e.type)).toEqual(['screenChanged', 'cutsceneStarted']);
    // (the rule doesn't wait for it: it goes on, the screen changes as it ends, then the cutscene plays there)
    expect(order).toEqual(['after', 'screenChanged', 'cutsceneStarted', 'cue']);
    expect(ticks.after).toBeLessThan(ticks.cue);
    expect(ticks.cue).toBe(ticks.started + 60);
    expect(w.arrivalCutscene).toBeNull();
  });

  it('waits at its length for a talkTo cue still talking', async () => {
    const { w, ticks } = setup({ length: 0.5, cues: [cue(0, { alter: { object: 'picard', talkTo: true } })] }, [{ ...starter(), talk: 'Hello.' }]);
    const ended: number[] = [];
    w.bus.on(e => {
      if (e.type === 'cutsceneEnded') ended.push(w.clock.now);
    });
    await start(w);
    await settle(w);
    // (the starter's line takes the headless presenter's 60 ticks, past the length's 30)
    expect((w.presenter as HeadlessPresenter).log).toContain('say starter: Hello.');
    expect(ended).toEqual([60]);
    expect(ticks.after).toBe(60);
    expect(w.actionDepth).toBe(0);
  });

  it('holds a cue\'s screen change to the end of an arrival cutscene, as a rule-started one does', async () => {
    const exit: ObjectDef = { id: 'exit', name: 'Exit', screen: 'hall', on: { use: [{ do: [{ screen: { to: 'room', entrance: 'door' } }] }] } };
    const rule: Effect[] = [{ screen: { to: 'hall', entrance: 'entry' } }, { cutscene: 'intro' }];
    const { w, ticks } = setup({ screen: 'hall', length: 2, cues: [cue(0.5, { act: { verb: 'use', object: 'exit' } }), cue(1, mark('cue'))] }, [starter(rule), exit]);
    const screens: { screen: string; tick: number }[] = [];
    w.bus.on(e => {
      if (e.type === 'screenChanged') screens.push({ screen: e.screen, tick: w.clock.now });
    });
    await start(w);
    await settle(w);
    expect(ticks.cue).toBe(60);
    expect(screens).toEqual([{ screen: 'hall', tick: 0 }, { screen: 'room', tick: 120 }]);
    expect(w.actionDepth).toBe(0);
  });

  it('drops an arrival cutscene when the team arrives somewhere else', async () => {
    const { w, events } = setup({ screen: 'hall' });
    w.arrivalCutscene = { id: 'intro', ctx: { verb: 'use', target: null, who: 'picard', other: null, walked: false } };
    w.jump('room', 'door');
    await settle(w);
    expect(events.some(e => e.type === 'cutsceneStarted')).toBe(false);
    expect(w.arrivalCutscene).toBeNull();
  });

  it('skips a cutscene for another screen, saying so', async () => {
    const { w, ticks, warnings, events } = setup({ screen: 'hall' });
    await start(w);
    await settle(w);
    expect(warnings).toContain('cutscene intro plays in hall, not room: skipped');
    expect(events.some(e => e.type === 'cutsceneStarted')).toBe(false);
    expect(ticks.after).toBe(0);
  });

  it('skips a cutscene started while one plays, saying so', async () => {
    const { w, warnings, events } = setup({ length: 2, cues: [cue(1, { act: { verb: 'use', object: 'starter' } })] });
    await start(w);
    await settle(w);
    expect(warnings).toContain('cutscene intro while intro plays: skipped');
    expect(events.filter(e => e.type === 'cutsceneStarted')).toHaveLength(1);
  });

  it('refuses a save while it plays, and takes one after', async () => {
    const { w } = setup({ length: 2 });
    await start(w);
    await tickFor(w, 60);
    expect(() => w.save()).toThrow('cannot save while an action is running');
    await advance(w, 2);
    expect(w.cutscene).toBeNull();
    expect(() => w.save()).not.toThrow();
  });

  it('says when the next cue or the end is due', async () => {
    const { w } = setup({ length: 3, cues: [cue(0, mark('a')), cue(0.5, mark('b'))] });
    expect(cutsceneNextTick(w)).toBeUndefined();
    await start(w);
    expect(cutsceneNextTick(w)).toBe(30);
    await tickFor(w, 30);
    expect(cutsceneNextTick(w)).toBe(180);
  });

  it('clears what it shows before it starts the same tick\'s cues, and anything left at the end', async () => {
    const { w, order } = setup({ length: 2, cues: [cue(0.5, mark('cue'))] });
    await start(w);
    w.cutscene!.clears.push({ tick: 500, clear: () => order.push('late clear') }, { tick: 30, clear: () => order.push('clear') });
    expect(cutsceneNextTick(w)).toBe(30);
    await settle(w);
    expect(order).toEqual(['clear', 'cue', 'late clear', 'after']);
  });
});

describe('the cue kinds', () => {
  it('walks someone at their own speed, alongside the other cues', async () => {
    const { w, ticks } = setup({ cues: [cue(0, { walk: { who: 'picard', to: 'panel', speed: 5 } }), cue(1, mark('a'))] });
    const walked = changes(w, 'picard');
    await start(w);
    await advance(w, 4);
    expect(ticks.a).toBe(60);
    expect(walked).toEqual([120]);
    expect((w.presenter as HeadlessPresenter).log).toContain('walk picard -> 10,0');
    expect(w.obj('picard').pos).toEqual(w.marker('room', 'panel'));
  });

  it('walks at the game\'s walking speed without a speed of its own', async () => {
    const { w } = setup({ cues: [cue(0, { walk: { who: 'picard', to: 'panel' } })] }, [starter()], { rules: { items: {}, lines: {}, walkSpeed: 4 } });
    const walked = changes(w, 'picard');
    await start(w);
    await advance(w, 4);
    expect(walked).toEqual([150]);
  });

  it('walks to a pixel through the screen\'s projection, and warns without one', async () => {
    const screens = makeGame([]).screens;
    const room = { ...screens.room, ...DEEP_SCREEN, markers: { ...screens.room.markers, door: new Projection(DEEP_FLOOR).toWorld(100, 380) } };
    const { w } = setup({ cues: [cue(0, { walk: { who: 'picard', to: { x: 300, y: 380 } } })] }, [starter()], { screens: { ...screens, room } });
    await start(w);
    await settle(w);
    const at = new Projection(DEEP_FLOOR).toPixel(w.obj('picard').pos);
    expect({ x: Math.round(at.x), y: Math.round(at.y) }).toEqual({ x: 300, y: 380 });

    const flat = setup({ cues: [cue(0, { walk: { who: 'picard', to: { x: 300, y: 380 } } })] });
    await start(flat.w);
    await settle(flat.w);
    expect(flat.warnings).toContain('walk to a pixel needs a scene with a scale');
    expect(flat.w.obj('picard').pos).toEqual({ x: 0, z: 0 });
  });

  it('stands a routed character still while a cue names it, the others walking on', async () => {
    const screens = makeGame([]).screens;
    const door = new Projection(DEEP_FLOOR).toWorld(100, 380);
    const room = { ...screens.room, ...DEEP_SCREEN, regions: { bridge: false, deck: true }, markers: { ...screens.room.markers, door } };
    const { w } = setup({ length: 1, cues: [cue(0, { anim: { who: 'extra', play: 1 } })] },
      [routedExtra(), routedExtra({ id: 'extra2', name: 'Extra 2' })], { screens: { ...screens, room } });
    await tickFor(w, 5);
    const [extra, extra2] = [{ ...w.obj('extra').pos }, { ...w.obj('extra2').pos }];
    void runCutscene(w, 'intro', direct);
    await tickFor(w, 50);
    expect(w.cutscene).not.toBeNull();
    expect(w.obj('extra').pos).toEqual(extra);
    expect(w.obj('extra2').pos).not.toEqual(extra2);
    await tickFor(w, 20);
    expect(w.cutscene).toBeNull();
    expect(w.obj('extra').pos).not.toEqual(extra);
    expect(w.state.routes!.extra.stopped).toBeUndefined();
  });

  it('stops the route of a routed character a cue walks or beams, leaving it where the cue put it', async () => {
    const screens = makeGame([]).screens;
    const door = new Projection(DEEP_FLOOR).toWorld(100, 380);
    const spot = new Projection(DEEP_FLOOR).toWorld(300, 350);
    const room = { ...screens.room, ...DEEP_SCREEN, regions: { bridge: false, deck: true }, markers: { ...screens.room.markers, door, spot } };
    const { w } = setup({ length: 1, cues: [cue(0, { walk: { who: 'extra', to: 'spot', speed: 50 } }), cue(0, { beam: { who: 'extra2', out: true } })] },
      [routedExtra(), routedExtra({ id: 'extra2', name: 'Extra 2' })], { screens: { ...screens, room } });
    void runCutscene(w, 'intro', direct);
    await tickFor(w, 120);
    expect(w.cutscene).toBeNull();
    expect(w.state.routes!.extra.stopped).toBe(true);
    expect(w.state.routes!.extra2.stopped).toBe(true);
    const at = new Projection(DEEP_FLOOR).toPixel(w.obj('extra').pos);
    expect({ x: Math.round(at.x), y: Math.round(at.y) }).toEqual({ x: 300, y: 350 });
    expect(w.obj('extra2').screen).toBeNull();
  });

  it('plays animations, fires and beams', async () => {
    const { w } = setup({ cues: [
      cue(0, { anim: { who: 'borg', play: 3 } }), cue(0, { fire: { who: 'picard', at: 'borg', weapon: 'rifle' } }),
      cue(0, { fire: { who: 'data', at: 'borg', weapon: 'grenade' } }), cue(0, { fire: { who: 'data', at: 'borg' } }),
      cue(0, { beam: { who: 'borg', in: true, at: 'center' } }), cue(1, { beam: { who: 'borg', out: true } }),
      cue(1, { anim: { who: 'data', play: 'stand' } }),
    ] }, [starter(), borg]);
    await start(w);
    await settle(w);
    const log = (w.presenter as HeadlessPresenter).log;
    expect(log).toEqual(expect.arrayContaining(['anim borg play 3', 'rifle picard -> borg', 'grenade data -> borg', 'phaser data -> borg', 'beam in borg', 'beam out borg', 'anim data crew stand']));
    expect(log.indexOf('beam in borg')).toBeLessThan(log.indexOf('beam out borg'));
    expect(w.obj('borg').anim).toBe(3);
    expect(w.obj('data').anim).toBeUndefined();
    expect(w.obj('borg').screen).toBeNull();
    expect(w.obj('borg').pos).toEqual(w.marker('room', 'center'));
    // (a fire does no damage)
    expect(w.state.phaser.borg).toBeUndefined();
  });

  it('beams a member of the away team out for show only, saying so', async () => {
    const { w, warnings } = setup({ length: 1, cues: [cue(0, { beam: { who: 'data', out: true } })] });
    await start(w);
    await settle(w);
    expect((w.presenter as HeadlessPresenter).log).toContain('beam out data');
    expect(warnings).toContain('data is on the away team: a cutscene beams them out for show only');
    expect(w.obj('data').screen).toBe('room');
    expect(w.state.awayTeam).toEqual(['picard', 'data']);
  });

  it('shows and clears captions and cards, and says where to pan and fade', async () => {
    const { w } = setup({ cues: [
      cue(0, { caption: { text: 'Stardate', seconds: 1 } }), cue(0.5, { pan: { x: 200 } }), cue(1, { fade: { to: 'black', seconds: 0.5 } }),
    ] });
    const shown: { tick: number; e: SimEvent }[] = [];
    w.bus.on(e => {
      if (e.type === 'cutsceneShow' || e.type === 'cutscenePan' || e.type === 'cutsceneFade') shown.push({ tick: w.clock.now, e });
    });
    await start(w);
    await advance(w, 4);
    expect(shown).toEqual([
      { tick: 0, e: { type: 'cutsceneShow', caption: { text: 'Stardate', style: 'plain' } } },
      { tick: 30, e: { type: 'cutscenePan', x: 200, seconds: 1 } },
      { tick: 60, e: { type: 'cutsceneShow', caption: null } },
      { tick: 60, e: { type: 'cutsceneFade', to: 'black', seconds: 0.5 } },
    ]);
  });

  it('keeps a later caption up past an earlier one\'s time, and takes a card down at the end', async () => {
    const { w } = setup({ length: 2, cues: [
      cue(0, { caption: { text: 'One' } }), cue(1, { caption: { text: 'Two', style: 'serial', seconds: 0.5 } }),
      cue(1, { card: { lines: ['A', 'B'], seconds: 5 } }),
    ] });
    const shown: { tick: number; e: SimEvent }[] = [];
    w.bus.on(e => {
      if (e.type === 'cutsceneShow') shown.push({ tick: w.clock.now, e });
    });
    await start(w);
    await advance(w, 3);
    expect(shown).toEqual([
      { tick: 0, e: { type: 'cutsceneShow', caption: { text: 'One', style: 'plain' } } },
      { tick: 60, e: { type: 'cutsceneShow', caption: { text: 'Two', style: 'serial' } } },
      { tick: 60, e: { type: 'cutsceneShow', card: { lines: ['A', 'B'], style: 'plain' } } },
      { tick: 90, e: { type: 'cutsceneShow', caption: null } },
      { tick: 120, e: { type: 'cutsceneShow', card: null } },
    ]);
  });

  it('lands a pan or fade still going at the end', async () => {
    const { w } = setup({ length: 1, cues: [cue(0.5, { pan: { x: 40, seconds: 2 } }), cue(0, { fade: { to: 'white', seconds: 5 } })] });
    const shown: { tick: number; e: SimEvent }[] = [];
    w.bus.on(e => {
      if (e.type === 'cutscenePan' || e.type === 'cutsceneFade') shown.push({ tick: w.clock.now, e });
    });
    await start(w);
    await advance(w, 2);
    expect(shown).toEqual([
      { tick: 0, e: { type: 'cutsceneFade', to: 'white', seconds: 5 } },
      { tick: 30, e: { type: 'cutscenePan', x: 40, seconds: 2 } },
      { tick: 60, e: { type: 'cutsceneFade', to: 'white', seconds: 0 } },
      { tick: 60, e: { type: 'cutscenePan', x: 40, seconds: 0 } },
    ]);
  });

  it('holds triggers, timers and advice while it plays with nothing else running', async () => {
    const fired: { what: string; tick: number }[] = [];
    const alarm: ObjectDef = { id: 'alarm', name: 'Alarm', screen: 'room', timer: 1, on: { timer: [{ do: [{ call: { hook: 'fired', args: { what: 'timer' } } }] }] } };
    const bell: ObjectDef = { id: 'bell', name: 'Bell', screen: 'room', on: { use: [{ do: [{ call: { hook: 'fired', args: { what: 'trigger' } } }] }] } };
    const { w } = setup({ length: 2, cues: [cue(0, { caption: { text: 'Hush' } }), cue(0.5, { walk: { who: 'data', to: 'panel' } })] }, [alarm, bell],
      { triggers: [{ id: 'ring', type: 'normal', context: 'away', target: 'bell', enabled: true }] });
    w.hooks.register('fired', (world, _ctx, args) => {
      fired.push({ what: String(args.what), tick: world.clock.now });
      return 0;
    });
    // (started straight from the runner, so no action holds the world: the cutscene alone does)
    void runCutscene(w, 'intro', direct);
    await tickFor(w, 60);
    expect(w.busy).toBe(false);
    expect(w.cutscene).not.toBeNull();
    expect(w.isWalking('data')).toBe(true);
    await tickFor(w, 120);
    expect(w.cutscene).toBeNull();
    const first = (what: string) => fired.find(f => f.what === what)?.tick;
    expect(first('trigger')).toBeGreaterThanOrEqual(120);
    expect(first('timer')).toBeGreaterThanOrEqual(120);
  });
});

/** The starter, whose rule says a line after the cutscene (and after marking `after`). */
const sayingAfter = (): ObjectDef => starter([{ cutscene: 'intro' }, mark('after'), { say: { who: 'picard', text: 'After.' } }]);

/** The cues the skip tests play: a long walk, a flag, a line and a beam. */
const skipCues = (): Cue[] => [
  cue(0, { walk: { who: 'picard', to: 'panel', speed: 1 } }), cue(1, { flag: { set: 'met' } }),
  cue(2, { say: { who: 'picard', text: 'Hm.' } }), cue(3, { beam: { who: 'borg', in: true, at: 'center' } }),
];
const metFlag: Partial<GameContent> = { flags: { met: { id: 'met', kind: 'bool' } } };

/** What a skip promises to leave as a played run would (ruling H): the objects the cues name, flags, regions, the team and the screen. */
function endState(w: World) {
  const s = w.state;
  return { picard: w.obj('picard'), borg: w.obj('borg'), flags: s.flags, regions: s.regions, team: s.awayTeam, screen: s.screen };
}

describe('skipping a cutscene', () => {
  it('does nothing without one', async () => {
    const { w, events } = setup({});
    await skipCutscene(w);
    expect(events).toEqual([]);
  });

  it('skips to the end state: every cue done, in time order, the rule going on at once', async () => {
    const { w, ticks, events } = setup({ length: 12, cues: skipCues() }, [sayingAfter(), borg], metFlag);
    await start(w);
    await tickFor(w, 30);
    await skipCutscene(w);
    await settle(w);
    expect(w.obj('picard').pos).toEqual(w.marker('room', 'panel'));
    expect(w.state.flags.met).toBe(1);
    expect(w.obj('borg').screen).toBe('room');
    expect(events.filter(e => e.type === 'cutsceneEnded')).toEqual([{ type: 'cutsceneEnded', id: 'intro', skipped: true }]);
    expect(ticks.after).toBe(30);
    expect(w.cutscene).toBeNull();
    // (the skipped line isn't said, nor the beam shown: the end states run on a presenter that does everything at once. The
    // rule's line after the cutscene is said for real)
    expect((w.presenter as HeadlessPresenter).log).toEqual(['walk picard -> 10,0', 'say picard: After.']);
    expect(w.actionDepth).toBe(0);
    expect(w.cueEffects).toBe(0);
  });

  it('lets a later cue win over a walk it cut short', async () => {
    const { w } = setup({ length: 12, cues: [cue(0, { walk: { who: 'picard', to: 'panel', speed: 1 } }), cue(5, { alter: { object: 'picard', at: 'center' } })] });
    await start(w);
    await tickFor(w, 30);
    await skipCutscene(w);
    await settle(w);
    expect(w.obj('picard').pos).toEqual(w.marker('room', 'center'));
    expect(w.isWalking('picard')).toBe(false);
  });

  it('runs the same end state skipped as played through', async () => {
    const screens = makeGame([]).screens;
    const fit = new Projection(DEEP_FLOOR);
    const room = { ...screens.room, ...DEEP_SCREEN, regions: { bridge: false, deck: true }, markers: { ...screens.room.markers, door: fit.toWorld(100, 380), spot: fit.toWorld(300, 350) } };
    const riker: ObjectDef = { id: 'riker', name: 'Riker', screen: null, crew: true };
    const guard: ObjectDef = { id: 'guard', name: 'Guard', screen: 'room' };
    const cues: Cue[] = [
      ...skipCues().map(c => 'walk' in c.do ? cue(0, { walk: { who: 'picard', to: 'spot', speed: 1 } }) : c),
      // (an alter that beats a walk it cuts short; a routed character's walk; an animation; a beam out; a new member; a region)
      cue(0, { walk: { who: 'data', to: 'spot', speed: 1 } }), cue(5, { alter: { object: 'data', at: 'door' } }),
      cue(0, { walk: { who: 'extra', to: 'spot', speed: 0.5 } }), cue(4, { anim: { who: 'borg', play: 3 } }),
      cue(5, { beam: { who: 'guard', out: true } }), cue(6, { beam: { who: 'riker', in: true, at: 'door' } }),
      cue(7, { path: { enable: ['bridge'] } }),
    ];
    const objects = [starter(), borg, riker, guard, routedExtra()];
    const extra = { ...metFlag, screens: { ...screens, room } };
    const state = (w: World) => ({
      ...endState(w), data: w.obj('data'), riker: w.obj('riker'), guard: w.obj('guard'), extra: w.obj('extra'), routes: w.state.routes,
    });

    const played = setup({ length: 12, cues }, objects, extra);
    await start(played.w);
    await settle(played.w);
    const skipped = setup({ length: 12, cues }, objects, extra);
    await start(skipped.w);
    await tickFor(skipped.w, 30);
    await skipCutscene(skipped.w);
    await settle(skipped.w);
    expect(state(skipped.w)).toEqual(state(played.w));
    // (and it is a state worth comparing: every cue did something)
    const s = state(played.w);
    expect(s.data.pos).toEqual(room.markers.door);
    expect(s.routes!.extra).toMatchObject({ stopped: true });
    expect(s.extra.pos).not.toEqual(fit.toWorld(200, 300));
    expect({ anim: s.borg.anim, guard: s.guard.screen, team: s.team, bridge: s.regions.room.bridge, met: s.flags.met })
      .toEqual({ anim: 3, guard: null, team: ['picard', 'data', 'riker'], bridge: true, met: 1 });
  });

  it('ends what is shown, and lands the pan and fade', async () => {
    const { w } = setup({ length: 5, cues: [
      cue(0, { caption: { text: 'Now' } }), cue(0, { pan: { x: 10, seconds: 4 } }), cue(2, { card: { lines: ['Later'] } }), cue(3, { fade: { to: 'black', seconds: 1 } }),
    ] });
    const shown: SimEvent[] = [];
    w.bus.on(e => {
      if (e.type === 'cutsceneShow' || e.type === 'cutscenePan' || e.type === 'cutsceneFade') shown.push(e);
    });
    await start(w);
    await tickFor(w, 30);
    shown.length = 0;
    await skipCutscene(w);
    expect(shown).toEqual([
      { type: 'cutscenePan', x: 10, seconds: 0 },
      { type: 'cutsceneShow', caption: null },
      { type: 'cutsceneShow', card: null },
      { type: 'cutsceneFade', to: 'black', seconds: 0 },
    ]);
  });

  it('lets a line still being said finish on its own, without a save until it has', async () => {
    const { w, ticks } = setup({ length: 3, cues: [cue(0, { say: { who: 'picard', text: 'A long line.' } })] });
    await start(w);
    await tickFor(w, 30);
    await skipCutscene(w);
    await settle(w);
    expect(ticks.after).toBe(30);
    expect(w.cueEffects).toBe(1);
    expect(() => w.save()).toThrow(CUE_SAVE_REFUSED);
    await tickFor(w, 30);
    expect(w.cueEffects).toBe(0);
    expect(() => w.save()).not.toThrow();
    expect((w.presenter as HeadlessPresenter).log).toEqual(['say picard: A long line.']);
  });

  it('ends at once during an act cue, and goes on once the act is done, its later lines skipped', async () => {
    const talker: ObjectDef = { id: 'talker', name: 'Talker', screen: 'room', on: { use: [{ do: [
      { say: { who: 'picard', text: 'One.' } }, { say: { who: 'picard', text: 'Two.' } }, mark('acted'),
    ] }] } };
    const { w, ticks } = setup({ length: 3, cues: [cue(0, { act: { verb: 'use', object: 'talker' } })] }, [sayingAfter(), talker]);
    const ended: number[] = [];
    w.bus.on(e => {
      if (e.type === 'cutsceneEnded') ended.push(w.clock.now);
    });
    await start(w);
    await tickFor(w, 30);
    await Promise.race([skipCutscene(w), flush()]);
    expect(ended).toEqual([30]);
    expect(w.cutscene).toBeNull();
    await settle(w);
    // ('One.' is the headless presenter's, which nobody cuts short here; the session cuts it on cutsceneEnded. 'Two.' is
    // skipped, and the rule's line after the cutscene is said for real)
    expect((w.presenter as HeadlessPresenter).log).toEqual(['say picard: One.', 'say picard: After.']);
    expect({ acted: ticks.acted, after: ticks.after }).toEqual({ acted: 60, after: 60 });
    expect(w.actionDepth).toBe(0);
    expect(w.cueEffects).toBe(0);
    expect(w.busy).toBe(false);
    expect(() => w.save()).not.toThrow();
  });

  it('refuses a cutscene that an act cue still running starts after the skip, as it would have played', async () => {
    const talker: ObjectDef = { id: 'talker', name: 'Talker', screen: 'room', on: { use: [{ do: [
      { say: { who: 'picard', text: 'One.' } }, { cutscene: 'other' }, mark('acted'),
    ] }] } };
    const other: CutsceneDef = { id: 'other', screen: 'room', length: 1, cues: [cue(0, mark('other cue'))] };
    const { w, ticks, order, events, warnings } = setup({ length: 3, cues: [cue(0, { act: { verb: 'use', object: 'talker' } })] },
      [starter(), talker], { cutscenes: { other } });
    await start(w);
    await tickFor(w, 30);
    void skipCutscene(w);
    await flush();
    expect(w.skipHeld?.id).toBe('intro');
    await settle(w);
    expect(warnings).toContain('cutscene other while intro plays: skipped');
    expect(events.filter(e => e.type === 'cutsceneStarted')).toEqual([{ type: 'cutsceneStarted', id: 'intro' }]);
    expect(order).not.toContain('other cue');
    expect({ acted: ticks.acted, after: ticks.after }).toEqual({ acted: 60, after: 60 });
    expect(w.skipHeld).toBeNull();
    expect(w.actionDepth).toBe(0);
  });

  it('skips once, however often it is asked', async () => {
    const { w, events } = setup({ length: 3, cues: [cue(2, { flag: { add: { flag: 'n', by: 1 } } })] }, [starter()], { flags: { n: { id: 'n', kind: 'counter' } } });
    await start(w);
    await tickFor(w, 10);
    await Promise.all([skipCutscene(w), skipCutscene(w)]);
    await skipCutscene(w);
    await settle(w);
    expect(w.state.flags.n).toBe(1);
    expect(events.filter(e => e.type === 'cutsceneEnded')).toHaveLength(1);
  });
});
