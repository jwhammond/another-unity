// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment happy-dom
import { type Material, type Mesh, Raycaster, type Sprite, Texture, type Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ACTOR_HEIGHT, ActorView, CREW_END, CREW_FALL, CREW_GET_UP, CREW_POSE, CREW_RUN, CREW_SLUMP, CREW_THROWN, CardPlayer, animFor, clockDirection, strideFrame } from './actors';
import { animFxSchema } from '../content/schema';
import type { CardAnim } from './art';
import { frontState, frontTexture } from './front';

const card = (frames = 1) => ({
  texture: new Texture({ width: 100 * frames, height: 200 } as unknown as HTMLImageElement),
  frames,
  anchor: [0.5, 1] as [number, number],
});

describe('ActorView.setCard', () => {
  it("anchors the sprite's bottom centre on the floor and keeps the capsule pickable; null restores it", () => {
    const a = new ActorView('picard', 0xffffff, null);
    a.place({ x: 2, z: 3 });
    a.setCard(card(2));
    const sprite = a.card!;
    expect(sprite.center.toArray()).toEqual([0.5, 0]);
    expect(sprite.position.toArray()).toEqual([0, 0, 0]);
    expect(sprite.scale.y).toBe(ACTOR_HEIGHT);
    // (a frame is a half of the image: 100 x 200, so half as wide as tall)
    expect(sprite.scale.x).toBeCloseTo(ACTOR_HEIGHT / 2);
    expect(sprite.material.map!.repeat.toArray()).toEqual([0.5, 1]);
    // (the capsule draws nothing, but a ray still hits it)
    expect(a.body.material.visible).toBe(false);
    a.group.updateMatrixWorld(true);
    const ray = new Raycaster(new Vector3(2, 0.9, 10), new Vector3(0, 0, -1));
    expect(ray.intersectObject(a.body).length).toBeGreaterThan(0);
    a.setCard(null);
    expect(a.card).toBeNull();
    expect(a.group.children).toEqual([a.body]);
    expect(a.body.material.visible).toBe(true);
  });

  it('follows the capsule: opacity and highlight, and lying down about its middle', () => {
    const a = new ActorView('picard', 0xffffff, null);
    a.setCard(card());
    a.setOpacity(0.4);
    expect(a.card!.material.opacity).toBe(0.4);
    a.setHighlight(true);
    expect(a.card!.material.color.getHex()).not.toBe(0xffffff);
    a.setDown(true);
    expect(a.card!.material.rotation).toBeCloseTo(Math.PI / 2);
    expect(a.card!.center.toArray()).toEqual([0.5, 0.5]);
    a.setDown(false);
    expect(a.card!.material.rotation).toBe(0);
    expect(a.card!.center.toArray()).toEqual([0.5, 0]);
    expect(a.card!.position.y).toBe(0);
  });
});

const anim = (frames: number, over: Partial<CardAnim> = {}): CardAnim => ({
  url: 'a.webp', frames, cell: [200, 600], anchor: [0.5, 0.9], delays: Array.from({ length: frames }, () => 100), loop: true, ...over,
});

describe('clockDirection', () => {
  it('maps up to 0, right to 3, down to 6, left to 9', () => {
    expect(clockDirection(0, 1)).toBe(0);
    expect(clockDirection(1, 0)).toBe(3);
    expect(clockDirection(0, -1)).toBe(6);
    expect(clockDirection(-1, 0)).toBe(9);
    // (the diagonals, and 30 degree steps in pixels: NDC is 640 by 480)
    expect(clockDirection(0.5, 1)).toBe(1);
    expect(clockDirection(-0.5, -1)).toBe(7);
    expect(clockDirection(-0.001, 1)).toBe(0);
    expect(clockDirection(-0.5, 1)).toBe(11);
  });
});

describe('CardPlayer', () => {
  /** Walks 0-11 (each its own 4 frames of 100 ms), stands 24-29 (2 frames, falling into 40), and 40 (a loop). */
  const walks: Record<number, CardAnim> = {};
  for (let d = 0; d < 12; d++) walks[d] = anim(4, { url: `w${d}.webp` });
  const make = (extra: Record<number, CardAnim> = {}) => {
    let now = 0;
    const anims: Record<number, CardAnim> = { ...walks, 24: anim(1, { loop: false, next: 40 }), 25: anim(1, { loop: false, next: 40 }), 26: anim(1, { loop: false, next: 40 }), 27: anim(2, { loop: false, next: 40 }), 28: anim(1, { loop: false, next: 40 }), 29: anim(1, { loop: false, next: 40 }), 40: anim(3), ...extra };
    const player = new CardPlayer({ anims }, () => now);
    return { player, at: (t: number) => { now = t; } };
  };

  it('runs where the card has a run, and walks where it hasn\'t', () => {
    const { player } = make({ [CREW_RUN + 3]: anim(8) });
    player.set({ kind: 'run', dir: 3 });
    expect(player.frame()!.anim).toBe(CREW_RUN + 3);
    player.set({ kind: 'run', dir: 9 });
    expect(player.frame()!.anim).toBe(9);
  });

  it('ends a line spoken to a side with the card\'s own end where it has one, else the original\'s', () => {
    const { player } = make({ 0x21: anim(2), [CREW_END.right]: anim(2, { loop: false, next: 27 }) });
    player.set({ kind: 'end', side: 'right' });
    expect(player.frame()!.anim).toBe(CREW_END.right);
    player.set({ kind: 'end', side: 'left' });
    // (no end-left of its own: the original's index, 0x1b, which is the front stand on this card)
    expect(player.frame()!.anim).toBe(27);
  });

  it("walks through the walk anim's frames on its delays, and stops on the matching stand", () => {
    const { player, at } = make();
    player.set({ kind: 'walk', dir: 3 });
    expect(player.frame()).toMatchObject({ anim: 3, index: 0, uv: [0, 0, 0.25, 1], anchor: [0.5, 0.9], cell: [200, 600] });
    at(150);
    expect(player.frame()).toMatchObject({ anim: 3, index: 1, uv: [0.25, 0, 0.5, 1] });
    at(399);
    expect(player.frame()!.index).toBe(3);
    // (a walk loops)
    at(450);
    expect(player.frame()).toMatchObject({ anim: 3, index: 0 });
    // (stopping: the stand for that direction, from its start)
    player.set({ kind: 'stand', dir: 3 });
    expect(player.frame()).toMatchObject({ anim: 25, index: 0 });
    at(560);
    // (the stand ends and falls into the animation the original jumps to)
    expect(player.frame()).toMatchObject({ anim: 40, index: 0 });
    at(700);
    expect(player.frame()).toMatchObject({ anim: 40, index: 1 });
    // (setting the same state again doesn't restart it)
    player.set({ kind: 'stand', dir: 3 });
    expect(player.frame()).toMatchObject({ anim: 40, index: 1 });
  });

  it('holds an animation on a frame, as the original pauses its sprite while a phaser beam is drawn, and goes on from that frame when it lets go', () => {
    // (a firing animation: six frames of 100 ms that fall into the idle loop 40)
    const { player, at } = make({ 15: anim(6, { loop: false, next: 40 }) });
    expect(player.has(15)).toBe(true);
    expect(player.has(16)).toBe(false);
    expect(player.startOf(15, 3)).toBe(300);
    player.set({ kind: 'anim', index: 15 });
    at(300);
    player.hold(3);
    expect(player.frame()).toMatchObject({ anim: 15, index: 3 });
    // (a second of beam later it is on the same frame)
    at(1300);
    expect(player.frame()).toMatchObject({ anim: 15, index: 3 });
    player.release();
    expect(player.frame()).toMatchObject({ anim: 15, index: 3 });
    at(1450);
    expect(player.frame()).toMatchObject({ anim: 15, index: 4 });
    // (and it ends as it would have, into the animation it jumps to)
    at(1650);
    expect(player.frame()).toMatchObject({ anim: 40, index: 0 });
  });

  it('a strip that wraps into rows gives each cell its place: the first row is the top of the image', () => {
    let now = 0;
    const player = new CardPlayer({ anims: { 5: anim(5, { columns: 2 }) } }, () => now);
    player.set({ kind: 'anim', index: 5 });
    const near = (got: number[], want: number[]) => want.forEach((w, i) => expect(got[i]).toBeCloseTo(w, 9));
    near(player.frame()!.uv, [0, 2 / 3, 0.5, 1]);
    now = 100;
    near(player.frame()!.uv, [0.5, 2 / 3, 1, 1]);
    now = 200;
    near(player.frame()!.uv, [0, 1 / 3, 0.5, 2 / 3]);
    now = 400;
    near(player.frame()!.uv, [0, 0, 0.5, 1 / 3]);
  });

  it('a non-looping animation with nothing after it holds its last frame', () => {
    const { player, at } = make({ 30: anim(3, { loop: false }) });
    player.set({ kind: 'anim', index: 30 });
    at(5000);
    expect(player.frame()).toMatchObject({ anim: 30, index: 2 });
  });

  it('talk and turn pick the side\'s anims; a missing anim falls back to the nearest stand', () => {
    const talk = { front: 0x1e, right: 0x25, left: 0x2f };
    const { player } = make({ [talk.right]: anim(2), [talk.left]: anim(2), [0x29]: anim(2, { loop: false }), [0x2a]: anim(2, { loop: false }), [0x4d]: anim(2, { loop: false }), [0x24]: anim(1) });
    expect(animFor({ kind: 'talk', side: 'front' })).toBe(0x1e);
    expect(animFor({ kind: 'talk', side: 'right' })).toBe(0x25);
    expect(animFor({ kind: 'talk', side: 'left' })).toBe(0x2f);
    expect(animFor({ kind: 'idle', side: 'left' })).toBe(0x2e);
    expect(animFor({ kind: 'end', side: 'left' })).toBe(0x1b);
    expect(animFor({ kind: 'turn', side: 'right' })).toBe(0x29);
    expect(animFor({ kind: 'turn', side: 'left' })).toBe(0x2a);
    expect(animFor({ kind: 'walk', dir: 5 })).toBe(5);
    expect(animFor({ kind: 'stand', dir: 11 })).toBe(29);
    player.set({ kind: 'talk', side: 'right' });
    expect(player.frame()!.anim).toBe(0x25);
    player.set({ kind: 'turn', side: 'left' });
    expect(player.frame()!.anim).toBe(0x2a);
    player.set({ kind: 'end', side: 'front' });
    expect(player.frame()!.anim).toBe(0x4d);
    // (no front talk in this card: the front stand, 27)
    player.set({ kind: 'talk', side: 'front' });
    expect(player.frame()!.anim).toBe(27);
    // (a walk that is missing falls to the stand nearest its direction)
    const walkless = new CardPlayer({ anims: { 24: anim(1), 29: anim(1) } }, () => 0);
    walkless.set({ kind: 'walk', dir: 11 });
    expect(walkless.frame()!.anim).toBe(29);
    walkless.set({ kind: 'walk', dir: 1 });
    expect(walkless.frame()!.anim).toBe(24);
    // (a card without animations has no frame)
    const none = new CardPlayer({}, () => 0);
    none.set({ kind: 'talk', side: 'front' });
    expect(none.frame()).toBeNull();
  });
});

describe('ActorView with an animated card', () => {
  it('sizes the card from its cell at the room\'s pixel size, puts the feet at the animation\'s anchor, and the name tag over its head', () => {
    const a = new ActorView('picard', 0xffffff, null);
    const strips = new Map<number, Texture>();
    const strip = (n: number) => strips.get(n);
    const player = new CardPlayer({ anims: { 27: anim(2, { cell: [200, 680], anchor: [0.5, 0.9] }) } }, () => 0);
    player.set({ kind: 'stand', dir: 6 });
    a.setCard({ ...card(1), pixelHeight: 168, player, strip });
    a.setPixelMetres(0.01);
    // (until the strip loads, the still: pixelHeight tall)
    expect(a.card!.scale.y).toBeCloseTo(1.68);
    strips.set(27, new Texture({ width: 400, height: 680 } as unknown as HTMLImageElement));
    a.updateCard();
    // (a 200x680 cell at 4x is 50x170 original pixels, 0.01 m each)
    expect(a.card!.scale.x).toBeCloseTo(0.5);
    expect(a.card!.scale.y).toBeCloseTo(1.7);
    expect(a.card!.center.x).toBeCloseTo(0.5);
    expect(a.card!.center.y).toBeCloseTo(0.1);
    expect(a.card!.material.map).toBe(strips.get(27));
    expect(strips.get(27)!.repeat.x).toBeCloseTo(0.5);
    // (the top of the card is 0.9 of the cell above the feet)
    expect(a.headHeight()).toBeCloseTo(1.7 * 0.9);
    // (a different pixel size rescales it)
    a.setPixelMetres(0.02);
    expect(a.card!.scale.y).toBeCloseTo(3.4);
  });

  it('put down, a card with the falls plays the one from its stand and goes on lying, upright; up again it stands', () => {
    let now = 0;
    const a = new ActorView('picard', 0xffffff, null);
    const strip = new Texture({ width: 400, height: 400 } as unknown as HTMLImageElement);
    const anims: Record<number, CardAnim> = {
      27: anim(1, { cell: [200, 400] }),
      26: anim(1, { cell: [200, 400] }),
      // (from the stand facing right of the camera, clock 4: onto its back)
      [CREW_FALL + 2]: { ...anim(2, { cell: [200, 400] }), loop: false, delays: [100, 100], next: 0x106 },
      0x106: anim(1, { cell: [200, 400] }),
    };
    const player = new CardPlayer({ anims }, () => now);
    a.lastDir = 4;
    player.set({ kind: 'stand', dir: 4 });
    a.setCard({ ...card(1), player, strip: () => strip });
    a.setDown(true);
    expect(player.frame()!.anim).toBe(CREW_FALL + 2);
    // (it falls in its own frames: no turning on its side)
    expect(a.card!.material.rotation).toBe(0);
    now = 250;
    expect(player.frame()!.anim).toBe(0x106);
    // (still down on the next sync: it goes on lying)
    a.setDown(true);
    expect(player.frame()!.anim).toBe(0x106);
    a.setDown(false);
    expect(player.frame()!.anim).toBe(26);
  });

  it('goes down as the hit says: a stun slumps, a blast throws it back, anything else (or a card without those) falls', () => {
    const strip = new Texture({ width: 400, height: 400 } as unknown as HTMLImageElement);
    const c = { cell: [200, 400] as [number, number] };
    const down = (cause: 'stun' | 'blast' | 'blow' | undefined, withCauses = true) => {
      const anims: Record<number, CardAnim> = { 27: anim(1, c), [CREW_FALL + 3]: { ...anim(2, c), loop: false, next: 0x106 }, 0x106: anim(1, c) };
      if (withCauses) {
        anims[CREW_SLUMP + 3] = { ...anim(2, c), loop: false, next: 0x106 };
        anims[CREW_THROWN + 3] = { ...anim(2, c), loop: false, next: 0x106 };
      }
      const a = new ActorView('picard', 0xffffff, null);
      const player = new CardPlayer({ anims }, () => 0);
      a.lastDir = 6;
      player.set({ kind: 'stand', dir: 6 });
      a.setCard({ ...card(1), player, strip: () => strip });
      a.setDown(true, cause);
      return player.frame()!.anim;
    };
    expect(down('stun')).toBe(CREW_SLUMP + 3);
    expect(down('blast')).toBe(CREW_THROWN + 3);
    expect(down('blow')).toBe(CREW_FALL + 3);
    expect(down(undefined)).toBe(CREW_FALL + 3);
    expect(down('stun', false)).toBe(CREW_FALL + 3);
  });

  it('up again, a card with the get-ups plays the one for how it lies and goes on into the stand it ends facing', () => {
    let now = 0;
    const strip = new Texture({ width: 400, height: 400 } as unknown as HTMLImageElement);
    const anims: Record<number, CardAnim> = {
      24: anim(1, { cell: [200, 400] }),
      27: anim(1, { cell: [200, 400] }),
      26: anim(1, { cell: [200, 400] }),
      [CREW_FALL + 2]: { ...anim(2, { cell: [200, 400] }), loop: false, delays: [100, 100], next: 0x106 },
      [CREW_FALL + 0]: { ...anim(2, { cell: [200, 400] }), loop: false, delays: [100, 100], next: 0x107 },
      0x106: anim(1, { cell: [200, 400] }),
      0x107: anim(1, { cell: [200, 400] }),
      [CREW_GET_UP.back]: { ...anim(3, { cell: [200, 400] }), loop: false, delays: [100, 100, 100], next: 27 },
      [CREW_GET_UP.front]: { ...anim(3, { cell: [200, 400] }), loop: false, delays: [100, 100, 100], next: 24 },
    };
    // (on its back: up facing the camera, into the front stand)
    const a = new ActorView('picard', 0xffffff, null);
    const player = new CardPlayer({ anims }, () => now);
    a.lastDir = 4;
    player.set({ kind: 'stand', dir: 4 });
    a.setCard({ ...card(1), player, strip: () => strip });
    a.setDown(true);
    now = 250;
    expect(player.frame()!.anim).toBe(0x106);
    a.setDown(false);
    expect(player.frame()!.anim).toBe(CREW_GET_UP.back);
    expect(a.lastDir).toBe(6);
    now = 600;
    expect(player.frame()!.anim).toBe(27);
    // (on its front: up facing away)
    now = 0;
    const b = new ActorView('riker', 0xffffff, null);
    const pb = new CardPlayer({ anims }, () => now);
    b.lastDir = 0;
    pb.set({ kind: 'stand', dir: 0 });
    b.setCard({ ...card(1), player: pb, strip: () => strip });
    b.setDown(true);
    b.setDown(false);
    expect(pb.frame()!.anim).toBe(CREW_GET_UP.front);
    expect(b.lastDir).toBe(0);
    now = 1000;
    expect(pb.frame()!.anim).toBe(24);
  });

  it('does what a scene asks from the stand it faces, kneels or sits until asked to stand, and talks as it is', () => {
    let now = 0;
    const strip = new Texture({ width: 400, height: 400 } as unknown as HTMLImageElement);
    const c = { cell: [200, 400] as [number, number] };
    const anims: Record<number, CardAnim> = { 26: anim(1, c), 27: anim(1, c), 0x25: anim(2, c) };
    for (let i = 0; i < 6; i++) {
      anims[CREW_POSE.kneel + i] = { ...anim(2, c), loop: false, delays: [100, 100], next: CREW_POSE.kneeling + i };
      anims[CREW_POSE.kneeling + i] = anim(1, c);
      anims[CREW_POSE.rise + i] = { ...anim(2, c), loop: false, delays: [100, 100], next: 24 + i };
      anims[CREW_POSE.reach + i] = { ...anim(3, c), loop: false, delays: [100, 100, 100], next: 24 + i };
    }
    const a = new ActorView('picard', 0xffffff, null);
    const player = new CardPlayer({ anims }, () => now);
    a.lastDir = 4;
    player.set({ kind: 'stand', dir: 4 });
    a.setCard({ ...card(1), player, strip: () => strip });
    // (facing clock 4: the stand index 2)
    expect(a.act('reach')).toBe(CREW_POSE.reach + 2);
    expect(player.duration(CREW_POSE.reach + 2)).toBe(300);
    now = 150;
    // (asked again, it starts again)
    expect(a.act('reach')).toBe(CREW_POSE.reach + 2);
    expect(player.frame()!.index).toBe(0);
    now = 1000;
    expect(player.playing()).toBe(26);
    expect(a.posture()).toBeNull();
    expect(a.act('stand')).toBeNull();
    expect(a.act('sit')).toBeNull();
    a.act('kneel');
    now = 1500;
    expect(player.playing()).toBe(CREW_POSE.kneeling + 2);
    expect(a.posture()).toBe('kneeling');
    expect(a.act('stand')).toBe(CREW_POSE.rise + 2);
    now = 2000;
    expect(player.playing()).toBe(26);
    expect(a.posture()).toBeNull();
  });

  it('a scene can ask a crew member to do one of the crew actions, and nothing else', () => {
    expect(animFxSchema.safeParse({ crew: 'kneel', wait: true }).success).toBe(true);
    expect(animFxSchema.safeParse({ crew: 'dance' }).success).toBe(false);
  });

  it('one already down when its card comes is shown lying; a card without the falls lies on its side', () => {
    const a = new ActorView('picard', 0xffffff, null);
    const strip = new Texture({ width: 400, height: 400 } as unknown as HTMLImageElement);
    const anims: Record<number, CardAnim> = {
      27: anim(1, { cell: [200, 400] }),
      [CREW_FALL + 3]: { ...anim(2, { cell: [200, 400] }), loop: false, next: 0x106 },
      0x106: anim(1, { cell: [200, 400] }),
    };
    a.setDown(true);
    const player = new CardPlayer({ anims }, () => 0);
    a.setCard({ ...card(1), player, strip: () => strip });
    expect(player.frame()!.anim).toBe(0x106);
    expect(a.card!.material.rotation).toBe(0);
    const b = new ActorView('kirk', 0xffffff, null);
    b.setCard({ ...card(1), player: new CardPlayer({ anims: { 27: anim(1, { cell: [200, 400] }) } }, () => 0), strip: () => strip });
    b.setDown(true);
    expect(b.card!.material.rotation).toBeCloseTo(Math.PI / 2);
  });

  it('an animated card\'s size honours its scale', () => {
    // (the same cell at scale 1, the original set's own pixels (Plan 36), and with none, 4x)
    const sized = (over: Partial<CardAnim>) => {
      const a = new ActorView('picard', 0xffffff, null);
      const strip = new Texture({ width: 400, height: 680 } as unknown as HTMLImageElement);
      const player = new CardPlayer({ anims: { 27: anim(2, { cell: [200, 680], anchor: [0.5, 0.9], ...over }) } }, () => 0);
      player.set({ kind: 'stand', dir: 6 });
      a.setCard({ ...card(1), pixelHeight: 168, player, strip: () => strip });
      a.setPixelMetres(0.01);
      a.updateCard();
      return [a.card!.scale.x, a.card!.scale.y];
    };
    const [w4, h4] = sized({});
    const [w1, h1] = sized({ scale: 1 });
    expect(w1).toBeCloseTo(4 * w4!);
    expect(h1).toBeCloseTo(4 * h4!);
    expect(h4).toBeCloseTo(1.7);
  });
});

describe('ActorView.setFront', () => {
  const front = () => frontTexture({ width: 4, height: 3, rows: new Float32Array(12).fill(300) });

  it('keeps the front test on a new card and its held icon, at the feet\'s row', () => {
    const a = new ActorView('picard', 0xffffff, null);
    const t = front();
    a.setFront(t);
    a.setFootRow(330);
    // (the capsule's look is tested too)
    expect(frontState(a.body)).toEqual({ on: true, row: 330 });
    const strip = new Texture({ width: 400, height: 680 } as unknown as HTMLImageElement);
    const player = new CardPlayer({ anims: { 27: anim(2, { cell: [200, 680], hand: [[0.6, 0.4], [0.6, 0.4]] }) } }, () => 0);
    player.set({ kind: 'stand', dir: 6 });
    a.setCard({ ...card(1), player, strip: () => strip });
    expect(frontState(a.card!)).toEqual({ on: true, row: 330 });
    a.hold(new Texture({ width: 16, height: 16 } as unknown as HTMLImageElement));
    const held = a.group.getObjectByName('held') as Sprite;
    expect(frontState(held)).toEqual({ on: true, row: 330.5 });
    // (the row follows the feet)
    a.setFootRow(340);
    expect(frontState(a.card!)!.row).toBe(340);
    expect(frontState(held)!.row).toBe(340.5);
    expect(frontState(a.body)!.row).toBe(340);
    a.setFront(null);
    expect(frontState(a.body)!.on).toBe(false);
    expect(frontState(a.card!)!.on).toBe(false);
    expect(frontState(held)!.on).toBe(false);
  });

  it('tests a new sparkle just in front of the feet, and leaves everything alone without a front map', () => {
    const a = new ActorView('picard', 0xffffff, null);
    a.setCard(card());
    a.setFootRow(250);
    const sparkle = new Texture({ width: 232, height: 704 } as unknown as HTMLImageElement);
    const frame = { index: 0, uv: [0, 0, 1, 1] as [number, number, number, number], anchor: [0.5, 1] as [number, number], cell: [232, 704] as [number, number] };
    a.sparkle(sparkle, frame);
    const sprite = a.group.getObjectByName('beam-sparkle') as Sprite;
    // (never given a map: no test at all)
    expect(frontState(sprite)).toBeNull();
    expect(frontState(a.card!)).toBeNull();
    a.setFront(front());
    expect(frontState(sprite)).toEqual({ on: true, row: 250.5 });
    a.clear();
    a.sparkle(sparkle, frame);
    expect(frontState(a.group.getObjectByName('beam-sparkle') as Sprite)).toEqual({ on: true, row: 250.5 });
  });

  it("pans the test of every part with a wide scene's view, a card that comes later among them (Plan 43)", () => {
    const panOf = (part: Mesh | Sprite) => {
      const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '', fragmentShader: 'void main() {\n#include <opaque_fragment>\n}' };
      (part.material as Material).onBeforeCompile(shader as never, undefined as never);
      return (shader.uniforms.uFrontPan!.value as Vector2).toArray();
    };
    const a = new ActorView('picard', 0xffffff, null);
    a.setFront(front());
    a.setFrontPan(384, 1024);
    expect(panOf(a.body)).toEqual([384, 1024]);
    a.setCard(card());
    expect(panOf(a.card!)).toEqual([384, 1024]);
  });
});

describe('walking by distance', () => {
  const strip = (frames: number, stride?: number) => ({ url: 'w.webp', frames, cell: [10, 20] as [number, number], anchor: [0.5, 1] as [number, number], delays: Array(frames).fill(100), loop: true, ...(stride ? { stride } : {}) });
  it('picks a frame a cycle per stride, always one of the strip\'s (Review Focus 5)', () => {
    expect(strideFrame(0, 1.6, 8)).toBe(0);
    expect(strideFrame(0.3, 1.6, 8)).toBe(1);
    expect(strideFrame(1.59, 1.6, 8)).toBe(7);
    expect(strideFrame(1.6, 1.6, 8)).toBe(0);
    expect(strideFrame(3.3, 1.6, 8)).toBe(0);
    const far = strideFrame(123_456.789, 0.01, 8);
    expect(Number.isInteger(far) && far >= 0 && far < 8).toBe(true);
  });
  it('shows the frame the distance says whatever the time, and keeps its place through a turn (Review Focus 1)', () => {
    let now = 0;
    const p = new CardPlayer({ anims: { 0: strip(8, 1.6), 3: strip(8, 1.6) } }, () => now);
    p.set({ kind: 'walk', dir: 0 });
    p.travel(0.5);
    // (the clock would say frame 3)
    now = 5100;
    expect(p.frame()).toMatchObject({ anim: 0, index: 2 });
    p.set({ kind: 'walk', dir: 3 });
    p.travel(0.7);
    expect(p.frame()).toMatchObject({ anim: 3, index: 3 });
  });
  it('steps a run that falls back to the walk by distance too (Review Focus 2)', () => {
    let now = 0;
    const p = new CardPlayer({ anims: { 0: strip(8, 1.6) } }, () => now);
    p.set({ kind: 'run', dir: 0 });
    p.travel(0.5);
    now = 50;
    expect(p.frame()).toMatchObject({ anim: 0, index: 2 });
  });
  it('times an animation without a stride by its delays, and a strided one too once the walk is over (Review Focus 3, 4)', () => {
    let now = 0;
    const plain = new CardPlayer({ anims: { 0: strip(8) } }, () => now);
    plain.set({ kind: 'walk', dir: 0 });
    plain.travel(0.9);
    now = 250;
    expect(plain.frame()!.index).toBe(2);
    now = 0;
    const strided = new CardPlayer({ anims: { 0: strip(8, 1.6) } }, () => now);
    strided.set({ kind: 'walk', dir: 0 });
    strided.travel(0.5);
    strided.travel(null);
    now = 350;
    expect(strided.frame()!.index).toBe(3);
  });
});
