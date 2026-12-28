// SPDX-License-Identifier: GPL-3.0-or-later
import type { CrewPose } from '../content/types';

/**
 * The crew cards' animation numbers the engine plays by name (actors.ts), in a module of their own with no DOM or three.js, so
 * tools/characters can check its cards against them.
 */

/** awayteam.cpp:929: a crew member fires with this animation plus the direction it fires in (12 to 23, of which seven are played). */
export const FIRE_PHASER = 12;

/**
 * A crew member's fall when it is put down, from the stand it was in (CREW_FALL + the stand's index, 0-5), which goes on into its
 * lying animation: this engine's own (tools/characters makes them), past the original's animations, whose indices are bytes. A card
 * without it lies down by turning on its side.
 */
export const CREW_FALL = 0x100;
/** Going down to a stun (slumping) or a blast (thrown back), from the stand it was in (+ its index 0-5), onto its back: played for a cause (HitCause). */
export const CREW_SLUMP = 0x190;
export const CREW_THROWN = 0x196;
/** Where a fall goes on lying: on its back (it fell facing the camera's side) or its front. */
export const CREW_DOWN = { back: 0x106, front: 0x107 } as const;
/** Getting up when it is no longer down, from its back into the front stand, from its front into the stand facing away (tools/characters). */
export const CREW_GET_UP = { back: 0x108, front: 0x109 } as const;
/**
 * The end of a line spoken to a side, back to the front: this engine's own, played in place of the original's END where a card has it
 * (the original's end-left, 0x1b, is the front stand on this engine's cards).
 */
export const CREW_END = { right: 0x10b, left: 0x10c } as const;

/** A run in each of the 12 clock directions (CREW_RUN + the clock), played while the player hurries; a card without it walks. */
export const CREW_RUN = 0x172;

/**
 * What a scene can ask a crew member's card to do (content CrewAction), each + the stand's index (0-5) it is in: kneel down, going on
 * `kneeling` until it `rise`s; scan with a tricorder; reach out; tap the combadge to hail; sit at a console, going on `seated` (working
 * it) until it `situp`s; stagger from a hit; point; take a thing off the floor (`pickup`); kneel to treat a patient lying there.
 */
export const CREW_POSE = {
  kneel: 0x130, kneeling: 0x136, rise: 0x13c, scan: 0x142, reach: 0x148, hail: 0x14e, sit: 0x154, seated: 0x15a, situp: 0x160, stagger: 0x166, point: 0x16c,
  pickup: 0x180, treat: 0x186, block: 0x1e8,
} as const satisfies Record<CrewPose, number>;

/**
 * The phaser rifle: fired toward each clock (+ the clock), lowered to the ready (+ the clock), standing at the ready (+ the stand's
 * index) until it is put away (+ the stand's index, after a while), and walking at the ready (+ the clock).
 */
export const RIFLE = { fire: 0x1a0, lower: 0x1ac, stand: 0x1b8, holster: 0x1be, walk: 0x1c4 } as const;
/** A grenade thrown toward each clock (+ the clock), let go of on THROW_RELEASE_FRAME. */
export const THROW = 0x1d0;
export const THROW_RELEASE_FRAME = 2;
/** A blow with the baton toward each clock (+ the clock), landing on STRIKE_HIT_FRAME. */
export const STRIKE = 0x1dc;
export const STRIKE_HIT_FRAME = 2;
