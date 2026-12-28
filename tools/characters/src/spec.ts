// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const colour = z.string().regex(/^#[0-9a-f]{6}$/i, 'a colour is #rrggbb');

/** One character's look (art/characters/<id>.yaml): the numbers art/blender/character/figure.py builds the figure from. */
export const characterSchema = z.object({
  /** The crew member's object id in a game (objects/crew/<id>.yaml). */
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** The name a new game gives the crew member. */
  name: z.string().min(1),
  role: z.string().optional(),
  /** Metres: the body is scaled to it. */
  height: z.number().min(1.2).max(2.4),
  /** The skin's colour: the neck above the collar, and the whole skin of a character with a crest. */
  skin: colour,
  /** A ridge of plates over the crown, in this colour, and skin of the colour above (a species of the game's own). */
  crest: colour.optional(),
  /**
   * An enemy is drawn as an animated layer of a scene, not a walking crew card: it faces one way (`clock`) and has its own animations
   * (ENEMY_ANIM). Without it the character is crew.
   */
  enemy: z.object({
    clock: z.number().int().min(0).max(11),
    /** What it fights with: the Borg's arm (the default), or a disruptor pistol, a disruptor rifle or a blade in its right hand. */
    weapon: z.enum(['arm', 'pistol', 'rifle', 'blade']).default('arm'),
    /** Also the whole set in every facing, and a walk (ENEMY_TURNS): for a scene that turns it or walks it about. */
    turns: z.boolean().default(false),
  }).strict().optional(),
  /** MakeHuman's body (MPFB): its macro sliders from 0 to 1, its mix of ancestries, and the skin, hair and eyebrows from its CC0 assets. */
  human: z.object({
    gender: z.number().min(0).max(1),
    age: z.number().min(0).max(1).default(0.5),
    muscle: z.number().min(0).max(1).default(0.5),
    weight: z.number().min(0).max(1).default(0.5),
    proportions: z.number().min(0).max(1).default(0.5),
    race: z.object({ african: z.number().min(0).max(1), asian: z.number().min(0).max(1), caucasian: z.number().min(0).max(1) }).strict().optional(),
    skin: z.string().regex(/^[a-z0-9_]+$/).optional(),
    hair: z.string().regex(/^[a-z0-9_]+$/).default('none'),
    /** Multiplies the hair's colour: darker hair than the asset's own. */
    hairTint: colour.optional(),
    eyebrows: z.string().regex(/^eyebrow\d{3}$/).optional(),
  }).strict(),
  /**
   * The uniform, in the style of the Starfleet of Voyager's day: `duty` is the black jumpsuit with the department's colour across the
   * shoulders and a grey undershirt at the collar; `hazard` is the away team's armoured suit: the department's colour over the upper chest
   * and in domed shoulder pads, a grey harness, gloves and gauntlets, a holster, knee pads, shin plates and tall boots.
   * `borg` is a drone's ribbed black armour with an eyepiece, implants and a forearm weapon, its lenses in the department's colour.
   * `pulp` is a 1930s serial's space tyrant: the suit's colour all over with the department's (gold) at the cuffs, belt and collar and
   * in a lozenge on the chest, a tall flared collar, a `cape` and a finned skullcap (`cap`).
   */
  uniform: z.object({
    style: z.enum(['duty', 'hazard', 'borg', 'pulp']).default('duty'),
    department: colour,
    suit: colour.default('#1c1c1f'),
    undershirt: colour.default('#6f737a'),
    harness: colour.default('#5c6066'),
    boots: colour.default('#111113'),
    badge: colour.default('#d8b04a'),
    /** Rank pips on the collar (a duty uniform's): a half is a hollow pip. */
    pips: z.number().min(0).max(5).multipleOf(0.5).default(0),
    /** A pulp tyrant's cape, skullcap and the lozenge's middle. */
    cape: colour.optional(),
    cap: colour.optional(),
    emblem: colour.optional(),
  }).strict(),
  /**
   * How it is drawn: `lit`, as photographed (the default); `toon`, three flat tones of light and a thin ink outline; `comic`, two
   * tones and a heavy outline (figure.py LOOKS); `afu`, as A Final Unity's pre-rendered crew are, lit soft from the front, matte, and
   * finished at the scene's own pixels in a palette of its own with an error-diffused grain (AFU).
   */
  look: z.enum(['lit', 'toon', 'comic', 'afu']).default('lit'),
  /**
   * A retro sprite's finish: drawn `pixel` times smaller and doubled back without smoothing, in `colours` colours of its own (one
   * palette for all its frames) with an ordered dither, as a mid-90s pre-rendered sprite is.
   */
  retro: z.object({ colours: z.number().int().min(4).max(256).default(24), pixel: z.number().int().min(1).max(4).default(2) }).strict().optional(),
  /** A PNG to compare the character against in a lookbook (`npm run characters -- lookbook`), its path relative to the file. */
  ref: z.string().regex(/\.png$/i, 'a reference is a PNG').optional(),
}).strict();
export type Character = z.infer<typeof characterSchema>;

/** The example cast's directory. */
export const CAST_DIR = new URL('../../../art/characters/', import.meta.url);

/**
 * Every character a render can name: art/characters/*.yaml (the example crew) and the sets in its subfolders
 * (art/characters/<set>/*.yaml), each id once.
 */
export function loadAll(dir: string): Character[] {
  const all = loadCast(dir);
  for (const sub of readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'renders').map(d => d.name).sort()) {
    for (const c of loadCast(join(dir, sub))) {
      if (all.some(x => x.id === c.id)) throw new Error(`${sub}/${c.id}.yaml: id ${c.id} is already another character's`);
      all.push(c);
    }
  }
  return all;
}

/** Every art/characters/*.yaml, sorted by file name; throws naming the file that doesn't fit the schema, or a repeated id. */
export function loadCast(dir: string): Character[] {
  const cast: Character[] = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.yaml')).sort()) {
    const parsed = characterSchema.safeParse(parse(readFileSync(join(dir, file), 'utf8')));
    if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    if (cast.some(c => c.id === parsed.data.id)) throw new Error(`${file}: id ${parsed.data.id} is already another character's`);
    cast.push(parsed.data);
  }
  return cast;
}

/**
 * How every card is framed and timed. A cell is `scale` times the scene's 640x480 pixels: 2, the 1280x960 pictures' own size. It is
 * 1.9 m wide: an arm held out, an aimed rifle (about 0.95 m out from the middle) and a body lying flat all fit inside it.
 */
export const RENDER = {
  cell: [360, 400] as [number, number],
  scale: 2,
  /** Metres the cell's height spans: a 1.8 m figure stands about 165 of the scene's pixels tall at full scale, as A Final Unity's crew do. */
  viewHeight: 2.1,
  /** The feet's row, as a fraction of the cell from the top. */
  feet: 0.94,
  /** Degrees the camera looks down on the figure. */
  pitch: 14,
  /** How many times smaller than the cell the figure is drawn (then scaled back up without smoothing): 1 draws it at the cell's size. */
  pixel: 1,
  /** Cycles' samples a pixel. */
  samples: 48,
};

/**
 * The afu look's finish (render.ts finishOf): drawn at the scene's own pixels, its shadows lifted so black is a charcoal (`lift`, in 0-255)
 * under a fine grain (`grain`, its spread), then put in `colours` colours of the character's own with Floyd-Steinberg error
 * diffusion: the speckle A Final Unity's sprites took from their cloth textures and their 256-colour palette.
 */
export const AFU = { pixel: RENDER.scale, colours: 64, lift: 48, grain: 10 };

/**
 * The animations a card has, by the engine's index (engine/src/view/actors.ts animFor): a walk in each of the 12 clock directions
 * (0 up the screen, 3 right, 6 toward the camera), a stand in every other one, and talk and idle facing front, right and left.
 */
export type Action =
  | 'walk' | 'run' | 'stand' | 'idle' | 'talk' | 'fire' | 'lower' | 'turn' | 'fidget' | 'getup' | 'portrait' | 'dormant' | 'awaken' | 'drone_fire'
  | 'fall' | 'down' | 'shield' | 'kneel' | 'kneeling' | 'rise' | 'scan' | 'reach' | 'hail' | 'sit' | 'seated' | 'situp' | 'stagger' | 'point'
  | 'pickup' | 'treat' | 'slump' | 'thrown'
  | 'rifle_fire' | 'rifle_lower' | 'rifle_stand' | 'rifle_walk' | 'rifle_holster' | 'throw' | 'strike' | 'block';
/** A job: `toClock`, for a turn, is the clock it ends facing (past 0 or 12 to say which way round it goes: 0 to -6 turns by 9). */
export interface AnimJob { anim: number; action: Action; clock: number; frames: number; delays: number[]; loop: boolean; next?: number; toClock?: number; stride?: number }

/** One action's loop in a motion-capture clip (art/blender/character/motion.yaml): its frames, at the clip's 120 a second. */
const loopSchema = z.object({ clip: z.string().regex(/^\d+_\d+$/), sha256: z.string().regex(/^[0-9a-f]{64}$/), start: z.number().int().min(1), length: z.number().int().min(2) }).strict();
export const motionSchema = z.object({ source: z.string().url(), clips: z.object({ walk: loopSchema, idle: loopSchema, talk: loopSchema, run: loopSchema }).strict() }).strict();
export type Motion = z.infer<typeof motionSchema>;
export type MotionAction = keyof Motion['clips'];
export const MOTION_FILE = new URL('../../../art/blender/character/motion.yaml', import.meta.url);
export const MOCAP_FPS = 120;

export function loadMotion(path: string | URL = MOTION_FILE): Motion {
  return motionSchema.parse(parse(readFileSync(path, 'utf8')));
}

/** The engine's walking speed (engine/src/view/walker.ts WALK_SPEED), m/s: a walk's frames last as long as its stride takes at it. */
export const WALK_SPEED = 2;
/** Frames in each loop: a walk's two steps, a few seconds of standing about, a gesture. */
const WALK_FRAMES = 8;
const IDLE_FRAMES = 8;
const TALK_FRAMES = 10;

/** The delays (ms) that play a loop of `length` clip frames in `frames` frames, at the clip's own pace. */
export function loopDelays(length: number, frames: number): number[] {
  return Array(frames).fill(Math.round((length / MOCAP_FPS / frames) * 1000));
}
const STAND = 24;
const TALK = { front: 0x1e, right: 0x25, left: 0x2f } as const;
const IDLE = { front: 0x20, right: 0x24, left: 0x2e } as const;
/** Front faces the camera; right and left are three-quarter turns toward the screen's sides. */
const SIDE_CLOCK = { front: 6, right: 4, left: 8 } as const;

export function animJobs(m: Motion = loadMotion()): AnimJob[] {
  const jobs: AnimJob[] = [];
  const walk = loopDelays(m.clips.walk.length, WALK_FRAMES);
  for (let clock = 0; clock < 12; clock++) jobs.push({ anim: clock, action: 'walk', clock, frames: WALK_FRAMES, delays: walk, loop: true });
  // (hurrying, a run in each direction: this project's own, as the original only quickens the walk)
  const run = loopDelays(m.clips.run.length, RUN_FRAMES);
  for (let clock = 0; clock < 12; clock++) jobs.push({ anim: CREW_RUN + clock, action: 'run', clock, frames: RUN_FRAMES, delays: run, loop: true });
  // (a stand holds, then rolls into its fidget and back, as A Final Unity's crew fidget when left standing)
  for (let i = 0; i < 6; i++) jobs.push({ anim: STAND + i, action: 'stand', clock: i * 2, frames: 1, delays: [FIDGET_WAIT], loop: false, next: FIDGET + i });
  for (let i = 0; i < 6; i++) jobs.push({ anim: FIDGET + i, action: 'fidget', clock: i * 2, frames: FIDGET_FRAMES, delays: Array(FIDGET_FRAMES).fill(110), loop: false, next: STAND + i });
  for (const side of ['front', 'right', 'left'] as const) {
    jobs.push({ anim: TALK[side], action: 'talk', clock: SIDE_CLOCK[side], frames: TALK_FRAMES, delays: loopDelays(m.clips.talk.length, TALK_FRAMES), loop: true });
    jobs.push({ anim: IDLE[side], action: 'idle', clock: SIDE_CLOCK[side], frames: IDLE_FRAMES, delays: loopDelays(m.clips.idle.length, IDLE_FRAMES), loop: true });
  }
  // (a phaser shot: the arm comes up, holds on FIRE_MUZZLE_FRAME while the beam is drawn, and recoils)
  // (then the arm comes down with the phaser, and it stands facing the way it fired)
  for (let clock = 0; clock < 12; clock++) {
    jobs.push({ anim: FIRE + clock, action: 'fire', clock, frames: 4, delays: [70, 70, 260, 140], loop: false, next: LOWER + clock });
    jobs.push({ anim: LOWER + clock, action: 'lower', clock, frames: 3, delays: [110, 110, 160], loop: false, next: STAND + Math.floor(clock / 2) });
  }
  // (the phaser rifle: aimed and fired at the shoulder, lowered to the ready; at the ready it stands, and walks, until it is put away)
  for (let clock = 0; clock < 12; clock++) {
    const stand = Math.floor(clock / 2);
    jobs.push({ anim: RIFLE.fire + clock, action: 'rifle_fire', clock, frames: 4, delays: [90, 80, 260, 160], loop: false, next: RIFLE.lower + clock });
    jobs.push({ anim: RIFLE.lower + clock, action: 'rifle_lower', clock, frames: 3, delays: [110, 110, 160], loop: false, next: RIFLE.stand + stand });
    jobs.push({ anim: RIFLE.walk + clock, action: 'rifle_walk', clock, frames: WALK_FRAMES, delays: walk, loop: true });
    // (a grenade thrown overhand, let go on THROW_RELEASE_FRAME; a blow with the baton, landing on STRIKE_HIT_FRAME)
    jobs.push({ anim: THROW + clock, action: 'throw', clock, frames: 5, delays: [140, 120, 80, 120, 160], loop: false, next: STAND + stand });
    jobs.push({ anim: STRIKE + clock, action: 'strike', clock, frames: 5, delays: [140, 90, 70, 140, 160], loop: false, next: STAND + stand });
  }
  for (let i = 0; i < 6; i++) {
    jobs.push({ anim: RIFLE.stand + i, action: 'rifle_stand', clock: i * 2, frames: 1, delays: [RIFLE_READY], loop: false, next: RIFLE.holster + i });
    jobs.push({ anim: RIFLE.holster + i, action: 'rifle_holster', clock: i * 2, frames: 3, delays: [120, 120, 160], loop: false, next: STAND + i });
    jobs.push({ anim: CREW_POSE.block + i, action: 'block', clock: i * 2, frames: 4, delays: [80, 300, 300, 140], loop: false, next: STAND + i });
  }
  // (a conversation's turns: from the front to a side, into that side's idle; and when a line spoken to a side ends, back to the front)
  const turn = [90, 90, 90, 140];
  jobs.push({ anim: TURN.right, action: 'turn', clock: 6, toClock: 4, frames: 4, delays: turn, loop: false, next: IDLE.right });
  jobs.push({ anim: TURN.left, action: 'turn', clock: 6, toClock: 8, frames: 4, delays: turn, loop: false, next: IDLE.left });
  jobs.push({ anim: CREW_END.right, action: 'turn', clock: 4, toClock: 6, frames: 4, delays: turn, loop: false, next: STILL_ANIM });
  jobs.push({ anim: CREW_END.left, action: 'turn', clock: 8, toClock: 6, frames: 4, delays: turn, loop: false, next: STILL_ANIM });
  // (turning round from facing away to face the camera, by its left or its right)
  jobs.push({ anim: TURN_ROUND.left, action: 'turn', clock: 0, toClock: -6, frames: 5, delays: [90, 90, 90, 90, 140], loop: false, next: STILL_ANIM });
  jobs.push({ anim: TURN_ROUND.right, action: 'turn', clock: 0, toClock: 6, frames: 5, delays: [90, 90, 90, 90, 140], loop: false, next: STILL_ANIM });
  // (put down: a fall from each stand, onto the back facing the camera's side or onto the front facing away, ending lying)
  for (let i = 0; i < 6; i++) {
    const back = fallsBack(i * 2);
    jobs.push({ anim: CREW_FALL + i, action: 'fall', clock: i * 2, frames: 6, delays: FALL_DELAYS, loop: false, next: back ? CREW_DOWN.back : CREW_DOWN.front });
  }
  // (a stun's slump and a blast's throw, from each stand, both ending on the back)
  for (let i = 0; i < 6; i++) {
    jobs.push({ anim: CREW_SLUMP + i, action: 'slump', clock: i * 2, frames: 6, delays: [120, 120, 140, 150, 160, 400], loop: false, next: CREW_DOWN.back });
    jobs.push({ anim: CREW_THROWN + i, action: 'thrown', clock: i * 2, frames: 6, delays: [60, 70, 80, 90, 120, 400], loop: false, next: CREW_DOWN.back });
  }
  jobs.push({ anim: CREW_DOWN.back, action: 'down', clock: 6, frames: 1, delays: [1000], loop: true });
  jobs.push({ anim: CREW_DOWN.front, action: 'down', clock: 0, frames: 1, delays: [1000], loop: true });
  // (revived: up from lying, facing the camera from the back, away from the front, into that stand)
  jobs.push({ anim: CREW_GET_UP.back, action: 'getup', clock: 6, frames: 6, delays: GET_UP_DELAYS, loop: false, next: STAND + 3 });
  jobs.push({ anim: CREW_GET_UP.front, action: 'getup', clock: 0, frames: 6, delays: GET_UP_DELAYS, loop: false, next: STAND });
  // (what a scene asks a crew member to do, from whichever stand it is in: CREW_POSE + the stand's index)
  for (let i = 0; i < 6; i++) {
    const clock = i * 2, stand = STAND + i;
    const P = CREW_POSE;
    jobs.push({ anim: P.kneel + i, action: 'kneel', clock, frames: 4, delays: [110, 110, 120, 160], loop: false, next: P.kneeling + i });
    jobs.push({ anim: P.kneeling + i, action: 'kneeling', clock, frames: 1, delays: [1000], loop: true });
    jobs.push({ anim: P.rise + i, action: 'rise', clock, frames: 4, delays: [120, 110, 110, 140], loop: false, next: stand });
    jobs.push({ anim: P.scan + i, action: 'scan', clock, frames: 10, delays: [100, 100, 140, 140, 140, 140, 140, 140, 110, 110], loop: false, next: stand });
    jobs.push({ anim: P.reach + i, action: 'reach', clock, frames: 6, delays: [100, 100, 220, 160, 110, 110], loop: false, next: stand });
    jobs.push({ anim: P.hail + i, action: 'hail', clock, frames: 5, delays: [110, 110, 380, 200, 120], loop: false, next: stand });
    jobs.push({ anim: P.sit + i, action: 'sit', clock, frames: 5, delays: [110, 110, 110, 120, 160], loop: false, next: P.seated + i });
    jobs.push({ anim: P.seated + i, action: 'seated', clock, frames: 6, delays: Array(6).fill(160), loop: true });
    jobs.push({ anim: P.situp + i, action: 'situp', clock, frames: 5, delays: [120, 110, 110, 110, 140], loop: false, next: stand });
    jobs.push({ anim: P.stagger + i, action: 'stagger', clock, frames: 5, delays: [70, 90, 110, 130, 150], loop: false, next: stand });
    jobs.push({ anim: P.point + i, action: 'point', clock, frames: 5, delays: [120, 160, 500, 300, 140], loop: false, next: stand });
    // (taking a thing off the floor; treating a patient lying there with the medkit)
    jobs.push({ anim: P.pickup + i, action: 'pickup', clock, frames: 8, delays: [100, 100, 140, 180, 120, 110, 110, 120], loop: false, next: stand });
    jobs.push({ anim: P.treat + i, action: 'treat', clock, frames: 14, delays: [110, 110, 120, 140, 140, 140, 140, 140, 140, 140, 120, 110, 110, 120], loop: false, next: stand });
  }
  return jobs;
}

/**
 * A crew member's fall when put down, from each stand (engine/src/view/actors.ts CREW_FALL + the stand's index, 0-5), and where it
 * ends lying, on its back or its front: this project's own animations, past the original's (whose indices are bytes).
 */
export const CREW_FALL = 0x100;
export const CREW_DOWN = { back: 0x106, front: 0x107 } as const;
const FALL_DELAYS = [90, 90, 90, 110, 120, 400];
/** Going down to a stun (slumping) or a blast (thrown back), from each stand (engine CREW_SLUMP, CREW_THROWN + the stand's index): onto the back. */
export const CREW_SLUMP = 0x190;
export const CREW_THROWN = 0x196;
/** Getting up when revived, from lying on the back or the front (engine CREW_GET_UP): the fall played backwards, slower. */
export const CREW_GET_UP = { back: 0x108, front: 0x109 } as const;
const GET_UP_DELAYS = [450, 150, 130, 120, 110, 110];
/**
 * The end of a line spoken to a side, turning back to the front stand (engine CREW_END): this project's own, since the original's
 * end-left (0x1b) is the front stand here.
 */
export const CREW_END = { right: 0x10b, left: 0x10c } as const;
/** A conversation's turn from the front to a side (engine TURN, the original's indices). */
export const TURN = { right: 0x29, left: 0x2a } as const;
/** Turning round from facing away to face the camera, by the left or the right (the original's 0x34 and 0x38). */
export const TURN_ROUND = { left: 0x34, right: 0x38 } as const;
/** Lowering the phaser after a shot (LOWER + the clock it fired toward). */
export const LOWER = 0x110;
/** A stand's fidget (FIDGET + the stand's index), after FIDGET_WAIT ms of standing still. */
export const FIDGET = 0x120;
export const FIDGET_WAIT = 6000;
const FIDGET_FRAMES = 12;
/** The run's first index (engine CREW_RUN + the clock it runs toward). */
export const CREW_RUN = 0x172;
const RUN_FRAMES = 8;
/** The engine's hurrying pace (engine/src/view/walker.ts WALK_SPEED x HURRY), m/s: a run's frames last as long as its stride takes at it. */
export const RUN_SPEED = 5;
/**
 * What a scene can ask a crew member to do (engine CREW_POSE, each + the stand's index): kneel down (going on kneeling, until it
 * rises), scan with a tricorder, reach out to touch or take something, tap the combadge to hail, sit at a console (going on working
 * it, until it stands up), stagger from a hit, point, take a thing off the floor, and kneel to treat a patient lying there.
 */
export const CREW_POSE = {
  kneel: 0x130, kneeling: 0x136, rise: 0x13c, scan: 0x142, reach: 0x148, hail: 0x14e, sit: 0x154, seated: 0x15a, situp: 0x160, stagger: 0x166, point: 0x16c,
  pickup: 0x180, treat: 0x186, block: 0x1e8,
} as const;
/**
 * The phaser rifle (engine RIFLE): fired toward each clock (+ the clock), lowered to the ready (+ the clock), standing at the ready
 * (+ the stand's index) for RIFLE_READY ms before it is put away (+ the stand's index), and walking at the ready (+ the clock).
 */
export const RIFLE = { fire: 0x1a0, lower: 0x1ac, stand: 0x1b8, holster: 0x1be, walk: 0x1c4 } as const;
export const RIFLE_READY = 8000;
/** A grenade thrown toward each clock (engine THROW + the clock), let go of on its THROW_RELEASE_FRAME. */
export const THROW = 0x1d0;
export const THROW_RELEASE_FRAME = 2;
/** A blow with the baton toward each clock (engine STRIKE + the clock), landing on its STRIKE_HIT_FRAME. */
export const STRIKE = 0x1dc;
export const STRIKE_HIT_FRAME = 2;

/** Whether a figure facing `clock` falls back (facing the camera's side of the screen) or forward (figure.py falls_back). */
export function fallsBack(clock: number): boolean {
  const c = ((clock % 12) + 12) % 12;
  return c >= 3 && c <= 9;
}

/** The firing animations' first index (engine/src/view/actors.ts FIRE_PHASER), and the frame the beam leaves the phaser on. */
export const FIRE = 12;
export const FIRE_MUZZLE_FRAME = 2;

/** An enemy's animations, the strips a scene's layer plays (presentation.yaml art.rooms[].masks[].strips). */
export const ENEMY_ANIM = { idle: 0, awaken: 1, fire: 2, fall: 3, shield: 4, down: 5, dormant: 6, strike: 7 } as const;

/**
 * An enemy's animations in every facing, after its own clock's (ENEMY_ANIM, which keep their numbers): a walk each of the 12 ways; a
 * stand, its idle, waking, a fall, lying after it, a shield's flare and lying dormant each of the 6 ways a stand faces (clock 2 x i);
 * firing and striking each of the 12 ways. Each comes back to the idle of its facing.
 */
export const ENEMY_TURNS = { walk: 100, stand: 120, idle: 130, awaken: 140, fall: 150, down: 160, shield: 170, dormant: 180, fire: 200, strike: 220 } as const;

export function enemyJobs(clock: number, m: Motion = loadMotion(), weapon: 'arm' | 'pistol' | 'rifle' | 'blade' = 'arm', turns = false): AnimJob[] {
  const A = ENEMY_ANIM;
  // (it fires with its arm's weapon, a pistol as the crew's phaser is held, or a rifle at the shoulder; a blade only strikes)
  const fire: AnimJob['action'] | null = weapon === 'arm' ? 'drone_fire' : weapon === 'pistol' ? 'fire' : weapon === 'rifle' ? 'rifle_fire' : null;
  return [...ownClock(clock, m, A, fire), ...(turns ? everyFacing(m, fire) : [])];
}

function everyFacing(m: Motion, fire: AnimJob['action'] | null): AnimJob[] {
  const T = ENEMY_TURNS, jobs: AnimJob[] = [];
  const walk = loopDelays(m.clips.walk.length, WALK_FRAMES), idle = loopDelays(m.clips.idle.length, IDLE_FRAMES);
  for (let c = 0; c < 12; c++) jobs.push({ anim: T.walk + c, action: 'walk', clock: c, frames: WALK_FRAMES, delays: walk, loop: true });
  for (let i = 0; i < 6; i++) {
    const clock = i * 2;
    jobs.push({ anim: T.stand + i, action: 'stand', clock, frames: 1, delays: [FIDGET_WAIT], loop: false, next: T.idle + i });
    jobs.push({ anim: T.idle + i, action: 'idle', clock, frames: IDLE_FRAMES, delays: idle, loop: true });
    jobs.push({ anim: T.awaken + i, action: 'awaken', clock, frames: 4, delays: [220, 160, 160, 260], loop: false, next: T.idle + i });
    jobs.push({ anim: T.fall + i, action: 'fall', clock, frames: 6, delays: FALL_DELAYS, loop: false, next: T.down + i });
    jobs.push({ anim: T.down + i, action: 'down', clock, frames: 1, delays: [1000], loop: true });
    jobs.push({ anim: T.shield + i, action: 'shield', clock, frames: 4, delays: [70, 70, 90, 140], loop: false, next: T.idle + i });
    jobs.push({ anim: T.dormant + i, action: 'dormant', clock, frames: 1, delays: [1000], loop: true });
  }
  for (let c = 0; c < 12; c++) {
    const idleOf = T.idle + Math.floor(c / 2);
    if (fire) jobs.push({ anim: T.fire + c, action: fire, clock: c, frames: 4, delays: [90, 90, 260, 160], loop: false, next: idleOf });
    jobs.push({ anim: T.strike + c, action: 'strike', clock: c, frames: 5, delays: [140, 90, 70, 140, 160], loop: false, next: idleOf });
  }
  return jobs;
}

function ownClock(clock: number, m: Motion, A: typeof ENEMY_ANIM, fire: AnimJob['action'] | null): AnimJob[] {
  return [
    { anim: A.idle, action: 'idle', clock, frames: IDLE_FRAMES, delays: loopDelays(m.clips.idle.length, IDLE_FRAMES), loop: true },
    { anim: A.awaken, action: 'awaken', clock, frames: 4, delays: [220, 160, 160, 260], loop: false, next: A.idle },
    ...(fire ? [{ anim: A.fire, action: fire, clock, frames: 4, delays: [90, 90, 260, 160], loop: false, next: A.idle }] : []),
    { anim: A.strike, action: 'strike', clock, frames: 5, delays: [140, 90, 70, 140, 160], loop: false, next: A.idle },
    { anim: A.fall, action: 'fall', clock, frames: 6, delays: FALL_DELAYS, loop: false, next: A.down },
    { anim: A.shield, action: 'shield', clock, frames: 4, delays: [70, 70, 90, 140], loop: false, next: A.idle },
    { anim: A.down, action: 'down', clock, frames: 1, delays: [1000], loop: true },
    { anim: A.dormant, action: 'dormant', clock, frames: 1, delays: [1000], loop: true },
  ];
}

/** A character's animations: a crew card's, or an enemy's. */
export function jobsFor(c: Character, m: Motion = loadMotion()): AnimJob[] {
  return c.enemy ? enemyJobs(c.enemy.clock, m, c.enemy.weapon, c.enemy.turns) : animJobs(m);
}

/** The jobs with each walk's and run's delays set by the figure's strides (metres per loop, figure.py's done.json): its feet keep pace with WALK_SPEED, or RUN_SPEED. Each keeps its stride too, for the engine to step it by distance. */
export function withStride(jobs: AnimJob[], stride: number | undefined, runStride?: number): AnimJob[] {
  const paced = (j: AnimJob, s: number, speed: number) => ({ ...j, stride: s, delays: Array(j.frames).fill(Math.round((s / speed / j.frames) * 1000)) });
  return jobs.map(j => ((j.action === 'walk' || j.action === 'rifle_walk') && stride ? paced(j, stride, WALK_SPEED) : j.action === 'run' && runStride ? paced(j, runStride, RUN_SPEED) : j));
}

/** The portrait (art.portraits): a square head-and-shoulders picture, rendered after the animations. */
export const PORTRAIT_ANIM = 900;
export const PORTRAIT_JOB: AnimJob = { anim: PORTRAIT_ANIM, action: 'portrait', clock: 5, frames: 1, delays: [0], loop: false };

/** The stand facing the camera: the card's still. */
export const STILL_ANIM = STAND + 3;

/** The animation a card's still is cut from: a crew card's front stand, an enemy's idle. */
export function stillAnim(jobs: AnimJob[]): number {
  return jobs.some(j => j.anim === STILL_ANIM && j.action === 'stand') ? STILL_ANIM : jobs[0]!.anim;
}
