// SPDX-License-Identifier: GPL-3.0-or-later
import { CAPTION_SECONDS, cueWho, isCueFx, PAN_SECONDS } from '../content/cutscenes';
import type { BeamCue, Cue, CueFx, CuePoint, CutsceneDef, Effect, Vec2 } from '../content/types';
import { TICKS_PER_SECOND } from './clock';
import { runEffect } from './effects';
import type { SimEvent } from './events';
import { screenPixels } from './pixels';
import { InstantPresenter } from './presenter';
import { joinScreen } from './react';
import { stopRoute } from './routes';
import { StopSignal } from './stop';
import type { ActionContext, World } from './world';

/** A cue kind still under way: its end state, run at the end or a skip, and (a pan, a fade) the tick it is over by itself. */
interface Playing {
  kind: 'walk' | 'beam' | 'pan' | 'fade';
  end: () => void;
  until?: number;
}

/** A cutscene playing: its schedule, and what its cues have started. Not saved: nothing saves while one plays. */
export interface CutsceneRun {
  id: string;
  def: CutsceneDef;
  /** The action that started it: its cues' effects run as part of it. */
  ctx: ActionContext;
  startTick: number;
  /** The cues' indexes by time (cueOrder). */
  order: number[];
  /** How far through `order` the cues have started. */
  next: number;
  /** The cues whose effects haven't finished yet. */
  running: Set<number>;
  /** The cues among them that perform an action (act, react, an alter's talkTo): the end waits for these. */
  acting: Set<number>;
  /** Resolves at the end. */
  finished: Promise<void>;
  /**
   * What a caption or card shown takes off the screen, and the tick it does: done before that tick's cues start. `what`: the
   * caption or the card, whose clear the next one shown replaces.
   */
  clears: { tick: number; clear: () => void; what?: 'caption' | 'card' }[];
  /** The cue kinds still under way, by cue. */
  playing: Map<number, Playing>;
  /** The objects its cues name (cueWho): a routed one stands still while it plays (routeHeld). */
  named: Set<string>;
  /** A skip has begun: nothing more starts, and the skip ends the run. */
  skipping: boolean;
  /** Called once no act or react cue is running (a skip waits for that). */
  acted: (() => void) | null;
  /** Resolves `finished`. */
  end: () => void;
  /** The clock waiter at the next tick due, which steps the run when the clock jumps (settle, a recording). */
  waiter: { due: number; stop: StopSignal } | null;
}

/** The cues' indexes by time, in file order among equal times. */
export function cueOrder(cues: Cue[]): number[] {
  // (Array.prototype.sort is stable)
  return cues.map((_, i) => i).sort((a, b) => cues[a].t - cues[b].t);
}

/** Where `next` goes once every cue in `order` from it whose time is at most `elapsed` seconds has started. */
export function cuesDue(cues: Cue[], order: number[], next: number, elapsed: number): number {
  while (next < order.length && cues[order[next]].t <= elapsed) next++;
  return next;
}

/** The first tick, counted from the start, at or after `seconds`: as cuesDue compares, so ticks and clock jumps agree. */
function ticksTo(seconds: number): number {
  let k = Math.ceil(seconds * TICKS_PER_SECOND);
  // (0.7 * 60 is a hair over 42, and 42 / 60 is 0.7)
  while (k > 0 && (k - 1) / TICKS_PER_SECOND >= seconds) k--;
  while (k / TICKS_PER_SECOND < seconds) k++;
  return k;
}

/**
 * The tick the next cue, clear or the end is due; undefined with no cutscene playing, or with nothing left to be due (past
 * its length, waiting for an act or react cue).
 */
export function cutsceneNextTick(world: World): number | undefined {
  const run = world.cutscene;
  if (!run) return undefined;
  const ticks = run.clears.map(c => c.tick);
  const end = run.startTick + ticksTo(run.def.length);
  if (end > world.clock.now) ticks.push(end);
  if (run.next < run.order.length) ticks.push(run.startTick + ticksTo(run.def.cues[run.order[run.next]].t));
  return ticks.length > 0 ? Math.min(...ticks) : undefined;
}

function warn(world: World, message: string): void {
  world.bus.emit({ type: 'warning', message });
}

/** Logs a cue's failure as a failed action's is. */
function fail(world: World, err: unknown): void {
  world.errors.push(err);
  world.bus.emit({ type: 'actionFailed', error: err instanceof Error ? err.message : String(err) });
}

/** A presenter call nothing waits for: only its failure is logged. */
function background(world: World, shown: Promise<unknown>): void {
  void shown.catch((err: unknown) => fail(world, err));
}

/**
 * Starts one cue, without waiting for it. A cue kind runs as playCue says. A rule effect's failure is logged as a failed
 * action's is; World.cueEffects counts it until it settles, past the end too, so nothing saves half way through a line. A cue
 * that performs an action (act, react, an alter's talkTo) holds the end; a `call` hook that calls perform is not tracked.
 */
function startCue(world: World, run: CutsceneRun, i: number): void {
  const fx = run.def.cues[i].do;
  if (isCueFx(fx)) {
    try {
      playCue(world, run, i, fx);
    } catch (err) {
      fail(world, err);
    }
    return;
  }
  // (an action started inside the cutscene's own must end inside it, or its screen change would land outside the queue. A `call`
  // hook that calls perform itself isn't tracked: it finishes on its own, as any other effect does)
  const acts = 'act' in fx || 'react' in fx || ('alter' in fx && fx.alter.talkTo === true);
  run.running.add(i);
  if (acts) run.acting.add(i);
  world.cueEffects++;
  void runEffect(world, fx, run.ctx, `cutscene:${run.id}/${i}`)
    .catch((err: unknown) => fail(world, err))
    .finally(() => {
      world.cueEffects--;
      run.running.delete(i);
      if (!acts) return;
      run.acting.delete(i);
      if (run.acting.size === 0 && run.acted) {
        const acted = run.acted;
        run.acted = null;
        acted();
      }
      // (the end it held, if it's due)
      if (world.cutscene === run) stepCutscene(world);
    });
}

/** A cue's point in the world: a marker on the cutscene's screen, or scene pixels through the screen's projection (null, warned, without one). */
function cuePoint(world: World, run: CutsceneRun, to: CuePoint): Vec2 | null {
  if (typeof to === 'string') return world.marker(run.def.screen, to);
  const p = screenPixels(world);
  if (!p) {
    warn(world, 'walk to a pixel needs a scene with a scale');
    return null;
  }
  return p.toWorld(to.x, to.y);
}

/** A walk's end state: stopped, and where it was planned to end. */
function place(world: World, who: string, at: Vec2): void {
  world.stopWalk(who, true);
  world.obj(who).pos = { ...at };
  world.bus.emit({ type: 'objectChanged', id: who });
}

/** A beam in's end state: placed (at its marker, if it has one) and on the cutscene's screen. */
function beamIn(world: World, run: CutsceneRun, b: BeamCue): void {
  if (b.at !== undefined) world.obj(b.who).pos = world.marker(run.def.screen, b.at);
  stopRoute(world, b.who);
  joinScreen(world, b.who, run.def.screen);
}

/** Whether a beam out is for show only: the away team's members stay (the team is the player's). */
function showOnly(world: World, who: string): boolean {
  if (!world.state.awayTeam.includes(who)) return false;
  warn(world, `${who} is on the away team: a cutscene beams them out for show only`);
  return true;
}

/** Puts a caption or card up, in place of the one up, and takes it down `seconds` later. */
function showUp(world: World, run: CutsceneRun, what: 'caption' | 'card', up: SimEvent, down: SimEvent, seconds: number): void {
  run.clears = run.clears.filter(c => c.what !== what);
  world.bus.emit(up);
  run.clears.push({ tick: world.clock.now + ticksTo(seconds), what, clear: () => world.bus.emit(down) });
}

/** Starts a pan or fade, in place of one still going: `landed` is its end state while it glides. */
function glide(world: World, run: CutsceneRun, i: number, kind: 'pan' | 'fade', start: SimEvent, landed: SimEvent, seconds: number): void {
  for (const [j, p] of run.playing) if (p.kind === kind) run.playing.delete(j);
  world.bus.emit(start);
  if (seconds > 0) run.playing.set(i, { kind, until: world.clock.now + ticksTo(seconds), end: () => world.bus.emit(landed) });
}

/** Starts a cue kind; one still under way at the end, or a skip, is put in its end state then (endRunning). */
function playCue(world: World, run: CutsceneRun, i: number, d: CueFx): void {
  if ('walk' in d) {
    const { who, to, speed } = d.walk;
    const point = cuePoint(world, run, to);
    if (point === null) return;
    const walk = world.cueWalk(who, point, speed);
    if (walk === null) return;
    stopRoute(world, who);
    const playing: Playing = { kind: 'walk', end: () => place(world, who, walk.goal) };
    run.playing.set(i, playing);
    void walk.done
      .catch((err: unknown) => fail(world, err))
      .finally(() => {
        if (run.playing.get(i) === playing) run.playing.delete(i);
      });
  } else if ('anim' in d) {
    const { who, play } = d.anim;
    if (typeof play === 'number') {
      world.obj(who).anim = play;
      world.bus.emit({ type: 'objectChanged', id: who });
    }
    background(world, world.presenter.anim(who, typeof play === 'number' ? { play } : { crew: play }));
  } else if ('fire' in d) {
    const { who, at, weapon } = d.fire;
    // (for show: no damage)
    background(world, world.presenter.show(weapon === 'grenade'
      ? { kind: 'grenade', from: who, to: at }
      : { kind: 'phaserShot', from: who, to: at, ...(weapon === 'rifle' ? { weapon: 'rifle' as const } : {}) }));
  } else if ('beam' in d) {
    const b = d.beam;
    const visual = { kind: 'beam' as const, objects: [b.who], out: b.in !== true, chodak: false };
    if (b.in) {
      beamIn(world, run, b);
      background(world, world.presenter.show(visual));
      return;
    }
    if (showOnly(world, b.who)) {
      background(world, world.presenter.show(visual));
      return;
    }
    stopRoute(world, b.who);
    const playing: Playing = { kind: 'beam', end: () => joinScreen(world, b.who, null) };
    run.playing.set(i, playing);
    void world.presenter.show(visual)
      .catch((err: unknown) => fail(world, err))
      .finally(() => {
        // (unless the end, or a skip, has put it off the screen already)
        if (run.playing.get(i) !== playing) return;
        run.playing.delete(i);
        playing.end();
      });
  } else if ('caption' in d) {
    const c = d.caption;
    showUp(world, run, 'caption', { type: 'cutsceneShow', caption: { text: c.text, style: c.style ?? 'plain' } }, { type: 'cutsceneShow', caption: null }, c.seconds ?? CAPTION_SECONDS);
  } else if ('card' in d) {
    const c = d.card;
    showUp(world, run, 'card', { type: 'cutsceneShow', card: { lines: c.lines, style: c.style ?? 'plain' } }, { type: 'cutsceneShow', card: null }, c.seconds ?? CAPTION_SECONDS);
  } else if ('pan' in d) {
    const { x } = d.pan;
    const seconds = d.pan.seconds ?? PAN_SECONDS;
    glide(world, run, i, 'pan', { type: 'cutscenePan', x, seconds }, { type: 'cutscenePan', x, seconds: 0 }, seconds);
  } else {
    const { to, seconds } = d.fade;
    glide(world, run, i, 'fade', { type: 'cutsceneFade', to, seconds }, { type: 'cutsceneFade', to, seconds: 0 }, seconds);
  }
}

/** A cue kind's end state, for a cue a skip finds not yet started: as playCue would leave it, at once and with nothing shown. */
function cueEnd(world: World, run: CutsceneRun, d: CueFx): void {
  if ('walk' in d) {
    const point = cuePoint(world, run, d.walk.to);
    if (point === null) return;
    const goal = world.cueWalkGoal(d.walk.who, point);
    if (goal === null) return;
    stopRoute(world, d.walk.who);
    place(world, d.walk.who, goal);
  } else if ('anim' in d) {
    // (a crew action is the card's to play: nothing stays of it)
    if (typeof d.anim.play !== 'number') return;
    world.obj(d.anim.who).anim = d.anim.play;
    world.bus.emit({ type: 'objectChanged', id: d.anim.who });
  } else if ('beam' in d) {
    const b = d.beam;
    if (b.in) beamIn(world, run, b);
    else if (!showOnly(world, b.who)) {
      stopRoute(world, b.who);
      joinScreen(world, b.who, null);
    }
  } else if ('caption' in d) {
    world.bus.emit({ type: 'cutsceneShow', caption: null });
  } else if ('card' in d) {
    world.bus.emit({ type: 'cutsceneShow', card: null });
  } else if ('pan' in d) {
    world.bus.emit({ type: 'cutscenePan', x: d.pan.x, seconds: 0 });
  } else if ('fade' in d) {
    world.bus.emit({ type: 'cutsceneFade', to: d.fade.to, seconds: 0 });
  }
  // (a fire leaves nothing)
}

/** A rule effect a skip finds not yet started: run to its end, as a cue would run it, counted in World.cueEffects meanwhile. */
async function effectEnd(world: World, run: CutsceneRun, i: number, fx: Effect): Promise<void> {
  world.cueEffects++;
  try {
    await runEffect(world, fx, run.ctx, `cutscene:${run.id}/${i}`);
  } catch (err) {
    fail(world, err);
  } finally {
    world.cueEffects--;
  }
}

/** The end states of the cue kinds still under way, in time order, and what is still shown comes down. */
function endRunning(world: World, run: CutsceneRun): void {
  for (const i of run.order) {
    const playing = run.playing.get(i);
    if (!playing) continue;
    run.playing.delete(i);
    try {
      playing.end();
    } catch (err) {
      fail(world, err);
    }
  }
  const clears = run.clears.sort((a, b) => a.tick - b.tick);
  run.clears = [];
  for (const c of clears) c.clear();
}

/** Keeps one clock waiter at the next tick due, so a clock that jumps past ticks still steps the run. */
function arm(world: World, run: CutsceneRun): void {
  const due = cutsceneNextTick(world);
  if (run.waiter?.due === due) return;
  // (a stopped wait resolves, and its callback sees it is no longer the run's)
  run.waiter?.stop.stop();
  run.waiter = null;
  if (due === undefined) return;
  const waiter = { due, stop: new StopSignal() };
  run.waiter = waiter;
  void world.clock.wait(due - world.clock.now, waiter.stop).then(() => {
    if (run.waiter !== waiter) return;
    run.waiter = null;
    if (world.cutscene === run) stepCutscene(world);
  });
}

/**
 * The end: the cue kinds still under way are put in their end states, what is still shown goes, and input comes back. Effects
 * still running (no act or react: the end waits for those) finish on their own, and World.cueEffects keeps a save off until
 * they do. The rule goes on once `run.end` resolves `finished`.
 */
function closeCutscene(world: World, run: CutsceneRun, skipped: boolean): void {
  world.cutscene = null;
  run.waiter?.stop.stop();
  run.waiter = null;
  endRunning(world, run);
  world.bus.emit({ type: 'cutsceneEnded', id: run.id, skipped });
}

/**
 * Starts the cues now due, after taking off the screen what is due to go; at its length, ends the run, once no act or react
 * cue is still running. World.tick calls it every tick, and the run's clock waiter when the clock jumps: twice in a tick, the
 * second does nothing.
 *
 * Same-tick order differs between the two (Task 5's recorder should know): World.tick steps synchronously, before the
 * continuations of anything else whose clock wait came due that tick (a line that ends, a hook's wait); a clock jump steps from
 * the run's waiter, a continuation itself, in among the others by when each wait was made. Which tick each cue starts on is
 * the same either way.
 */
export function stepCutscene(world: World): void {
  const run = world.cutscene;
  // (a skip ends it)
  if (!run || run.skipping) return;
  const now = world.clock.now;
  const due = run.clears.filter(c => c.tick <= now).sort((a, b) => a.tick - b.tick);
  run.clears = run.clears.filter(c => c.tick > now);
  for (const c of due) c.clear();
  // (a pan or fade that has got there has no end state left)
  for (const [i, p] of run.playing) if (p.until !== undefined && p.until <= now) run.playing.delete(i);
  const elapsed = (now - run.startTick) / TICKS_PER_SECOND;
  const next = cuesDue(run.def.cues, run.order, run.next, elapsed);
  while (run.next < next) startCue(world, run, run.order[run.next++]);
  if (world.cutscene !== run) return;
  if (elapsed >= run.def.length && run.acting.size === 0) {
    closeCutscene(world, run, false);
    run.end();
  } else arm(world, run);
}

/**
 * Escape: every cue not yet done goes to its end state, and the run ends with `skipped`. First the cue kinds under way (a
 * walk stopped and placed where it was going), then each cue not yet started, in time order: a cue kind's end state, or a
 * rule effect run to its end on an InstantPresenter, so a later cue wins over an earlier one as it would have played. An
 * effect cue already running gets no end state: it finishes on its own, and the session cuts its line on `cutsceneEnded`.
 * The presenter is put back before the rule goes on (its later lines are said).
 *
 * Known limits: an effect not yet started that waits on the clock (a `call` hook's wait) holds the skip, with the presenter
 * swapped, until the clock gets there. An act, react or talkTo cue still running holds `finished` until it is done: the
 * run ends (cutsceneEnded, so the line being said is cut) at once, and the action's later lines are instant, so its depth
 * and its screen change stay inside the rule's action. Meanwhile World.skipHeld refuses a cutscene that cue starts, as one
 * started while it played is refused.
 */
export async function skipCutscene(world: World): Promise<void> {
  const run = world.cutscene;
  if (!run || run.skipping) return;
  run.skipping = true;
  run.waiter?.stop.stop();
  run.waiter = null;
  let closed = false;
  try {
    await world.withPresenter(new InstantPresenter(), async () => {
      endRunning(world, run);
      while (run.next < run.order.length) {
        const i = run.order[run.next++];
        const d = run.def.cues[i].do;
        if (!isCueFx(d)) {
          await effectEnd(world, run, i, d);
          continue;
        }
        try {
          cueEnd(world, run, d);
        } catch (err) {
          fail(world, err);
        }
      }
      if (run.acting.size === 0) return;
      world.skipHeld = run;
      closeCutscene(world, run, true);
      closed = true;
      try {
        await new Promise<void>(resolve => {
          run.acted = resolve;
        });
      } finally {
        if (world.skipHeld === run) world.skipHeld = null;
      }
    });
  } finally {
    try {
      if (!closed) closeCutscene(world, run, true);
    } finally {
      run.end();
    }
  }
}

/** Plays it on the team's screen: its t0 cues start now, and this resolves at its end. */
async function play(world: World, def: CutsceneDef, ctx: ActionContext): Promise<void> {
  let end!: () => void;
  const finished = new Promise<void>(resolve => {
    end = resolve;
  });
  const named = new Set(def.cues.map(c => cueWho(c.do)).filter(who => who !== null));
  world.cutscene = {
    id: def.id, def, ctx: { ...ctx }, startTick: world.clock.now, order: cueOrder(def.cues), next: 0,
    running: new Set(), acting: new Set(), finished, clears: [], end, waiter: null,
    playing: new Map(), named, skipping: false, acted: null,
  };
  world.bus.emit({ type: 'cutsceneStarted', id: def.id });
  stepCutscene(world);
  await finished;
}

/**
 * The `cutscene` effect. On the team's screen it plays, and the rule goes on at its end. With a screen change to its screen
 * pending, it plays once the team arrives (World.applyScreenChange), and the rule goes on now. Anywhere else, or while
 * another plays, it is skipped with a warning.
 */
export async function runCutscene(world: World, id: string, ctx: ActionContext): Promise<number> {
  // (a cue's act or react can run a rule that starts one: they don't nest)
  // (nor while a skipped one's act cue is still running)
  const playing = world.cutscene ?? world.skipHeld;
  if (playing) {
    warn(world, `cutscene ${id} while ${playing.id} plays: skipped`);
    return 0;
  }
  const cutscenes = world.content.cutscenes ?? {};
  if (!Object.hasOwn(cutscenes, id)) {
    warn(world, `unknown cutscene ${id}: skipped`);
    return 0;
  }
  const def = cutscenes[id];
  const s = world.state;
  if (s.pendingScreen?.to === def.screen) {
    world.arrivalCutscene = { id, ctx: { ...ctx } };
    return 0;
  }
  if (s.onShip === null && s.screen === def.screen) {
    await play(world, def, ctx);
    return 0;
  }
  warn(world, `cutscene ${id} plays in ${def.screen}, not ${s.onShip === null ? s.screen : 'the ship'}: skipped`);
  return 0;
}
