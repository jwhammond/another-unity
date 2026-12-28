// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CREW_DOWN as ENGINE_DOWN, CREW_END as ENGINE_END, CREW_FALL as ENGINE_FALL, CREW_GET_UP as ENGINE_GET_UP, CREW_POSE as ENGINE_POSE, CREW_RUN as ENGINE_RUN, CREW_SLUMP as ENGINE_SLUMP, CREW_THROWN as ENGINE_THROWN, FIRE_PHASER } from '@another-unity/engine/view/crewAnims';
import { parsePresentation } from '@another-unity/engine/view/package';
import { applyCast, exampleCrew, haveCards, rebase, withCards } from './cast';
import { styledAnim } from './cli';
import { afuTone, blank, cells, diffuse, dither, enlarge, encodePng, footShadow, paletteOf, resize, strip, withAlphaOf, withShadow, type Rgba } from './pack';
import { blenderArgs, cardEntry, comfyInputs, figureParams, finishOf, frameReader, motionParams, motionReady, muzzleTable, packCard, withHands } from './render';
import { AFU, animJobs, CAST_DIR, CREW_END, CREW_GET_UP, CREW_POSE, CREW_RUN, CREW_SLUMP, CREW_THROWN, FIDGET, FIDGET_WAIT, LOWER, RUN_SPEED, TURN, TURN_ROUND, characterSchema, CREW_DOWN, CREW_FALL, ENEMY_ANIM, ENEMY_TURNS, enemyJobs, FIRE, fallsBack, jobsFor, loadAll, loadCast, loadMotion, loopDelays, motionSchema, PORTRAIT_ANIM, RENDER, STILL_ANIM, stillAnim, WALK_SPEED, withStride, type Character } from './spec';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'au-characters-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** The cell's middle column, where a figure stands. */
const MID = RENDER.cell[0] / 2;
/** A frame of the cell's size with an opaque block where a figure would stand. */
function figure(rgb: [number, number, number] = [200, 30, 40]): Rgba {
  const [w, h] = RENDER.cell;
  const f = blank(w, h);
  for (let y = 40; y < Math.round(h * RENDER.feet); y++) for (let x = MID - 20; x < MID + 20; x++) f.data.set([...rgb, 255], (y * w + x) * 4);
  return f;
}
const px = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

describe('the cast', () => {
  it('art/characters holds the three example crew, each valid', () => {
    expect(loadCast(fileURLToPath(CAST_DIR)).map(c => c.id)).toEqual(['captain', 'science', 'security']);
    expect(exampleCrew().map(c => c.id)).toEqual(['captain', 'science', 'security']);
  });

  it('refuses a bad colour, and an id used twice, naming the file', () => {
    const base = 'name: A\nheight: 1.8\nskin: "#aa8866"\nhuman: { gender: 0.5 }\nuniform: { department: "#111111" }\n';
    writeFileSync(join(dir, 'a.yaml'), `id: a\n${base}`);
    writeFileSync(join(dir, 'b.yaml'), `id: b\n${base.replace('#aa8866', 'tan')}`);
    expect(() => loadCast(dir)).toThrow(/b\.yaml: skin a colour is #rrggbb/);
    writeFileSync(join(dir, 'b.yaml'), `id: a\n${base}`);
    expect(() => loadCast(dir)).toThrow(/b\.yaml: id a is already another character's/);
  });
});

describe('a look', () => {
  const base = { id: 'x', name: 'X', height: 1.8, skin: '#999999', human: { gender: 1 }, uniform: { department: '#ff0000' } };
  it('is lit unless the character asks for toon or comic, and a retro one is drawn smaller', () => {
    const lit = characterSchema.parse(base);
    expect(lit.look).toBe('lit');
    expect(lit.retro).toBeUndefined();
    expect((figureParams(lit, []).render as { pixel: number }).pixel).toBe(RENDER.pixel);
    const retro = characterSchema.parse({ ...base, look: 'comic', retro: {}, uniform: { style: 'pulp', department: '#d4a537', cape: '#5c0f1f' } });
    expect(retro.look).toBe('comic');
    expect(retro.retro).toEqual({ colours: 24, pixel: 2 });
    expect((figureParams(retro, []).render as { pixel: number }).pixel).toBe(2);
    expect(characterSchema.safeParse({ ...base, look: 'oil' }).success).toBe(false);
  });

  it('a retro palette stands for the opaque pixels only, and the dither keeps to it with a hard edge', () => {
    const img = blank(8, 8);
    for (let i = 0; i < 64; i++) {
      const v = i < 32 ? 40 : 200;
      img.data.set([v, v, 255 - v, i % 8 === 0 ? 0 : i % 8 === 1 ? 100 : 255], i * 4);
    }
    const pal = paletteOf([img], 2);
    expect(pal).toHaveLength(2);
    expect(pal.map(p => p[0]).sort((a, b) => a - b)).toEqual([40, 200]);
    const out = dither(img, pal);
    for (let i = 0; i < 64; i++) {
      const a = out.data[i * 4 + 3];
      expect(a).toBe(i % 8 < 2 ? 0 : 255);
      if (a) expect(pal.some(p => p[0] === out.data[i * 4] && p[2] === out.data[i * 4 + 2])).toBe(true);
    }
    expect(finishOf(characterSchema.parse(base), '/nowhere', [], () => new Uint8Array())).toBeUndefined();
  });

  it('an afu one is drawn at the scene\'s own pixels, unless a retro finish says otherwise', () => {
    const afu = characterSchema.parse({ ...base, look: 'afu' });
    expect(afu.look).toBe('afu');
    expect(AFU.pixel).toBe(RENDER.scale);
    expect((figureParams(afu, []).render as { pixel: number }).pixel).toBe(AFU.pixel);
    const both = characterSchema.parse({ ...base, look: 'afu', retro: { pixel: 3 } });
    expect((figureParams(both, []).render as { pixel: number }).pixel).toBe(3);
  });

  it('the afu tone lifts black to charcoal with a grain that stays put, and keeps the alpha', () => {
    const img = blank(16, 16);
    for (let i = 0; i < 256; i++) img.data.set([0, 0, 0, i < 16 ? 0 : 255], i * 4);
    const a = afuTone(img), b = afuTone(img);
    expect(a.data).toEqual(b.data);
    const greys = new Set<number>();
    for (let i = 16; i < 256; i++) {
      expect(a.data[i * 4]).toBeGreaterThanOrEqual(AFU.lift - AFU.grain / 2 - 1);
      expect(a.data[i * 4]).toBeLessThanOrEqual(AFU.lift + AFU.grain / 2 + 1);
      greys.add(a.data[i * 4]!);
    }
    expect(greys.size).toBeGreaterThan(4);
    for (let i = 0; i < 256; i++) expect(a.data[i * 4 + 3]).toBe(i < 16 ? 0 : 255);
  });

  it('the afu finish diffuses each frame into its palette with a hard edge', () => {
    const img = blank(16, 4);
    for (let i = 0; i < 64; i++) {
      const v = Math.round(((i % 16) / 15) * 255);
      img.data.set([v, v, v, i % 16 === 0 ? 0 : i % 16 === 1 ? 100 : 255], i * 4);
    }
    const pal: [number, number, number][] = [[0, 0, 0], [255, 255, 255]];
    const out = diffuse(img, pal);
    let white = 0;
    for (let i = 0; i < 64; i++) {
      const al = out.data[i * 4 + 3];
      expect(al).toBe(i % 16 < 2 ? 0 : 255);
      if (al) {
        expect([0, 255]).toContain(out.data[i * 4]);
        if (out.data[i * 4] === 255) white++;
      }
    }
    // (a ramp from dark to light becomes a mix of the two colours in proportion, not a hard split)
    expect(white).toBeGreaterThan(20);
    expect(white).toBeLessThan(40);
  });

  it('an afu card is toned and diffused from its frames, and a retro finish wins over it', () => {
    const frames = join(dir, 'frames');
    mkdirSync(frames);
    const small = resize(figure(), RENDER.cell[0] / AFU.pixel, RENDER.cell[1] / AFU.pixel);
    writeFileSync(join(frames, '24_0.png'), encodePng(small));
    const read = (p: string) => new Uint8Array(readFileSync(p));
    const afu = characterSchema.parse({ ...base, look: 'afu' });
    const fin = finishOf(afu, frames, [{ anim: 24, action: 'stand', clock: 0, frames: 1, delays: [1000], loop: true }], read);
    expect(fin?.diffuse).toBe(true);
    expect(fin!.palette.length).toBeLessThanOrEqual(AFU.colours);
    const f = frameReader(frames, read, fin)(24, 0);
    expect([f.width, f.height]).toEqual(RENDER.cell);
    for (let i = 3; i < f.data.length; i += 4) expect([0, 255]).toContain(f.data[i]);
    const retro = characterSchema.parse({ ...base, look: 'afu', retro: {} });
    expect(finishOf(retro, frames, [{ anim: 24, action: 'stand', clock: 0, frames: 1, delays: [1000], loop: true }], read)?.diffuse).toBe(false);
  });
});

describe('a crew card\'s A Final Unity animations', () => {
  const jobs = animJobs();
  const by = (anim: number) => jobs.find(j => j.anim === anim)!;

  it('numbers them as the engine plays them, each once', () => {
    expect([CREW_FALL, CREW_DOWN, CREW_GET_UP, CREW_END, FIRE, CREW_POSE, CREW_RUN, CREW_SLUMP, CREW_THROWN]).toEqual([ENGINE_FALL, ENGINE_DOWN, ENGINE_GET_UP, ENGINE_END, FIRE_PHASER, ENGINE_POSE, ENGINE_RUN, ENGINE_SLUMP, ENGINE_THROWN]);
    for (let i = 0; i < 6; i++) for (const base of [CREW_SLUMP, CREW_THROWN]) expect(by(base + i)).toMatchObject({ clock: i * 2, loop: false, next: CREW_DOWN.back });
    expect(new Set(jobs.map(j => j.anim)).size).toBe(jobs.length);
    for (const j of jobs) if (j.next !== undefined) expect(jobs.some(k => k.anim === j.next)).toBe(true);
  });

  it('lowers the phaser after each shot and stands facing the way it fired', () => {
    for (let clock = 0; clock < 12; clock++) {
      expect(by(FIRE + clock).next).toBe(LOWER + clock);
      expect(by(LOWER + clock)).toMatchObject({ action: 'lower', clock, loop: false, next: STILL_ANIM - 3 + Math.floor(clock / 2) });
    }
  });

  it('rolls a stand into its fidget after a while, and back', () => {
    for (let i = 0; i < 6; i++) {
      expect(by(STILL_ANIM - 3 + i)).toMatchObject({ action: 'stand', loop: false, delays: [FIDGET_WAIT], next: FIDGET + i });
      expect(by(FIDGET + i)).toMatchObject({ action: 'fidget', clock: i * 2, loop: false, next: STILL_ANIM - 3 + i });
    }
  });

  it('turns to a side in conversation and back to the front at a line\'s end, and turns round from facing away', () => {
    expect(by(TURN.right)).toMatchObject({ action: 'turn', clock: 6, toClock: 4, next: 0x24 });
    expect(by(TURN.left)).toMatchObject({ action: 'turn', clock: 6, toClock: 8, next: 0x2e });
    expect(by(CREW_END.right)).toMatchObject({ action: 'turn', clock: 4, toClock: 6, next: STILL_ANIM });
    expect(by(CREW_END.left)).toMatchObject({ action: 'turn', clock: 8, toClock: 6, next: STILL_ANIM });
    // (by its left the clock runs back through 9; by its right, forward through 3)
    expect(by(TURN_ROUND.left)).toMatchObject({ clock: 0, toClock: -6, next: STILL_ANIM });
    expect(by(TURN_ROUND.right)).toMatchObject({ clock: 0, toClock: 6, next: STILL_ANIM });
    const params = figureParams(characterSchema.parse({ id: 'x', name: 'X', height: 1.8, skin: '#999999', human: { gender: 1 }, uniform: { department: '#ff0000' } }), [by(TURN_ROUND.left), by(FIRE)]);
    expect((params.jobs as { toClock?: number }[]).map(j => j.toClock)).toEqual([-6, undefined]);
  });

  it('gets up from its back into the front stand and from its front into the stand facing away', () => {
    expect(by(CREW_GET_UP.back)).toMatchObject({ action: 'getup', clock: 6, loop: false, next: STILL_ANIM });
    expect(by(CREW_GET_UP.front)).toMatchObject({ action: 'getup', clock: 0, loop: false, next: STILL_ANIM - 3 });
    expect(by(CREW_GET_UP.back).frames).toBe(by(CREW_FALL).frames);
  });
});

describe('a crew card\'s scene actions and run', () => {
  const jobs = animJobs();
  const by = (anim: number) => jobs.find(j => j.anim === anim)!;
  const stand = (i: number) => STILL_ANIM - 3 + i;

  it('has each action from every stand, going on into that stand, or kneeling or seated until it gets up', () => {
    for (let i = 0; i < 6; i++) {
      for (const a of ['scan', 'reach', 'hail', 'stagger', 'point', 'pickup', 'treat', 'block'] as const) expect(by(CREW_POSE[a] + i)).toMatchObject({ action: a, clock: i * 2, loop: false, next: stand(i) });
      expect(by(CREW_POSE.kneel + i).next).toBe(CREW_POSE.kneeling + i);
      expect(by(CREW_POSE.kneeling + i)).toMatchObject({ action: 'kneeling', loop: true });
      expect(by(CREW_POSE.rise + i).next).toBe(stand(i));
      expect(by(CREW_POSE.sit + i).next).toBe(CREW_POSE.seated + i);
      expect(by(CREW_POSE.seated + i)).toMatchObject({ action: 'seated', loop: true });
      expect(by(CREW_POSE.situp + i).next).toBe(stand(i));
    }
  });

  it('carries the hand the render measured into the card, for the engine to draw a held item at', () => {
    const entry = cardEntry([by(CREW_POSE.reach), by(CREW_POSE.pickup)], '.');
    const track = [null, [0.6, 0.45], [0.62, 0.44], [0.62, 0.44], [0.6, 0.46], null] as ([number, number] | null)[];
    const out = withHands(entry, { [CREW_POSE.reach]: track, [CREW_POSE.pickup]: [[0.5, 0.9]] });
    expect(out.anims[String(CREW_POSE.reach)]!.hand).toEqual(track);
    // (a track that doesn't match the animation's frames is left out)
    expect(out.anims[String(CREW_POSE.pickup)]!.hand).toBeUndefined();
    expect(entry.anims[String(CREW_POSE.reach)]!.hand).toBeUndefined();
  });

  it('runs in each direction, its frames paced by the figure\'s stride at the hurrying speed', () => {
    for (let clock = 0; clock < 12; clock++) expect(by(CREW_RUN + clock)).toMatchObject({ action: 'run', clock, loop: true });
    const paced = withStride(jobs, 1.6, 2.5);
    const run = paced.find(j => j.anim === CREW_RUN)!;
    expect(run.delays.reduce((a, b) => a + b, 0)).toBeCloseTo((2.5 / RUN_SPEED) * 1000, -1);
    expect(paced.find(j => j.anim === 0)!.delays.reduce((a, b) => a + b, 0)).toBeCloseTo((1.6 / WALK_SPEED) * 1000, -1);
  });
});

describe('a crew card put down', () => {
  it('falls from each stand, onto its back facing the camera\'s side or its front facing away, and goes on lying', () => {
    // (engine/src/view/actors.ts CREW_FALL)
    expect(CREW_FALL).toBe(0x100);
    const jobs = animJobs();
    const falls = jobs.filter(j => j.action === 'fall');
    expect(falls.map(j => [j.anim, j.clock])).toEqual([0, 1, 2, 3, 4, 5].map(i => [CREW_FALL + i, i * 2]));
    expect(falls.map(j => j.next)).toEqual([CREW_DOWN.front, CREW_DOWN.front, CREW_DOWN.back, CREW_DOWN.back, CREW_DOWN.back, CREW_DOWN.front]);
    expect(falls.every(j => !j.loop && j.delays.length === j.frames)).toBe(true);
    const down = (a: number) => jobs.find(j => j.anim === a)!;
    expect(down(CREW_DOWN.back)).toMatchObject({ action: 'down', clock: 6, loop: true });
    expect(down(CREW_DOWN.front)).toMatchObject({ action: 'down', clock: 0, loop: true });
    expect([0, 2, 3, 9, 10, 15].map(fallsBack)).toEqual([false, false, true, true, false, true]);
  });
});

describe('an enemy', () => {
  const drone = { id: 'drone', name: 'Drone', height: 1.8, skin: '#999999', enemy: { clock: 7 }, human: { gender: 1 }, uniform: { style: 'borg', department: '#ff0000' } } as unknown as Character;

  it("has a layer's animations, all facing its clock, each ending where the scene expects", () => {
    const jobs = jobsFor(drone);
    expect(jobs).toEqual(enemyJobs(7));
    expect(jobs.map(j => j.anim).sort((a, b) => a - b)).toEqual(Object.values(ENEMY_ANIM).sort((a, b) => a - b));
    expect(jobs.every(j => j.clock === 7 && j.delays.length === j.frames)).toBe(true);
    const by = (a: number) => jobs.find(j => j.anim === a)!;
    expect(by(ENEMY_ANIM.fall).next).toBe(ENEMY_ANIM.down);
    for (const a of [ENEMY_ANIM.awaken, ENEMY_ANIM.fire, ENEMY_ANIM.shield]) expect(by(a).next).toBe(ENEMY_ANIM.idle);
    expect(by(ENEMY_ANIM.idle).loop && by(ENEMY_ANIM.down).loop).toBe(true);
  });

  it('that turns also has every facing and a walk, its own clock keeping its numbers, each ending on the idle it faces', () => {
    const jobs = jobsFor({ ...drone, enemy: { clock: 7, weapon: 'arm', turns: true } } as Character);
    expect(jobs.slice(0, 8)).toEqual(enemyJobs(7));
    const anims = jobs.map(j => j.anim);
    expect(new Set(anims).size).toBe(anims.length);
    const by = (a: number) => jobs.find(j => j.anim === a)!;
    expect(Array.from({ length: 12 }, (_, c) => by(ENEMY_TURNS.walk + c))).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'walk', loop: true })]));
    expect(jobs.filter(j => j.action === 'walk').map(j => j.clock)).toEqual([...Array(12).keys()]);
    for (let i = 0; i < 6; i++) {
      expect(by(ENEMY_TURNS.stand + i)).toMatchObject({ action: 'stand', clock: i * 2, next: ENEMY_TURNS.idle + i });
      expect(by(ENEMY_TURNS.fall + i)).toMatchObject({ clock: i * 2, next: ENEMY_TURNS.down + i });
      for (const k of ['awaken', 'shield'] as const) expect(by(ENEMY_TURNS[k] + i).next).toBe(ENEMY_TURNS.idle + i);
    }
    expect(by(ENEMY_TURNS.fire + 5)).toMatchObject({ action: 'drone_fire', clock: 5, next: ENEMY_TURNS.idle + 2 });
    expect(by(ENEMY_TURNS.strike + 11)).toMatchObject({ action: 'strike', clock: 11, next: ENEMY_TURNS.idle + 5 });
    expect(jobs.every(j => j.delays.length === j.frames)).toBe(true);
    // (a blade has no shot, in any facing)
    expect(enemyJobs(4, undefined, 'blade', true).some(j => j.anim >= ENEMY_TURNS.fire && j.anim < ENEMY_TURNS.strike)).toBe(false);
  });

  it("cuts its still from its idle, a crew card's from the front stand", () => {
    expect(stillAnim(enemyJobs(6))).toBe(ENEMY_ANIM.idle);
    expect(stillAnim(animJobs())).toBe(STILL_ANIM);
  });

  it('is a character like any other: the schema takes the borg style and the enemy block', () => {
    writeFileSync(join(dir, 'd.yaml'), 'id: d\nname: D\nheight: 1.8\nskin: "#999999"\nenemy: { clock: 6 }\nhuman: { gender: 1 }\nuniform: { style: borg, department: "#ff2a1a" }\n');
    const [d] = loadCast(dir);
    expect(d!.enemy).toEqual({ clock: 6, weapon: 'arm', turns: false });
    expect(d!.uniform).toMatchObject({ style: 'borg', pips: 0 });
  });
});

describe('the sets', () => {
  it('loadAll adds the subfolders\' characters to the example crew, which stays art/characters/*.yaml', () => {
    const base = 'name: A\nheight: 1.8\nskin: "#aa8866"\nhuman: { gender: 0.5 }\nuniform: { department: "#111111" }\n';
    writeFileSync(join(dir, 'a.yaml'), `id: a\n${base}`);
    mkdirSync(join(dir, 'team'));
    writeFileSync(join(dir, 'team', 'b.yaml'), `id: b\n${base}`);
    expect(loadCast(dir).map(c => c.id)).toEqual(['a']);
    expect(loadAll(dir).map(c => c.id)).toEqual(['a', 'b']);
    writeFileSync(join(dir, 'team', 'c.yaml'), `id: a\n${base}`);
    expect(() => loadAll(dir)).toThrow(/id a is already another character's/);
  });

  it('the repo has the Hazard Team example set beside the example crew', () => {
    const all = loadAll(fileURLToPath(CAST_DIR)).map(c => c.id);
    expect(all).toEqual(expect.arrayContaining(['captain', 'science', 'security', 'kesh', 'voss', 'okafor', 'drone', 'drone-big']));
    expect(exampleCrew().map(c => c.id)).toEqual(['captain', 'science', 'security']);
  });
});

describe('the muzzles', () => {
  it("are the measured emitter in the scene's pixels, one per direction, with a stand-in where a render has none", () => {
    const rows = muzzleTable({ muzzles: { [String(FIRE + 3)]: [148, 266, 2], [String(FIRE + 9)]: [-148.6, 266, 2] } });
    expect(rows).toHaveLength(12);
    expect(rows[3]).toEqual([74, 133, 2]);
    expect(rows[9]).toEqual([-74, 133, 2]);
    expect(rows[0]).toEqual([0, Math.round(RENDER.cell[1] * 0.55 / RENDER.scale), 2]);
  });
});

describe('the animations', () => {
  it("are the engine's: a walk in 12 directions, a stand in 6, and talk and idle front, right and left", () => {
    const jobs = animJobs();
    const by = (action: string) => jobs.filter(j => j.action === action).map(j => j.anim);
    // (engine/src/view/actors.ts: WALK 0 + clock, STOP_WALKING 24 + clock / 2, TALK 0x1e 0x25 0x2f, IDLE 0x20 0x24 0x2e)
    expect(by('walk')).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(by('stand')).toEqual([24, 25, 26, 27, 28, 29]);
    expect(by('talk')).toEqual([0x1e, 0x25, 0x2f]);
    expect(by('idle')).toEqual([0x20, 0x24, 0x2e]);
    // (FIRE_PHASER + direction: the beam leaves on the frame the muzzle table names)
    expect(by('fire')).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(jobs.filter(j => j.action === 'fire').every(j => j.anim === FIRE + j.clock && !j.loop)).toBe(true);
    expect(jobs.find(j => j.anim === 27)?.clock).toBe(6);
    expect(STILL_ANIM).toBe(27);
    for (const j of jobs) expect(j.delays).toHaveLength(j.frames);
    expect(new Set(jobs.map(j => j.anim)).size).toBe(jobs.length);
  });

  it("play each motion-capture loop at the clip's own pace", () => {
    const m = loadMotion();
    const jobs = animJobs(m);
    const loopMs = (action: string) => { const j = jobs.find(x => x.action === action)!; return j.delays.reduce((a, b) => a + b, 0); };
    // (120 clip frames a second: a frame of the card lasts length / 120 / frames)
    expect(loopDelays(240, 8)).toEqual(Array(8).fill(250));
    for (const action of ['walk', 'idle', 'talk'] as const) expect(Math.abs(loopMs(action) - (m.clips[action].length / 120) * 1000)).toBeLessThan(jobs.find(j => j.action === action)!.frames);
    expect(enemyJobs(6, m).find(j => j.action === 'idle')?.delays).toEqual(jobs.find(j => j.action === 'idle')?.delays);
  });

  it("time a walk by the figure's stride, so its feet keep pace with the engine's walking speed", () => {
    const jobs = withStride(animJobs(), 1.8);
    // (1.8 m at 2 m/s is 0.9 s: eight frames of 113 ms)
    expect(WALK_SPEED).toBe(2);
    expect(jobs.filter(j => j.action === 'walk').every(j => j.delays.every(d => d === 113))).toBe(true);
    expect(jobs.find(j => j.action === 'idle')).toEqual(animJobs().find(j => j.action === 'idle'));
    expect(withStride(animJobs(), undefined)).toEqual(animJobs());
  });

  it('gives each walk and run the stride its delays are paced by', () => {
    const jobs = withStride(animJobs(), 1.8, 2.5);
    expect(jobs.filter(j => j.action === 'walk').every(j => j.stride === 1.8)).toBe(true);
    expect(jobs.filter(j => j.action === 'rifle_walk').every(j => j.stride === 1.8)).toBe(true);
    expect(jobs.filter(j => j.action === 'run').every(j => j.stride === 2.5)).toBe(true);
    const others = jobs.filter(j => !['walk', 'rifle_walk', 'run'].includes(j.action));
    expect(others.length).toBeGreaterThan(0);
    expect(others.every(j => j.stride === undefined)).toBe(true);
    const runs = withStride(animJobs(), 1.8).filter(j => j.action === 'run');
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every(j => j.stride === undefined)).toBe(true);
  });

  it('motion.yaml names a loop in a pinned clip for the walk, the idle, the talk and the run', () => {
    const m = loadMotion();
    expect(Object.keys(m.clips).sort()).toEqual(['idle', 'run', 'talk', 'walk']);
    expect(() => motionSchema.parse({ ...m, clips: { ...m.clips, walk: { ...m.clips.walk, sha256: 'x' } } })).toThrow();
  });

  it("figure.py's params carry the look, the framing and every job", () => {
    const [c] = loadCast(fileURLToPath(CAST_DIR));
    const p = figureParams(c!) as { character: unknown; render: { cell: number[] }; jobs: { anim: number }[] };
    expect(p.character).toBe(c);
    expect(p.render.cell).toEqual(RENDER.cell);
    // (and the portrait, after the animations)
    expect(p.jobs.map(j => j.anim)).toEqual([...animJobs().map(j => j.anim), PORTRAIT_ANIM]);
    expect((p.jobs as { anim: number; muzzleFrame?: number }[]).filter(j => j.muzzleFrame !== undefined).map(j => j.anim)).toEqual(animJobs().filter(j => j.action === 'fire' || j.action === 'rifle_fire').map(j => j.anim));
    const args = blenderArgs('/out', p);
    // (the motion capture, when its clips are downloaded; hand-made poses without it)
    const m = loadMotion();
    expect(figureParams(c!, undefined, m, '/nowhere')).not.toHaveProperty('motion');
    expect(motionReady(m, '/mocap', p_ => p_.startsWith('/mocap/'))).toBe(true);
    expect(motionParams(m, '/mocap')).toEqual({ dir: '/mocap', walk: { clip: m.clips.walk.clip, start: m.clips.walk.start, length: m.clips.walk.length }, idle: expect.any(Object), talk: expect.any(Object), run: expect.any(Object) });
    // (no --factory-startup: it would leave the MPFB extension unloaded)
    expect(args.slice(0, 4)).toEqual(['-b', '-noaudio', '--python-exit-code', '1']);
    expect(args[args.indexOf('--out') + 1]).toBe('/out');
    expect(args[args.indexOf('-P') + 1]).toMatch(/art\/blender\/character\/figure\.py$/);
  });
});

describe('packing', () => {
  it('strip and cells are inverses, wrapping into rows', () => {
    const frames = [figure([1, 0, 0]), figure([2, 0, 0]), figure([3, 0, 0])];
    const s = strip(frames, 2);
    expect([s.width, s.height]).toEqual([RENDER.cell[0] * 2, RENDER.cell[1] * 2]);
    expect(cells(s, RENDER.cell, 3).map(f => px(f, MID, 100)[0])).toEqual([1, 2, 3]);
  });

  it('the shadow is a checkerboard under the feet, never over the figure', () => {
    const f = withShadow(figure(), [0.5, RENDER.feet]);
    const feetY = Math.round(RENDER.cell[1] * RENDER.feet);
    // (beside the feet, on the floor: every other 2-pixel block is black, the rest clear; the figure keeps its colour)
    const x0 = MID - 28;
    const row = [x0, x0 + 2, x0 + 4, x0 + 6].map(x => px(f, x, feetY));
    expect(row.map(p => p[3])).toEqual([255, 0, 255, 0].map(a => (Math.floor(x0 / 2) + Math.floor(feetY / 2)) % 2 === 0 ? a : 255 - a));
    expect(row.filter(p => p[3] === 255).every(p => p[0] === 0 && p[1] === 0 && p[2] === 0)).toBe(true);
    expect(px(f, MID, 100)).toEqual([200, 30, 40, 255]);
    expect(px(f, 10, 10)[3]).toBe(0);
    // (as wide as the figure is tall makes it, not the cell: 32 pixels either side at the cell's 400, so none 40 out)
    expect(px(f, MID - 40, feetY)[3]).toBe(0);
    // (outside the ellipse: nothing)
    expect(px(footShadow(100, 50, 50, 25, 40, 10), 5, 25)[3]).toBe(0);
  });

  it('enlarge doubles each pixel into a block', () => {
    const one = blank(2, 1);
    one.data.set([9, 9, 9, 255], 4);
    const two = enlarge(one, 2);
    expect([two.width, two.height]).toEqual([4, 2]);
    expect([0, 1, 2, 3].map(x => px(two, x, 1)[0])).toEqual([0, 0, 9, 9]);
  });

  it('a restyled strip keeps the render\'s silhouette, at any size', () => {
    const shape = figure();
    const styled = resize(figure([10, 200, 10]), 100, 180);
    const cut = withAlphaOf(resize(styled, shape.width, shape.height), shape);
    expect(px(cut, 10, 10)[3]).toBe(0);
    expect(px(cut, MID, 100)[3]).toBe(255);
    expect(px(cut, MID, 100)[1]).toBeGreaterThan(150);
  });

  it('packCard makes a strip for every animation and a still from the front stand; restyled strips take their colours', () => {
    const jobs = animJobs().filter(j => [3, 27, 30].includes(j.anim));
    const frame = () => figure();
    const plain = packCard(frame, jobs);
    expect([...plain.strips.keys()]).toEqual([3, 27, 30]);
    expect(plain.strips.get(3)!.width).toBe(RENDER.cell[0] * 8);
    expect([plain.still.width, plain.still.height]).toEqual(RENDER.cell);
    const styled = packCard(frame, jobs, new Map([[30, resize(strip(Array(10).fill(figure([10, 200, 10])), 10), 1000, 200)]]));
    expect(px(styled.strips.get(30)!, MID, 100).slice(0, 3)).toEqual([10, 200, 10]);
    expect(px(styled.strips.get(3)!, MID, 100).slice(0, 3)).toEqual([200, 30, 40]);
    // (ComfyUI is given each strip on grey)
    expect(px(comfyInputs(frame, jobs).get(3)!, 5, 5)).toEqual([128, 128, 128, 255]);
  });

  it('reads the anim from a restyled file name', () => {
    expect(styledAnim('30.png')).toBe(30);
    expect(styledAnim('captain_37_00001_.png')).toBe(37);
    expect(styledAnim('ComfyUI_captain_3_00002_.png')).toBe(3);
    expect(styledAnim('notes.txt')).toBeUndefined();
  });
});

describe('the card in a game', () => {
  it("cardEntry is what the engine's presentation.yaml accepts, a cell at the 1280x960 pictures' scale", () => {
    const entry = rebase(cardEntry(animJobs(), '.'), 'art/cards/captain');
    const p = parsePresentation(withCards('{}\n', { captain: entry }));
    const card = p.art.cards.captain!;
    expect(card.image).toBe('art/cards/captain/still.webp');
    expect(card.pixelHeight).toBe(RENDER.cell[1] / RENDER.scale);
    expect(Object.keys(card.anims)).toHaveLength(animJobs().length);
    expect(card.anims['3']).toMatchObject({ image: 'art/cards/captain/3.webp', frames: 8, scale: 2, cell: RENDER.cell, anchor: [0.5, RENDER.feet], loop: true });
  });

  it("writes a walk's stride into the card, which the engine's presentation.yaml accepts", () => {
    const entry = rebase(cardEntry(withStride(animJobs(), 1.8), '.'), 'art/cards/captain');
    expect(entry.anims['0']!.stride).toBe(1.8);
    expect('stride' in entry.anims[String(STILL_ANIM)]!).toBe(false);
    expect(parsePresentation(withCards('{}\n', { captain: entry })).art.cards.captain!.anims!['0']!.stride).toBe(1.8);
  });

  it('withCards keeps the rest of presentation.yaml and its comments, and writes block YAML into a new game\'s {}', () => {
    const entry = cardEntry(animJobs().slice(0, 1), 'art/cards/x');
    const fresh = withCards('{}\n', { x: entry });
    expect(fresh.startsWith('art:\n  cards:\n    x:\n')).toBe(true);
    expect(fresh).toContain(`cell: [ ${RENDER.cell[0]}, ${RENDER.cell[1]} ]`);
    const kept = withCards('# the look\nart:\n  rooms: {}\n  cards:\n    other: { image: a.webp }\n', { x: entry });
    expect(kept).toContain('# the look');
    expect(kept).toContain('other: { image: a.webp }');
    expect(parsePresentation(kept).art.cards.x?.image).toBe('art/cards/x/still.webp');
  });

  it('applyCast copies the rendered cards in and writes their entries; with a card missing it writes nothing', () => {
    const renders = join(dir, 'renders');
    const card = join(renders, 'captain', 'card');
    mkdirSync(card, { recursive: true });
    writeFileSync(join(card, 'card.json'), JSON.stringify(cardEntry(animJobs().slice(0, 1), '.')));
    writeFileSync(join(card, '0.webp'), 'w0');
    writeFileSync(join(card, 'still.webp'), 'ws');
    const game = join(dir, 'game');
    mkdirSync(game);
    writeFileSync(join(game, 'presentation.yaml'), '{}\n');
    expect(haveCards(renders, ['captain'])).toBe(true);
    expect(() => applyCast(game, { captain: 'captain', officer: 'science' }, renders)).toThrow(/no rendered card for science/);
    expect(existsSync(join(game, 'art'))).toBe(false);
    expect(applyCast(game, { lead: 'captain' }, renders)).toEqual(['art/cards/lead/0.webp', 'art/cards/lead/still.webp', 'presentation.yaml']);
    expect(readFileSync(join(game, 'art/cards/lead/0.webp'), 'utf8')).toBe('w0');
    expect(parsePresentation(readFileSync(join(game, 'presentation.yaml'), 'utf8')).art.cards.lead?.anims['0']?.image).toBe('art/cards/lead/0.webp');
  });
});

describe('setup', () => {
  it('fetchPinned downloads once into the cache and refuses a file whose sha256 is not the pinned one', async () => {
    const { fetchPinned, sha256 } = await import('./setup');
    const bytes = new TextEncoder().encode('asset pack');
    let gets = 0;
    const get = async () => { gets++; return bytes; };
    const pin = { file: 'pack.zip', url: 'https://example.invalid/pack.zip', sha256: sha256(bytes), licence: 'CC0-1.0' };
    expect(await fetchPinned(pin, dir, get)).toBe(join(dir, 'pack.zip'));
    await fetchPinned(pin, dir, get);
    expect(gets).toBe(1);
    await expect(fetchPinned({ ...pin, sha256: '0'.repeat(64) }, dir, get)).rejects.toThrow(/is not the pinned/);
  });

  it("pins each motion-capture clip once, at the repository's path for it", async () => {
    const { mocapPins } = await import('./setup');
    const m = loadMotion();
    const pins = mocapPins({ ...m, clips: { ...m.clips, idle: { ...m.clips.idle, clip: m.clips.walk.clip, sha256: m.clips.walk.sha256 } } });
    // (four loops in three clips)
    expect(pins).toHaveLength(3);
    expect(mocapPins(m).find(p => p.file === '07_12.bvh')?.url).toBe(`${m.source}/007/07_12.bvh`);
  });
});
