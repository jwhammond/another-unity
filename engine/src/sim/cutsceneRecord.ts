// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A cutscene played through once, off the screen, for the editor's preview: what each cue did and when, in scene pixels, and
 * the pose of everything at any time (poseAt). The run is the engine's own (runCutscene in a world of its own), timed by sim
 * ticks alone.
 */
import { cueWho, isCueFx } from '../content/cutscenes';
import type { Projection } from '../content/projection';
import type { AnimFx, CrewAction, CueStyle, CutsceneDef, FadeTo, GameContent, Vec2 } from '../content/types';
import { walkSpeedOf } from '../content/walking';
import { TICKS_PER_SECOND } from './clock';
import { stepCutscene, type CutsceneRun } from './cutscene';
import type { SimEvent } from './events';
import { distance } from './geometry';
import { pixelAt, projectionOf, type Pixel } from './pixels';
import type { Presenter, Visual } from './presenter';
import { createInitialState } from './state';
import type { StopSignal } from './stop';
import { readingTime } from './talkLog';
import { easePan, panTarget, VIEW_WIDTH } from './viewPan';
import { World } from './world';

/** Where an object stands (scene pixels: its feet), whether it is seen, and the animation it last played. */
export interface ActorPose {
  x: number;
  y: number;
  /** Active and on the cutscene's screen. */
  visible: boolean;
  anim: number | CrewAction | null;
}

/** Something the cutscene did, `at` seconds from its start. */
export type Recorded = { at: number } & (
  | { kind: 'walk'; who: string; from: Pixel; to: Pixel; seconds: number }
  | { kind: 'place'; who: string; to: Pixel; visible: boolean }
  | { kind: 'anim'; who: string; play: number | CrewAction }
  | { kind: 'say'; who: string; text: string; seconds: number }
  | { kind: 'show'; visual: Visual }
  | { kind: 'caption'; caption: { text: string; style: CueStyle } | null }
  | { kind: 'card'; card: { lines: string[]; style: CueStyle } | null }
  | { kind: 'pan'; x: number; seconds: number }
  | { kind: 'fade'; to: FadeTo; seconds: number }
);

export interface CutsceneRecording {
  id: string;
  screen: string;
  length: number;
  /** The scene's width in pixels as the game draws it: its screen's `width` where its floor is in perspective (Plan 43), else 640. */
  width: number;
  /**
   * The view's left edge as the cutscene starts, where the game's entry puts it: the leader in view, as near the left edge as that
   * allows (the stage's entry pan); 0 on a 640 scene, or with the leader elsewhere.
   */
  startPan: number;
  /** Who leads as it starts: the view follows them until a pan cue holds it. */
  leader: string;
  /** Everything on the screen as it starts, and whatever a cue names or moves (unseen while it is elsewhere). */
  start: Record<string, ActorPose>;
  /** In the order they happened. */
  events: Recorded[];
  /** Each cue, in file order: its time, and how long it ran (0 for an instant one), clipped at the length. */
  cues: { index: number; t: number; seconds: number }[];
  /** What the run warned about, and the cues that failed. */
  warnings: string[];
}

/** Everything as it is `t` seconds into a recording. */
export interface CutscenePose {
  t: number;
  actors: Record<string, ActorPose>;
  caption: { text: string; style: CueStyle } | null;
  card: { lines: string[]; style: CueStyle } | null;
  /** The view's left edge in scene pixels: from the start pan following the leader (as the stage does) until a pan cue holds it. */
  pan: number;
  /** Null while clear. */
  fade: { colour: 'black' | 'white'; opacity: number } | null;
  /** The line being said. */
  line: { who: string; text: string } | null;
}

/** How far past its length a recording follows a cutscene still held by an act or react cue. */
const OVERRUN_SECONDS = 60;
/** The longest the scene's startup action may take before the recording gives up on it. */
const STARTUP_TICKS = 60 * 60 * TICKS_PER_SECOND;

/** Whole ticks for `seconds`, the least a clock wait takes (a hair over a whole tick is that tick: 1.85 * 60). */
function ticksFor(seconds: number): number {
  return Math.max(1, Math.ceil(seconds * TICKS_PER_SECOND - 1e-9));
}

/** The part of a MessageChannel's port used here, as the browser and Node both have it (their typings differ). */
interface Port {
  onmessage: (() => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

/** Lets every pending promise run: a MessageChannel round trip, which comes after them all, in the browser as in Node. */
export function channelFlush(): Promise<void> {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel() as unknown as { port1: Port; port2: Port };
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** An actor as a recording has it so far: its pose, and the walk it is on. */
interface ActorState {
  pose: ActorPose;
  walk: { from: Pixel; to: Pixel; at: number; seconds: number } | null;
}

function applyActor(s: ActorState, e: Recorded): void {
  if (e.kind === 'walk') s.walk = { from: e.from, to: e.to, at: e.at, seconds: e.seconds };
  else if (e.kind === 'place') {
    s.walk = null;
    s.pose = { ...s.pose, x: e.to.x, y: e.to.y, visible: e.visible };
  } else if (e.kind === 'anim') s.pose = { ...s.pose, anim: e.play };
}

const clamp01 = (u: number) => Math.min(1, Math.max(0, u));

/** The actor at `t`: on its walk, straight between its ends. */
function actorPose(s: ActorState, t: number): ActorPose {
  const w = s.walk;
  if (w === null) return { ...s.pose };
  const u = w.seconds > 0 ? clamp01((t - w.at) / w.seconds) : 1;
  return { ...s.pose, x: w.from.x + (w.to.x - w.from.x) * u, y: w.from.y + (w.to.y - w.from.y) * u };
}

const unseen = (): ActorState => ({ pose: { x: 0, y: 0, visible: false, anim: null }, walk: null });

/** What a recording hears from the run: the presenter's calls and the bus's events, in the order they come. */
class Recorder {
  recording = false;
  /** The tick the cutscene starts on. */
  origin = 0;
  /** Who led as it started. */
  leader = '';
  readonly events: Recorded[] = [];
  readonly warnings: string[] = [];
  /** Every object as the run starts. */
  private readonly first = new Map<string, ActorPose>();
  /** Each object as the recording has it so far. */
  private readonly actors = new Map<string, ActorState>();
  /** Where the sim last had each object, and whether it was seen (objectChanged says something changed, not what). */
  private readonly sim = new Map<string, { x: number; y: number; visible: boolean }>();
  /** Each actor's latest walk; and the actors whose walk a newer one cut short, whose next objectChanged is that walk's own end. */
  private readonly walks = new Map<string, number>();
  private readonly stale = new Set<string>();
  private walkTokens = 0;
  private readonly projection: Projection | undefined;

  constructor(private readonly world: World, private readonly def: CutsceneDef) {
    this.projection = projectionOf(world, def.screen);
  }

  /** Seconds from the cutscene's start. */
  now(): number {
    return (this.world.clock.now - this.origin) / TICKS_PER_SECOND;
  }

  private pixel(pos: Vec2): Pixel {
    return this.projection ? pixelAt(this.projection, pos) : { x: 0, y: 0 };
  }

  /** An object as the sim has it now. */
  private poseOf(id: string): ActorPose {
    const o = this.world.obj(id);
    return { ...this.pixel(o.pos), visible: o.active && o.screen === this.def.screen, anim: o.anim ?? null };
  }

  /** From now on, what happens is the cutscene's. */
  begin(): void {
    if (!this.projection) this.warnings.push(`${this.def.screen} has no pixel metric: the preview can't place anyone`);
    this.origin = this.world.clock.now;
    this.leader = this.world.state.currentActor;
    for (const id of Object.keys(this.world.state.objects)) {
      const pose = this.poseOf(id);
      this.first.set(id, pose);
      this.actors.set(id, { pose, walk: null });
      this.sim.set(id, { x: pose.x, y: pose.y, visible: pose.visible });
    }
    this.recording = true;
  }

  /** The scene's width as the game draws it (Stage.widthOf). */
  width(): number {
    if (this.projection?.params.kind !== 'perspective') return VIEW_WIDTH;
    return Math.max(VIEW_WIDTH, this.world.content.screens[this.def.screen]?.width ?? VIEW_WIDTH);
  }

  /** Where the view starts (Stage.leaderEntryPan): with the leader in view, as it stood as the recording began. */
  startPan(): number {
    const leader = this.first.get(this.leader);
    return leader?.visible ? panTarget(leader.x, 0, this.width()) : 0;
  }

  push(e: Recorded): void {
    this.events.push(e);
    if (e.kind === 'walk' || e.kind === 'place' || e.kind === 'anim') {
      let s = this.actors.get(e.who);
      if (!s) this.actors.set(e.who, s = unseen());
      applyActor(s, e);
    }
  }

  /**
   * A walk starts: from where the recording has the walker now (the sim's `from` is where its last walk started, while that walk
   * is still being cut short). Returns the walk's token.
   */
  walked(who: string, to: Vec2, seconds: number): number {
    const at = this.now();
    const from = actorPose(this.actors.get(who) ?? unseen(), at);
    this.push({ at, kind: 'walk', who, from: { x: from.x, y: from.y }, to: this.pixel(to), seconds });
    const token = ++this.walkTokens;
    this.walks.set(who, token);
    return token;
  }

  /** A walk is over: one a newer walk cut short reports where it got to next, which the newer walk has already left. */
  walkDone(who: string, token: number): void {
    if (this.walks.get(who) !== token) this.stale.add(who);
  }

  onEvent(e: SimEvent): void {
    if (!this.recording) return;
    const at = this.now();
    switch (e.type) {
      case 'objectChanged':
        this.changed(e.id);
        break;
      case 'cutsceneShow':
        if ('caption' in e) this.push({ at, kind: 'caption', caption: e.caption ? { ...e.caption } : null });
        if ('card' in e) this.push({ at, kind: 'card', card: e.card ? { lines: [...e.card.lines], style: e.card.style } : null });
        break;
      case 'cutscenePan':
        this.push({ at, kind: 'pan', x: e.x, seconds: e.seconds });
        break;
      case 'cutsceneFade':
        this.push({ at, kind: 'fade', to: e.to, seconds: e.seconds });
        break;
      case 'warning':
        this.warnings.push(e.message);
        break;
      case 'actionFailed':
        this.warnings.push(`failed: ${e.error}`);
        break;
    }
  }

  /** An object changed: a place, where it now stands or is seen otherwise than the sim last had it. */
  private changed(id: string): void {
    const { x, y, visible } = this.poseOf(id);
    const was = this.sim.get(id);
    this.sim.set(id, { x, y, visible });
    if (this.stale.delete(id)) return;
    if (was && was.x === x && was.y === y && was.visible === visible) return;
    this.push({ at: this.now(), kind: 'place', who: id, to: { x, y }, visible });
  }

  /** What was on the screen as it started, and whatever the cues name or the run moved. */
  start(): Record<string, ActorPose> {
    const named = new Set(this.def.cues.map(c => cueWho(c.do)).filter(who => who !== null));
    for (const e of this.events) if (e.kind === 'walk' || e.kind === 'place' || e.kind === 'anim') named.add(e.who);
    const start: Record<string, ActorPose> = {};
    for (const [id, pose] of this.first) if (pose.visible || named.has(id)) start[id] = pose;
    return start;
  }
}

/**
 * The presenter a recording plays on: a walk takes its time at its speed (the game's walking speed without one), a line
 * readingTime's, and the rest happens at once (a choice takes the first option, a menu backs out). Before the recording
 * begins (the scene's startup action), everything happens at once.
 */
class RecordingPresenter implements Presenter {
  constructor(private readonly world: World, private readonly rec: Recorder) {}

  async say(who: string, text: string): Promise<void> {
    if (!this.rec.recording) return;
    const ticks = ticksFor(readingTime(text));
    this.rec.push({ at: this.rec.now(), kind: 'say', who, text, seconds: ticks / TICKS_PER_SECOND });
    await this.world.clock.wait(ticks);
  }

  async walk(actor: string, from: Vec2, to: Vec2, stop: StopSignal, speed?: number): Promise<Vec2> {
    if (stop.stopped) return { ...from };
    if (!this.rec.recording) return { ...to };
    const d = distance(from, to);
    const ticks = d > 0 ? ticksFor(d / (speed ?? walkSpeedOf(this.world.content.rules))) : 0;
    const token = this.rec.walked(actor, to, ticks / TICKS_PER_SECOND);
    if (ticks === 0) return { ...to };
    const start = this.world.clock.now;
    await this.world.clock.wait(ticks, stop);
    this.rec.walkDone(actor, token);
    if (!stop.stopped) return { ...to };
    // (stopped part way: as far along as the time it walked)
    const f = Math.min(1, (this.world.clock.now - start) / ticks);
    return f >= 1 ? { ...to } : { x: from.x + (to.x - from.x) * f, z: from.z + (to.z - from.z) * f };
  }

  async play(): Promise<void> {}

  async choose(): Promise<0 | 1> {
    return 0;
  }

  async menu(): Promise<number | null> {
    return null;
  }

  async screenText(): Promise<boolean> {
    return true;
  }

  async tricorder(): Promise<void> {}

  async anim(object: string, anim: AnimFx): Promise<void> {
    if (!this.rec.recording) return;
    const play = 'play' in anim ? anim.play : 'crew' in anim ? anim.crew : null;
    if (play !== null) this.rec.push({ at: this.rec.now(), kind: 'anim', who: object, play });
  }

  async show(visual: Visual): Promise<void> {
    if (this.rec.recording) this.rec.push({ at: this.rec.now(), kind: 'show', visual });
  }
}

/** A cue's run: the tick it started, the tick it was seen to be done (no later than `limit`), and whether it still runs. */
interface CueRun {
  start: number;
  end: number | null;
  limit: number;
  running: () => boolean;
}

const never = () => false;

/** How long each cue runs, from what the cutscene run keeps of it: looked at after every step and every flush. */
class CueTimes {
  private readonly runs = new Map<number, CueRun>();
  /** How far through the run's `order` the cues have been seen to start. */
  private seen = 0;
  /** The captions' and cards' clears already some cue's. */
  private readonly claimed = new Set<object>();

  constructor(private readonly run: CutsceneRun) {}

  observe(now: number): void {
    const run = this.run;
    const fresh: number[] = [];
    for (; this.seen < run.next; this.seen++) fresh.push(run.order[this.seen]);
    for (const i of fresh) this.runs.set(i, { start: now, end: null, ...this.runningOf(i, fresh) });
    for (const r of this.runs.values()) if (r.end === null && !r.running()) r.end = Math.min(now, r.limit);
  }

  /** Whether cue `i`, just started with the `fresh` ones, still runs (and the latest it ends by). */
  private runningOf(i: number, fresh: number[]): { limit: number; running: () => boolean } {
    const run = this.run;
    const d = run.def.cues[i].do;
    if (!isCueFx(d)) return { limit: Infinity, running: () => run.running.has(i) };
    if ('walk' in d || 'beam' in d) return { limit: Infinity, running: () => run.playing.has(i) };
    if ('pan' in d || 'fade' in d) {
      // (a pan or fade that has got there leaves `playing` only at the next step after)
      const until = run.playing.get(i)?.until;
      return until === undefined ? { limit: Infinity, running: never } : { limit: until, running: () => run.playing.has(i) };
    }
    if ('caption' in d || 'card' in d) {
      const what = 'caption' in d ? 'caption' : 'card';
      // (of those that started together, the last is up: it took the others down at once)
      const last = fresh.filter(j => {
        const other = run.def.cues[j].do;
        return isCueFx(other) && what in other;
      }).at(-1);
      const clear = last === i ? run.clears.find(c => c.what === what && !this.claimed.has(c)) : undefined;
      if (!clear) return { limit: Infinity, running: never };
      this.claimed.add(clear);
      return { limit: Infinity, running: () => run.clears.includes(clear) };
    }
    return { limit: Infinity, running: never };
  }

  /** Cue `i`'s seconds, ended by `now` if it still runs, clipped at the length. */
  seconds(i: number, now: number): number {
    const r = this.runs.get(i);
    if (!r) return 0;
    const end = Math.min(r.end ?? now, this.run.startTick + this.run.def.length * TICKS_PER_SECOND);
    return Math.max(0, (end - r.start) / TICKS_PER_SECOND);
  }
}

/** Jumps the clock from one due tick to the next while `busy`; throws if it waits on something else or takes too long. */
async function runWhile(world: World, flush: () => Promise<void>, busy: () => boolean, what: string): Promise<void> {
  await flush();
  const from = world.clock.now;
  while (busy()) {
    const next = world.clock.nextDue();
    if (next === undefined) {
      await flush();
      if (busy() && world.clock.nextDue() === undefined) throw new Error(`recordCutscene: ${what} waits on something that isn't the clock`);
      continue;
    }
    if (next - from > STARTUP_TICKS) throw new Error(`recordCutscene: ${what} doesn't finish`);
    world.clock.advanceTo(next);
    await flush();
  }
}

/**
 * Plays cutscene `id` in a world of its own and records it: a new game (with `team` as the away team, the first leading)
 * jumped to the cutscene's screen at `entrance` (the start's on the start screen; any other screen needs one), its startup
 * action run at once, then the cutscene queued as the game's Play queues it, on the recording presenter, the clock jumped
 * from one due tick to the next. A cutscene the startup action plays itself is recorded from there (with a warning), not
 * queued again. `flush` lets promises run (a MessageChannel round trip by default). Deterministic: sim ticks
 * only, and nothing outside the recording's own world is touched.
 *
 * Each due tick steps the cutscene as World.tick does, before the continuations of the waits that came due with it, so cues
 * start in the order a live run starts them (stepCutscene). Where a recording can't be the live run: the timing is the
 * presenter's (lines readingTime long, voiced or not; walks at their speed, as the stage's walker may not); routes don't walk
 * (an extra no cue names stands where it started); the startup action's lines and walks take no time, and no timer fires
 * before the cutscene starts; the game's hooks aren't there, so a `call` cue fails (a warning); a cutscene that an act or react cue holds past
 * its length is followed OVERRUN_SECONDS further at most.
 */
export async function recordCutscene(
  content: GameContent,
  id: string,
  opts: { entrance?: string; team?: string[]; flush?: () => Promise<void> } = {},
): Promise<CutsceneRecording> {
  const cutscenes = content.cutscenes ?? {};
  if (!Object.hasOwn(cutscenes, id)) throw new Error(`recordCutscene: no cutscene ${id}`);
  const def = cutscenes[id];
  const entrance = opts.entrance ?? (def.screen === content.start.screen ? content.start.entrance : undefined);
  if (entrance === undefined) throw new Error(`recordCutscene: ${def.screen} needs an entrance`);
  const team = opts.team?.length ? [...opts.team] : undefined;
  for (const who of team ?? []) if (!content.objects[who]?.crew) throw new Error(`recordCutscene: no crew member "${who}"`);
  const flush = opts.flush ?? channelFlush;
  // (as the game's dev start takes a team: Session.newWorld)
  const c: GameContent = team ? { ...content, start: { ...content.start, awayTeam: team, leader: team[0] } } : content;

  let rec!: Recorder;
  const world = new World(c, createInitialState(c), w => {
    rec = new Recorder(w, def);
    return new RecordingPresenter(w, rec);
  });
  world.bus.on(e => {
    // (the screen's startup action plays it: recorded from there, its t0 cues and all, and not played a second time)
    if (e.type === 'cutsceneStarted' && e.id === id && !rec.recording) {
      rec.begin();
      rec.warnings.push(`cutscene ${id} is played by ${def.screen}'s startup action: recorded from there`);
    }
    rec.onEvent(e);
  });
  world.jump(def.screen, entrance);
  await runWhile(world, flush, () => world.busy && !rec.recording, `${def.screen}'s startup action`);

  if (!rec.recording) {
    rec.begin();
    // (as Session.playCutscene queues it: an action of the leader's)
    void world.queueCutscene(id, { verb: 'use', target: null, who: c.start.leader, other: null, walked: false });
    await flush();
  }
  const run = world.cutscene;
  const times = run?.id === id ? new CueTimes(run) : null;
  if (run && times) {
    times.observe(world.clock.now);
    const limit = run.startTick + Math.ceil((def.length + OVERRUN_SECONDS) * TICKS_PER_SECOND);
    while (world.cutscene === run) {
      const next = world.clock.nextDue();
      if (next === undefined) {
        await flush();
        times.observe(world.clock.now);
        if (world.cutscene === run && world.clock.nextDue() === undefined) {
          rec.warnings.push(`cutscene ${id} waits on something that isn't the clock: the recording stops`);
          break;
        }
        continue;
      }
      if (next > limit) {
        rec.warnings.push(`cutscene ${id} still plays ${OVERRUN_SECONDS} s past its length: the recording stops`);
        break;
      }
      world.clock.advanceTo(next);
      // (as World.tick steps it: this tick's cues start before the continuations of the waits that came due with it)
      stepCutscene(world);
      times.observe(world.clock.now);
      await flush();
      times.observe(world.clock.now);
    }
  }
  rec.recording = false;
  const now = world.clock.now;
  return {
    id,
    screen: def.screen,
    length: def.length,
    width: rec.width(),
    startPan: rec.startPan(),
    leader: rec.leader,
    start: rec.start(),
    events: rec.events,
    cues: def.cues.map((q, index) => ({ index, t: q.t, seconds: times?.seconds(index, now) ?? 0 })),
    warnings: rec.warnings,
  };
}

/** A pan gliding from `from` to `to` over its seconds, from `at`. */
interface PanGlide { from: number; to: number; at: number; seconds: number }
/** A fade's opacity going from `from` to `to` over its seconds, from `at`, in `colour`. */
interface FadeGlide { colour: 'black' | 'white'; from: number; to: number; at: number; seconds: number }

/** The frames a second the view is followed at. */
const FOLLOW_RATE = TICKS_PER_SECOND;

/** The leader's column `t` seconds in, or null while it isn't seen. */
function leaderColumn(rec: CutsceneRecording, t: number): number | null {
  const first = rec.start[rec.leader];
  const s: ActorState = first ? { pose: { ...first }, walk: null } : unseen();
  for (const e of rec.events) {
    if (e.at > t) break;
    if ((e.kind === 'walk' || e.kind === 'place' || e.kind === 'anim') && e.who === rec.leader) applyActor(s, e);
  }
  const pose = actorPose(s, t);
  return pose.visible ? pose.x : null;
}

/** Each recording's followed pan, frame by frame from the start (worked out as far as asked for). */
const followed = new WeakMap<CutsceneRecording, number[]>();

/**
 * The view `t` seconds in while no pan cue holds it: from the start pan, eased toward keeping the leader in view at
 * FOLLOW_RATE frames a second, as Stage.followPan does (it stays put while the leader isn't seen; a 640 scene never pans).
 */
function followedPan(rec: CutsceneRecording, t: number): number {
  if (rec.width <= VIEW_WIDTH) return rec.startPan;
  let pans = followed.get(rec);
  if (!pans) followed.set(rec, pans = [rec.startPan]);
  const frame = Math.max(0, Math.floor(t * FOLLOW_RATE + 1e-9));
  for (let i = pans.length; i <= frame; i++) {
    const was = pans[i - 1];
    const x = leaderColumn(rec, i / FOLLOW_RATE);
    pans.push(x === null ? was : easePan(was, panTarget(x, was, rec.width), 1 / FOLLOW_RATE));
  }
  return pans[frame];
}

/** Eased in and out, as Stage.holdPan glides (smoothstep). */
function panAt(g: PanGlide, t: number): number {
  const u = g.seconds > 0 ? clamp01((t - g.at) / g.seconds) : 1;
  return g.from + (g.to - g.from) * u * u * (3 - 2 * u);
}

/** Linear, as the game's fade is; null once clear. */
function fadeAt(g: FadeGlide | null, t: number): { colour: 'black' | 'white'; opacity: number } | null {
  if (g === null) return null;
  const u = g.seconds > 0 ? clamp01((t - g.at) / g.seconds) : 1;
  const opacity = g.from + (g.to - g.from) * u;
  return opacity > 0 ? { colour: g.colour, opacity } : null;
}

/**
 * Everything as it is `t` seconds into the recording: each actor on its walk (straight between its ends) or where it was
 * last put, the caption and card up, the pan (from the start pan, where the game's entry put the view, following the leader
 * until a pan cue holds it, then eased, clamped to the scene, the first gliding from where the following had it), the fade
 * (linear; to clear in the colour it had, as the game fades) and the line being said.
 */
export function poseAt(rec: CutsceneRecording, t: number): CutscenePose {
  const actors = new Map<string, ActorState>(Object.entries(rec.start).map(([id, pose]) => [id, { pose: { ...pose }, walk: null }]));
  let caption: CutscenePose['caption'] = null;
  let card: CutscenePose['card'] = null;
  let line: { who: string; text: string; until: number } | null = null;
  /** The pan cue holding the view; null while it follows the leader. */
  let pan: PanGlide | null = null;
  let fade: FadeGlide | null = null;
  for (const e of rec.events) {
    if (e.at > t) break;
    switch (e.kind) {
      case 'walk':
      case 'place':
      case 'anim': {
        let s = actors.get(e.who);
        if (!s) actors.set(e.who, s = unseen());
        applyActor(s, e);
        break;
      }
      case 'say':
        line = { who: e.who, text: e.text, until: e.at + e.seconds };
        break;
      case 'caption':
        caption = e.caption;
        break;
      case 'card':
        card = e.card;
        break;
      case 'pan':
        // (clamped to the scene as the stage clamps a hold: a 640 scene never pans)
        pan = { from: pan ? panAt(pan, e.at) : followedPan(rec, e.at), to: Math.min(Math.max(e.x, 0), rec.width - VIEW_WIDTH), at: e.at, seconds: e.seconds };
        break;
      case 'fade': {
        const was = fadeAt(fade, e.at);
        fade = e.to === 'clear'
          ? { colour: was?.colour ?? 'black', from: was?.opacity ?? 0, to: 0, at: e.at, seconds: e.seconds }
          : { colour: e.to, from: was?.opacity ?? 0, to: 1, at: e.at, seconds: e.seconds };
        break;
      }
      case 'show':
        break;
    }
  }
  return {
    t,
    actors: Object.fromEntries([...actors].map(([id, s]) => [id, actorPose(s, t)])),
    caption: caption && { ...caption },
    card: card && { lines: [...card.lines], style: card.style },
    pan: pan ? panAt(pan, t) : followedPan(rec, t),
    fade: fadeAt(fade, t),
    line: line && t < line.until ? { who: line.who, text: line.text } : null,
  };
}
