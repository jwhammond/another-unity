// SPDX-License-Identifier: GPL-3.0-or-later
import { CapsuleGeometry, Group, Mesh, MeshStandardMaterial, Sprite, SpriteMaterial, type Texture } from 'three';
import type { CrewAction, CrewPose, HitCause, Vec2 } from '../content/types';
import type { CardAnim, CardArt } from './art';
import { setDissolve, type BeamTarget, type SparkleFrame } from './beam';
import { setFront, setFrontPan } from './front';
import type { RouteFollower, Walker } from './walker';
import { CREW_DOWN, CREW_END, CREW_FALL, CREW_GET_UP, CREW_POSE, CREW_RUN, CREW_SLUMP, CREW_THROWN, RIFLE } from './crewAnims';

export { CREW_DOWN, CREW_END, CREW_FALL, CREW_GET_UP, CREW_POSE, CREW_RUN, CREW_SLUMP, CREW_THROWN, FIRE_PHASER } from './crewAnims';

export const ACTOR_HEIGHT = 1.8;
const RADIUS = 0.3;

/** What a card is doing: it picks the animation by R8. */
export type CardState =
  | { kind: 'walk'; dir: number; armed?: boolean }
  | { kind: 'run'; dir: number }
  | { kind: 'stand'; dir: number; armed?: boolean }
  | { kind: 'talk' | 'idle' | 'end' | 'turn'; side: 'front' | 'left' | 'right' }
  | { kind: 'anim'; index: number };

/** A card's pixels to the original's where its animation gives no `scale`: art strips makes cards at 4x (tools/art CARD_SCALE). */
const CARD_SCALE = 4;

/** What ActorView.setCard shows. */
export interface CardSpec {
  /** The still: the first frame of a sheet of `frames`. */
  texture: Texture;
  frames: number;
  anchor: [number, number];
  pixelHeight?: number;
  /** Plays the card's animations; without it the still is shown. */
  player?: CardPlayer;
  /** An animation's strip texture; undefined while it loads (and the call asks for it). */
  strip?: (anim: number) => Texture | undefined;
}

/** The animations of the original's away team sprites (unity.cpp:872-873 and talk.cpp:35-50). */
const WALK = 0;
const STOP_WALKING = 24;
const TALK = { front: 0x1e, right: 0x25, left: 0x2f };
const IDLE = { front: 0x20, right: 0x24, left: 0x2e };
const END = { front: 0x4d, right: 0x21, left: 0x1b };
const TURN = { right: 0x29, left: 0x2a };
/** The stand that faces the camera: where a state with no direction falls back to. */
const STAND_FRONT = STOP_WALKING + 3;

/** 12-way clock direction of a screen-space step (0 up, 3 right, 6 down, 9 left), from its NDC components. */
export function clockDirection(dxNdc: number, dyNdc: number): number {
  // (NDC spans 640 columns and 480 rows: the original's directions are in pixels)
  const angle = Math.atan2(dxNdc * 320, dyNdc * 240);
  return ((Math.round(angle / (Math.PI / 6)) % 12) + 12) % 12;
}

/** The animation a state plays, before any fallback. */
export function animFor(state: CardState): number {
  switch (state.kind) {
    case 'walk': return (state.armed ? RIFLE.walk : WALK) + (((state.dir % 12) + 12) % 12);
    case 'run': return CREW_RUN + (((state.dir % 12) + 12) % 12);
    case 'stand': return (state.armed ? RIFLE.stand : STOP_WALKING) + Math.floor((((state.dir % 12) + 12) % 12) / 2);
    case 'talk': return TALK[state.side];
    case 'idle': return IDLE[state.side];
    case 'end': return END[state.side];
    case 'turn': return state.side === 'front' ? IDLE.front : TURN[state.side];
    case 'anim': return state.index;
  }
}

/** The frame of a `frames` long cycle that covers `stride` metres, `travelled` metres into a walk; 0 where there is none to tell. */
export function strideFrame(travelled: number, stride: number, frames: number): number {
  const index = ((Math.floor((travelled / stride) * frames) % frames) + frames) % frames;
  return Number.isFinite(index) ? index : 0;
}

/**
 * Plays a card's animations on a clock in milliseconds: a state picks its animation (R8), the animation runs through
 * its frames on their delays, loops or falls into the animation the original jumps to, and holds its last frame.
 * A looping animation with a `stride` steps by the distance walked instead, while there is one (`travel`).
 */
export class CardPlayer {
  private anim = -1;
  private since = 0;
  private state = '';
  /** Where a hold keeps the animation (milliseconds into it), or null while it plays. */
  private held: number | null = null;
  /** Metres of ground walked since the walk began, or null when not walking. */
  private travelled: number | null = null;

  constructor(private readonly card: Pick<CardArt, 'anims'>, private readonly clock: () => number) {}

  /** Whether the card has this animation. */
  has(anim: number): boolean {
    return !!this.card.anims?.[anim];
  }

  /** The animation playing now (after following any that ended into the next), or -1. */
  playing(): number {
    this.frame();
    return this.anim;
  }

  /** Where an animation's frame has the right hand holding a thing (fractions of its cell from the top left), if it does. */
  handAt(anim: number, index: number): [number, number] | null {
    return this.card.anims?.[anim]?.hand?.[index] ?? null;
  }

  /** Milliseconds an animation takes once through. */
  duration(anim: number): number {
    return (this.card.anims?.[anim]?.delays ?? []).reduce((a, b) => a + b, 0);
  }

  /** The animation this one goes on into when it ends, if it does. */
  nextOf(anim: number): number | undefined {
    const next = this.card.anims?.[anim]?.next;
    return next !== undefined && this.card.anims?.[next] ? next : undefined;
  }

  /** Milliseconds from the start of animation `anim` to the moment its frame `index` is first shown: the time the original's sprite player takes to reach it (getFrameCount). */
  startOf(anim: number, index: number): number {
    const delays = this.card.anims?.[anim]?.delays ?? [];
    return delays.slice(0, Math.max(0, index)).reduce((x, y) => x + y, 0);
  }

  /** Holds the animation on frame `index` (SpritePlayer::setPaused): it stays there until `release`. */
  hold(index: number): void {
    if (this.anim >= 0) this.held = this.startOf(this.anim, index);
  }

  /** The ground distance walked since the walk began (the stage gives it every frame), or null when not walking. */
  travel(metres: number | null): void {
    this.travelled = metres;
  }

  /** Lets a held animation go on from the frame it is on (setPaused(false)). */
  release(): void {
    if (this.held === null) return;
    this.since = this.clock() - this.held;
    this.held = null;
  }

  /** The animation a state really plays: its own if the card has it, else the nearest stand (the front one for a state with no direction). */
  resolve(state: CardState): number | null {
    const anims = this.card.anims ?? {};
    if (state.kind === 'end' && state.side !== 'front' && anims[CREW_END[state.side]]) return CREW_END[state.side];
    const want = animFor(state);
    if (anims[want]) return want;
    // (a card with no run walks instead; one with no rifle walks and stands as it would)
    if (state.kind === 'run' && anims[animFor({ kind: 'walk', dir: state.dir })]) return animFor({ kind: 'walk', dir: state.dir });
    if ((state.kind === 'walk' || state.kind === 'stand') && state.armed) return this.resolve({ kind: state.kind, dir: state.dir });
    const stands = [0, 1, 2, 3, 4, 5].map(i => STOP_WALKING + i).filter(i => anims[i]);
    if (stands.length === 0) return null;
    const near = state.kind === 'walk' || state.kind === 'stand' ? STOP_WALKING + Math.floor((((state.dir % 12) + 12) % 12) / 2) : STAND_FRONT;
    return stands.reduce((best, i) => (Math.abs(i - near) < Math.abs(best - near) ? i : best));
  }

  /** Starts the state's animation, unless it is the one already playing for the same state. */
  set(state: CardState): void {
    const key = JSON.stringify(state);
    if (key === this.state) return;
    this.state = key;
    const anim = this.resolve(state);
    if (anim === null) {
      this.anim = -1;
      return;
    }
    // (a different state that resolves to the animation already playing keeps its place)
    if (anim === this.anim) return;
    this.anim = anim;
    this.since = this.clock();
    this.held = null;
  }

  /** Starts an animation from its first frame, even the one already playing (a scene's crew action, asked for again). */
  start(anim: number): void {
    this.state = JSON.stringify({ kind: 'anim', index: anim });
    this.anim = this.card.anims?.[anim] ? anim : -1;
    this.since = this.clock();
    this.held = null;
  }

  /** The frame to show now: which animation, which cell of its strip, the strip's uv rectangle, and where the feet are. */
  frame(): { anim: number; index: number; uv: [number, number, number, number]; anchor: [number, number]; cell: [number, number]; scale: number } | null {
    const anims = this.card.anims ?? {};
    if (this.anim < 0 || !anims[this.anim]) return null;
    let a: CardAnim = anims[this.anim]!;
    let t = this.held ?? this.clock() - this.since;
    // (an animation that ends falls into the next, taking the time that is left: bounded, as a chain can loop)
    for (let hops = 0; hops < 8; hops++) {
      const total = a.delays.reduce((x, y) => x + y, 0);
      if (a.loop || t < total || total <= 0) break;
      const next = a.next !== undefined ? anims[a.next] : undefined;
      if (!next) {
        t = total;
        break;
      }
      t -= total;
      this.anim = a.next!;
      this.since = this.clock() - t;
      a = next;
    }
    const total = a.delays.reduce((x, y) => x + y, 0);
    if (a.loop && total > 0) t %= total;
    let index = 0;
    if (a.loop && a.stride && this.travelled !== null) index = strideFrame(this.travelled, a.stride, a.frames);
    else {
      for (let acc = 0; index < a.frames - 1; index++) {
        acc += a.delays[index] ?? 0;
        if (t < acc) break;
      }
    }
    // (a strip that wraps has rows: the first row is the top of the image, so the last v is 1)
    const columns = Math.min(a.frames, a.columns ?? a.frames);
    const rows = Math.ceil(a.frames / columns);
    const col = index % columns;
    const row = Math.floor(index / columns);
    return { anim: this.anim, index, uv: [col / columns, 1 - (row + 1) / rows, (col + 1) / columns, 1 - row / rows], anchor: a.anchor, cell: a.cell, scale: a.scale ?? CARD_SCALE };
  }
}

/** A crew member without a model: a capsule with a name tag (spec §7.2's fallback). */
export class ActorView implements BeamTarget {
  readonly group = new Group();
  readonly body: Mesh<CapsuleGeometry, MeshStandardMaterial>;
  readonly label: HTMLElement | null;
  walker: Walker | null = null;
  /** Where a routed character (an object with a route) is following the sim to, frame by frame; null for the crew. */
  follower: RouteFollower | null = null;
  /** The route's waiting point whose pose (and facing) it has played, until it moves on; null while it isn't posed. */
  routePosed: number | null = null;
  /** The card standing in for the capsule's look (setCard), if any. */
  card: Sprite | null = null;
  /** The still texture the card was made from (the stage's check that the card is the one it wants). */
  cardStill: Texture | null = null;
  private spec: CardSpec | null = null;
  /** The last clock direction it walked in (0 up, 3 right): the stand that follows faces that way. Down the screen at first. */
  lastDir = 6;
  /** Until when (the stage's clock, ms) it is at the ready with the rifle after firing it: it walks and stands with it. */
  armedUntil = -Infinity;
  /** Which way it speaks: toward the camera until a turn says otherwise. */
  side: 'front' | 'left' | 'right' = 'front';
  /** Whether the card was walking on the last frame. */
  walkingCard = false;
  /** Until when (the stage's clock, ms) a routed character is standing up from kneeling or sitting: it walks once it is up. */
  risingUntil = -Infinity;
  private cardBase = { width: 0, height: ACTOR_HEIGHT };
  private cardAnchor: readonly [number, number] = [0.5, 0];
  /** Metres one of the original's pixels is across, at full scale (the room's metric), when the room has one. */
  private pixelMetres: number | undefined;
  /** The same down the picture: a flat screen's rows are deeper than its columns are wide, and a card (a sprite) is drawn in the camera's own space. */
  private rowMetres: number | undefined;
  /** The row of the original's picture the feet stand on, when the room has a metric: the card is drawn in that order (setFootRow). */
  private footRow = 0;
  private down = false;
  /** The fall (or lying) animation being shown while down, for a card that has one; null while up or lying on its side. */
  private downAnim: number | null = null;
  /** How much of the picture the transporter's dissolve hides (beam.ts): 0 (all) to 6 (none), or -1 for the picture as it is. */
  private beamLevel = -1;
  /** The transporter's sparkle in front of the actor, while one plays. */
  private sparkleSprite: Sprite | null = null;
  /** The room's front map (Plan 39) its pictures are tested against, or null for none. */
  private front: Texture | null = null;
  /** Where the view is in the scene for the front test (front.ts setFrontPan): the pan and the scene's width. */
  private frontPan: [number, number] = [0, 640];
  /** Ends the walk in progress at its destination; Stage.walk sets it. */
  arrive: (() => void) | null = null;

  constructor(readonly id: string, color: number, labels: HTMLElement | null) {
    this.body = new Mesh(
      new CapsuleGeometry(RADIUS, ACTOR_HEIGHT - 2 * RADIUS, 4, 12),
      new MeshStandardMaterial({ color, transparent: true, opacity: 1 }),
    );
    this.body.position.y = ACTOR_HEIGHT / 2;
    this.body.userData.object = id;
    this.group.add(this.body);
    this.label = labels ? labels.appendChild(document.createElement('div')) : null;
    if (this.label) this.label.className = 'au-nametag';
  }

  get position(): Vec2 {
    return { x: this.group.position.x, z: this.group.position.z };
  }

  place(p: Vec2): void {
    this.group.position.set(p.x, 0, p.z);
  }

  face(heading: number): void {
    this.group.rotation.y = heading;
  }

  setName(name: string): void {
    if (this.label && this.label.textContent !== name) this.label.textContent = name;
  }

  /**
   * Shows a card in place of the capsule's look: a camera-facing Sprite, its anchor on the floor. The capsule stays as
   * the hit volume (its material is only made invisible). null puts the capsule back. A card with a `pixelHeight` is
   * drawn that many of the original's pixels tall (R9), else ACTOR_HEIGHT tall; with a `player` its animation's
   * frame is shown (updateCard), else the first frame of the still. The textures are the caller's: shared, not freed here.
   */
  setCard(card: CardSpec | null): void {
    if (this.card) {
      this.group.remove(this.card);
      this.card.material.dispose();
      this.card = null;
    }
    this.spec = card;
    this.cardStill = card?.texture ?? null;
    this.body.material.visible = card === null;
    if (!card) return;
    // (a sprite sheet's first frame: the texture shows 1/frames of its width, from the left)
    card.texture.repeat.set(1 / card.frames, 1);
    card.texture.offset.set(0, 0);
    const sprite = new Sprite(new SpriteMaterial({ map: card.texture, transparent: true, opacity: this.beamLevel >= 0 ? 1 : this.body.material.opacity }));
    if (this.beamLevel >= 0) setDissolve(sprite, this.beamLevel);
    this.cardAnchor = [card.anchor[0], 1 - card.anchor[1]];
    sprite.name = 'card';
    sprite.renderOrder = this.footRow;
    this.card = sprite;
    this.group.add(sprite);
    this.applyFront();
    this.layoutStill();
    this.updateCard();
    // (a new card shows one already down lying, not falling again)
    this.downAnim = null;
    this.setDown(this.down);
  }

  /** The metres one of the original's pixels is across at full scale, where the room has a metric; the card is laid out again. */
  setPixelMetres(metres: number | undefined, rowMetres = metres): void {
    if (metres === this.pixelMetres && rowMetres === this.rowMetres) return;
    this.pixelMetres = metres;
    this.rowMetres = rowMetres;
    if (this.card) {
      this.layoutStill();
      this.updateCard();
      this.setDown(this.down);
    }
  }

  /**
   * The row the feet stand on in the original's 640x480: the original draws objects in ascending order of that row
   * (DrawOrderComparison, unity.cpp:209-220), so the card's renderOrder is the row. On a flat screen every card's origin
   * is on the floor plane the top-down camera faces, so a depth sort can't order them.
   */
  setFootRow(row: number): void {
    this.footRow = row;
    if (this.card) this.card.renderOrder = row;
    this.applyFront();
  }

  /**
   * Hides what of the actor is behind the room's front map (front.ts): the capsule's look and the card at the feet's row, the held icon and the
   * sparkle half a row in front, as they are drawn. A card, icon or sparkle made later is tested too, and the rows follow setFootRow. null turns it off.
   */
  setFront(front: Texture | null): void {
    this.front = front;
    this.applyFront();
  }

  /** Pans the front test with a wide scene's view (Plan 43): `pan` the scene column at the view's left edge, `sceneWidth` the scene's. */
  setFrontPan(pan: number, sceneWidth: number): void {
    this.frontPan = [pan, sceneWidth];
    this.applyFront();
  }

  private applyFront(): void {
    const front = this.front;
    const row = this.footRow;
    const [pan, width] = this.frontPan;
    const test = (part: Mesh | Sprite, at: number) => {
      setFront(part, front, at);
      // (right after: a part tested for the first time is panned as it is patched)
      setFrontPan(part, pan, width);
    };
    test(this.body, row);
    if (this.card) test(this.card, row);
    if (this.held) test(this.held.sprite, row + 0.5);
    if (this.sparkleSprite) test(this.sparkleSprite, row + 0.5);
  }

  /** The card's animation player, if its card has animations. */
  get player(): CardPlayer | null {
    return this.spec?.player ?? null;
  }

  /** An item's icon held in the card's hand (hold), the animation it is held through, and its width in metres. */
  private held: { sprite: Sprite; anim: number } | null = null;

  /**
   * Shows `icon` (an item's) in the right hand on the frames of the animation playing now that hold a thing, until that animation is
   * over (or `hold(null)`). The icon is `width` metres across.
   */
  hold(icon: Texture | null, width = 0.16): void {
    if (this.held) {
      this.held.sprite.removeFromParent();
      this.held.sprite.material.dispose();
      this.held = null;
    }
    const anim = this.player?.playing() ?? -1;
    if (!icon || anim < 0 || !this.card) return;
    const image = icon.image as { width?: number; height?: number } | undefined;
    const aspect = image?.width && image?.height ? image.height / image.width : 1;
    const sprite = new Sprite(new SpriteMaterial({ map: icon, transparent: true }));
    sprite.name = 'held';
    sprite.scale.set(width, width * aspect, 1);
    sprite.renderOrder = this.card.renderOrder + 0.5;
    sprite.visible = false;
    this.group.add(sprite);
    this.held = { sprite, anim };
    this.applyFront();
    this.placeHeld();
  }

  /** Puts the held icon at the hand on this frame, or hides it; lets it go once its animation is over. */
  private placeHeld(): void {
    const held = this.held;
    const f = this.player?.frame();
    if (!held) return;
    if (!f || !this.card || f.anim !== held.anim) {
      this.hold(null);
      return;
    }
    const hand = this.player!.handAt(f.anim, f.index);
    held.sprite.visible = hand !== null && this.card.visible;
    if (!hand) return;
    // (the card's feet are at the group's origin: the icon's centre is put at the hand by its sprite centre, in the card's own screen plane)
    const { width, height } = this.cardBase;
    const dx = (hand[0] - f.anchor[0]) * width, dy = (f.anchor[1] - hand[1]) * height;
    held.sprite.center.set(0.5 - dx / held.sprite.scale.x, 0.5 - dy / held.sprite.scale.y);
    held.sprite.renderOrder = this.card.renderOrder + 0.5;
  }

  /** Whether its card is kneeling or sitting (going down, staying or) rather than standing: talk and turns leave it be. */
  posture(): 'kneeling' | 'seated' | null {
    const a = this.player?.playing() ?? -1;
    const within = (base: number) => a >= base && a < base + 6;
    if (within(CREW_POSE.kneel) || within(CREW_POSE.kneeling)) return 'kneeling';
    if (within(CREW_POSE.sit) || within(CREW_POSE.seated)) return 'seated';
    return null;
  }

  /**
   * Plays what a scene (or a route's waiting point) asks of its card from the stand it faces (CREW_POSE + the stand's index): the animation
   * it started, or null where the card hasn't it (or, for `stand`, it is already standing).
   */
  act(action: CrewAction | CrewPose): number | null {
    const player = this.player;
    if (!player || this.down) return null;
    const anim = action === 'stand' ? this.standUp() : CREW_POSE[action] + this.stand();
    if (anim === null || !player.has(anim)) return null;
    player.start(anim);
    this.updateCard();
    return anim;
  }

  /** The stand-up `act('stand')` plays from kneeling or sitting (rise or situp, from the stand it faces), or null where there is none to play. */
  standUp(): number | null {
    const p = this.posture();
    if (!p || this.down) return null;
    const anim = (p === 'kneeling' ? CREW_POSE.rise : CREW_POSE.situp) + this.stand();
    return this.player?.has(anim) ? anim : null;
  }

  /** The index of the stand it faces (of six), by its last clock direction. */
  private stand(): number {
    return Math.floor((((this.lastDir % 12) + 12) % 12) / 2);
  }

  /** The card's width over its height, as it is now. */
  cardAspect(): number {
    return this.cardBase.width / this.cardBase.height;
  }

  /** Where the feet are in the card, in fractions of its width from the left and its height from the top. */
  cardFeet(): readonly [number, number] {
    return [this.cardAnchor[0], 1 - this.cardAnchor[1]];
  }

  /** The height of the card's top above the feet, in metres at the group's own scale (the name tag stands over it). */
  headHeight(): number {
    return this.card ? this.cardBase.height * (1 - this.cardAnchor[1]) : ACTOR_HEIGHT;
  }

  /** Metres per original pixel for a card: the room's, else the one that makes the standing frame ACTOR_HEIGHT tall. */
  private metresPerPixel(): number | undefined {
    if (this.pixelMetres !== undefined) return this.pixelMetres;
    return this.spec?.pixelHeight ? ACTOR_HEIGHT / this.spec.pixelHeight : undefined;
  }

  private layoutStill(): void {
    const spec = this.spec;
    const sprite = this.card;
    if (!spec || !sprite) return;
    const image = spec.texture.image as { width?: number; height?: number } | undefined;
    const aspect = image?.width && image.height ? image.width / spec.frames / image.height : 0.5;
    const m = this.metresPerPixel();
    const height = spec.pixelHeight && m !== undefined ? spec.pixelHeight * (this.rowMetres ?? m) : ACTOR_HEIGHT;
    const width = spec.pixelHeight && m !== undefined ? spec.pixelHeight * m * aspect : height * aspect;
    this.cardBase = { width, height };
    sprite.scale.set(this.cardBase.width, this.cardBase.height, 1);
  }

  /** Shows the animation's frame now: its strip's texture and cell, the cell's size at the room's pixel size, and the feet where the animation puts them. */
  updateCard(): void {
    const spec = this.spec;
    const sprite = this.card;
    if (!spec?.player || !sprite) return;
    const f = spec.player.frame();
    if (!f) return;
    const texture = spec.strip?.(f.anim);
    // (until the strip has loaded the card keeps what it showed)
    if (!texture) return;
    sprite.material.map = texture;
    texture.repeat.set(f.uv[2] - f.uv[0], f.uv[3] - f.uv[1]);
    texture.offset.set(f.uv[0], f.uv[1]);
    this.cardAnchor = [f.anchor[0], 1 - f.anchor[1]];
    // (a cell is `scale` times the original's pixels: 4x, or the original set's own pixels, 1)
    const m = this.metresPerPixel() ?? ACTOR_HEIGHT / 168;
    this.cardBase = { width: (f.cell[0] / f.scale) * m, height: (f.cell[1] / f.scale) * (this.rowMetres ?? m) };
    sprite.scale.set(this.cardBase.width, this.cardBase.height, 1);
    this.setDown(this.down);
    this.placeHeld();
  }

  /** Whether it is lying down out of action. */
  get isDown(): boolean {
    return this.down;
  }

  /**
   * Lying down while out of action. A card with the falls plays the one from the stand it was in when it goes down, and goes on
   * lying; one already down when its card comes (on entering the room) is shown lying. Any other card lies on its side.
   */
  setDown(down: boolean, cause?: HitCause): void {
    const was = this.down;
    this.down = down;
    const player = this.player;
    const stand = Math.floor((((this.lastDir % 12) + 12) % 12) / 2);
    // (a stun slumps and a blast throws it back, where the card has them; anything else is the fall from a shot)
    const by = cause === 'stun' ? CREW_SLUMP : cause === 'blast' ? CREW_THROWN : CREW_FALL;
    const fall = player?.has(by + stand) ? by + stand : CREW_FALL + stand;
    const animated = !!player && !!this.card && player.has(fall);
    if (animated && down && this.downAnim === null) {
      this.downAnim = was ? (player.nextOf(fall) ?? fall) : fall;
      player.set({ kind: 'anim', index: this.downAnim });
      this.updateCard();
    } else if (!down && this.downAnim !== null) {
      // (up again: a card with the get-ups plays the one for how it lies, which goes on into the stand it ends facing)
      const back = this.downAnim === CREW_DOWN.back || player?.nextOf(this.downAnim) === CREW_DOWN.back;
      const up = back ? CREW_GET_UP.back : CREW_GET_UP.front;
      this.downAnim = null;
      this.side = 'front';
      if (player?.has(up)) {
        this.lastDir = back ? 6 : 0;
        player.set({ kind: 'anim', index: up });
      } else {
        player?.set({ kind: 'stand', dir: this.lastDir });
      }
      this.updateCard();
    }
    if (this.card) {
      // (a card lies on its side about its middle; standing, or falling in its own frames, its anchor is on the floor)
      const side = down && this.downAnim === null;
      this.card.center.set(...(side ? ([0.5, 0.5] as const) : this.cardAnchor));
      this.card.material.rotation = side ? Math.PI / 2 : 0;
      this.card.position.y = side ? this.cardBase.width / 2 : 0;
    }
    this.body.rotation.z = down ? Math.PI / 2 : 0;
    this.body.position.y = down ? RADIUS : ACTOR_HEIGHT / 2;
  }

  /**
   * The transporter's dissolve: the card loses blocks of its picture as the original's does (beam.ts), or, with no card, the capsule fades.
   * -1 puts it back as it was.
   */
  dissolve(level: number): void {
    this.beamLevel = level;
    if (this.card) {
      setDissolve(this.card, level);
      this.body.material.opacity = 1;
    } else this.body.material.opacity = level < 0 ? 1 : level / 6;
  }

  /** The sparkle's frame drawn in front of the actor, standing where its feet are, at the size of the card's own pixels (the group's scale makes it the floor's). */
  sparkle(texture: Texture | undefined, frame: SparkleFrame | null): void {
    if (!texture || !frame) {
      if (this.sparkleSprite) this.sparkleSprite.visible = false;
      return;
    }
    if (!this.sparkleSprite) {
      const sprite = new Sprite(new SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
      sprite.name = 'beam-sparkle';
      this.sparkleSprite = sprite;
      this.group.add(sprite);
      this.applyFront();
    }
    const sprite = this.sparkleSprite;
    sprite.visible = true;
    sprite.material.map = texture;
    texture.repeat.set(frame.uv[2] - frame.uv[0], frame.uv[3] - frame.uv[1]);
    texture.offset.set(frame.uv[0], frame.uv[1]);
    const m = this.metresPerPixel() ?? ACTOR_HEIGHT / 168;
    sprite.center.set(frame.anchor[0], 1 - frame.anchor[1]);
    sprite.scale.set(frame.cell[0] * m, frame.cell[1] * (this.rowMetres ?? m), 1);
    // (just in front of the actor: the original draws the effect straight after the sprite)
    sprite.renderOrder = this.footRow + 0.5;
  }

  clear(): void {
    if (!this.sparkleSprite) return;
    this.group.remove(this.sparkleSprite);
    this.sparkleSprite.material.dispose();
    this.sparkleSprite = null;
  }

  setOpacity(opacity: number): void {
    this.body.material.opacity = opacity;
    if (this.card) this.card.material.opacity = opacity;
  }

  setHighlight(on: boolean): void {
    this.body.material.emissive.setHex(on ? 0x444444 : 0x000000);
    this.card?.material.color.setHex(on ? 0xffffaa : 0xffffff);
  }

  dispose(): void {
    this.clear();
    this.label?.remove();
    this.card?.material.dispose();
    this.body.geometry.dispose();
    this.body.material.dispose();
  }
}
