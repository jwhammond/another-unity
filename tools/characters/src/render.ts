// SPDX-License-Identifier: GPL-3.0-or-later
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mocapDir } from './setup';
import { AFU, FIRE, FIRE_MUZZLE_FRAME, RIFLE, jobsFor, loadMotion, PORTRAIT_ANIM, PORTRAIT_JOB, RENDER, stillAnim, type AnimJob, type Character, type Motion } from './spec';
import { afuTone, cells, decodePng, diffuse, dither, encodePng, enlarge, flatten, paletteOf, resize, strip, withAlphaOf, withShadow, type Palette, type Rgba } from './pack';

export const FIGURE_SCRIPT = fileURLToPath(new URL('../../../art/blender/character/figure.py', import.meta.url));
const BLENDER_APP = '/Applications/Blender.app/Contents/MacOS/Blender';
/** A strip wraps into rows rather than run wider than this (tools/art's MAX_STRIP_WIDTH): every GPU the browser meets takes it. */
const MAX_STRIP_WIDTH = 4096;
/** The grey a strip is flattened onto for ComfyUI. */
const COMFY_GROUND: [number, number, number] = [128, 128, 128];

/** `$BLENDER`, else the app's binary, else `blender` on the PATH. */
export function blenderBin(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string {
  if (env.BLENDER) return env.BLENDER;
  return exists(BLENDER_APP) ? BLENDER_APP : 'blender';
}

/** figure.py's --params for a character. */
export function figureParams(c: Character, jobs: AnimJob[] = [...jobsFor(c), PORTRAIT_JOB], motion: Motion = loadMotion(), dir = mocapDir()): Record<string, unknown> {
  return {
    character: c,
    render: { cell: RENDER.cell, viewHeight: RENDER.viewHeight, feet: RENDER.feet, pitch: RENDER.pitch, pixel: c.retro?.pixel ?? (c.look === 'afu' ? AFU.pixel : RENDER.pixel), samples: RENDER.samples },
    jobs: jobs.map(j => ({
      anim: j.anim, action: j.action, clock: j.clock, frames: j.frames,
      ...(j.toClock !== undefined ? { toClock: j.toClock } : {}), ...(j.action === 'fire' || j.action === 'rifle_fire' ? { muzzleFrame: FIRE_MUZZLE_FRAME } : {}),
    })),
    ...(motionReady(motion, dir) ? { motion: motionParams(motion, dir) } : {}),
  };
}

/** figure.py's `motion`: where the clips are, and each action's loop. */
export function motionParams(m: Motion, dir: string): Record<string, unknown> {
  return { dir, ...Object.fromEntries(Object.entries(m.clips).map(([action, l]) => [action, { clip: l.clip, start: l.start, length: l.length }])) };
}

/** Whether every clip motion.yaml names is downloaded (`setup`); without them figure.py falls back to its hand-made poses. */
export function motionReady(m: Motion, dir: string, exists: (p: string) => boolean = existsSync): boolean {
  return Object.values(m.clips).every(l => exists(join(dir, `${l.clip}.bvh`)));
}

/** Blender's arguments: no --factory-startup, which would leave the MPFB extension unloaded (figure.py clears the scene itself). */
export function blenderArgs(out: string, params: Record<string, unknown>): string[] {
  return ['-b', '-noaudio', '--python-exit-code', '1', '-P', FIGURE_SCRIPT, '--', '--out', out, '--params', JSON.stringify(params)];
}

/**
 * Renders a character's frames into `out` (<anim>_<frame>.png): its card's and portrait's, or just `jobs`; rejects with the end of
 * Blender's output when it fails.
 */
export async function renderFrames(c: Character, out: string, jobs?: AnimJob[], bin = blenderBin()): Promise<void> {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  if (!motionReady(loadMotion(), mocapDir())) console.warn(`${c.id}: no motion capture in ${mocapDir()} (npm run characters -- setup): hand-made poses instead`);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, blenderArgs(out, figureParams(c, jobs)), { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', d => (log += d));
    child.stderr.on('data', d => (log += d));
    child.on('error', e => reject(new Error(`Blender: ${e.message} (set $BLENDER, or install Blender)`)));
    child.on('close', code => {
      if (code === 0 && existsSync(join(out, 'done.json'))) resolve();
      else reject(new Error(`Blender exited ${code}: ${log.split('\n').filter(l => l.trim() && !l.startsWith('Fra:')).slice(-6).join(' | ')}`));
    });
  });
}

/** One animation of a card as presentation.yaml has it, its image relative to the card's directory. */
/** `hand`: by frame, where the right hand is (fractions of the cell from its top left) on the frames it holds a thing, else null. */
export type HandTrack = ([number, number] | null)[];
export interface CardAnimEntry { image: string; frames: number; columns?: number; scale: number; cell: [number, number]; anchor: [number, number]; delays: number[]; loop: boolean; next?: number; stride?: number; hand?: HandTrack }
/** A card as presentation.yaml's art.cards has it (engine/src/view/package.ts), its images relative to the card's directory. */
export interface CardEntry { image: string; frames: number; anchor: [number, number]; pixelHeight: number; anims: Record<string, CardAnimEntry> }

/** The card's entry, with its images under `prefix` (art/cards/<crew id> in a game). */
export function cardEntry(jobs: AnimJob[], prefix: string, ext = 'webp'): CardEntry {
  const [w, h] = RENDER.cell;
  const anchor: [number, number] = [0.5, RENDER.feet];
  const anims: Record<string, CardAnimEntry> = {};
  for (const j of jobs) {
    const columns = Math.min(j.frames, Math.floor(MAX_STRIP_WIDTH / w));
    anims[String(j.anim)] = {
      image: `${prefix}/${j.anim}.${ext}`, frames: j.frames, ...(columns < j.frames ? { columns } : {}),
      // (each its own arrays: shared ones would be written as YAML aliases, and a card has more than a parser allows)
      scale: RENDER.scale, cell: [w, h], anchor: [...anchor], delays: [...j.delays], loop: j.loop, ...(j.next !== undefined ? { next: j.next } : {}), ...(j.stride !== undefined ? { stride: j.stride } : {}),
    };
  }
  return { image: `${prefix}/still.${ext}`, frames: 1, anchor, pixelHeight: h / RENDER.scale, anims };
}

/** A packed card: its strips (by anim) and still as RGBA, with the foot shadow, ready to encode. */
export interface PackedCard { strips: Map<number, Rgba>; still: Rgba }

/**
 * Packs rendered frames into strips. With `styled` (a restyled strip by anim, any size, from ComfyUI), a strip's colours come from it
 * and its alpha from the render, so the silhouette and the feet stay where they were.
 */
export function packCard(frame: (anim: number, index: number) => Rgba, jobs: AnimJob[], styled: Map<number, Rgba> = new Map()): PackedCard {
  const strips = new Map<number, Rgba>();
  const feet: [number, number] = [0.5, RENDER.feet];
  for (const j of jobs) {
    const raw = Array.from({ length: j.frames }, (_, i) => frame(j.anim, i));
    const columns = Math.min(j.frames, Math.floor(MAX_STRIP_WIDTH / RENDER.cell[0]));
    const restyled = styled.get(j.anim);
    let frames = raw;
    if (restyled) {
      const plain = strip(raw, columns);
      frames = cells(withAlphaOf(resize(restyled, plain.width, plain.height), plain), RENDER.cell, j.frames);
    }
    strips.set(j.anim, strip(frames.map(f => withShadow(f, feet)), columns));
  }
  const still = cells(strips.get(stillAnim(jobs))!, RENDER.cell, 1)[0]!;
  return { strips, still };
}

/** The strips flattened onto grey, for ComfyUI's image-to-image workflow (art/workflows/character-strip-i2i.json). */
export function comfyInputs(frame: (anim: number, index: number) => Rgba, jobs: AnimJob[]): Map<number, Rgba> {
  const columns = (j: AnimJob) => Math.min(j.frames, Math.floor(MAX_STRIP_WIDTH / RENDER.cell[0]));
  return new Map(jobs.map(j => [j.anim, flatten(strip(Array.from({ length: j.frames }, (_, i) => frame(j.anim, i)), columns(j)), COMFY_GROUND)]));
}

/**
 * A character's finish, put on each frame as it is read back: its palette, and how a frame goes into it: a retro character's ordered
 * dither, or an afu one's tone and error diffusion (`diffuse`).
 */
export interface Finish { palette: Palette; diffuse: boolean }

/**
 * Reads rendered frames back from a render directory, scaled up to the cell without smoothing (figure.py draws them `pixel` times
 * smaller); with a finish, each is put in its palette first (finishOf).
 */
export function frameReader(dir: string, read: (path: string) => Uint8Array, finish?: Finish): (anim: number, index: number) => Rgba {
  return (anim, index) => {
    let f = decodePng(read(join(dir, `${anim}_${index}.png`)));
    if (finish) f = finish.diffuse ? diffuse(afuTone(f, AFU.lift, AFU.grain), finish.palette) : dither(f, finish.palette);
    if (f.width === RENDER.cell[0]) return f;
    // (drawn small and scaled up: a hard-cut edge, as a pre-rendered sprite's is, so a pixel is the figure's or it is clear)
    for (let i = 3; i < f.data.length; i += 4) f.data[i] = f.data[i]! >= 128 ? 255 : 0;
    return enlarge(f, RENDER.cell[0] / f.width);
  };
}

/** cwebp's arguments: tools/art's for strips (R10), quality 90 with the alpha kept exact; a third of lossless's size. */
export const WEBP_ARGS = ['-q', '90', '-m', '6', '-mt', '-alpha_q', '100', '-exact', '-quiet'];

/** PNG to WebP with Homebrew's cwebp. */
export async function toWebp(png: string, out: string, args: string[] = WEBP_ARGS): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('cwebp', [...args, png, '-o', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', d => (err += d));
    child.on('error', e => reject(new Error(`cwebp: ${e.message} (brew install webp)`)));
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(`cwebp exited ${code}: ${err.trim()}`))));
  });
}

/** Writes a packed card to `dir` as <anim>.webp and still.webp (PNGs on the way, removed), and card.json, its entry relative to `dir`. */
export async function writeCard(dir: string, card: PackedCard, jobs: AnimJob[]): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const pictures: [string, Rgba][] = [...[...card.strips].map(([anim, img]) => [String(anim), img] as [string, Rgba]), ['still', card.still]];
  // (six encoders at a time: cwebp's -m 6 is slow, and the machine has the cores)
  for (let i = 0; i < pictures.length; i += 6) {
    await Promise.all(pictures.slice(i, i + 6).map(async ([name, img]) => {
      const png = join(dir, `${name}.png`);
      await writeFile(png, encodePng(img));
      await toWebp(png, join(dir, `${name}.webp`));
      await rm(png);
    }));
  }
  await writeFile(join(dir, 'card.json'), `${JSON.stringify(cardEntry(jobs, '.'), null, 2)}\n`);
}

/** Reads a card's entry back (writeCard's card.json). */
export async function readCardEntry(dir: string): Promise<CardEntry> {
  return JSON.parse(await readFile(join(dir, 'card.json'), 'utf8')) as CardEntry;
}

/** A crew member's muzzle, by direction (presentation.yaml art.phaser.muzzles): pixels right of and above the feet at full size, and the frame. */
export type MuzzleRow = [number, number, number];

/** The muzzles a render measured (done.json: by firing anim, the emitter's offset from the feet in cell pixels), in the scene's pixels. */
export function muzzleTable(done: { muzzles?: Record<string, [number, number, number]> }, base: number = FIRE): MuzzleRow[] {
  const rows: MuzzleRow[] = [];
  for (let d = 0; d < 12; d++) {
    const m = done.muzzles?.[String(base + d)];
    rows.push(m ? [Math.round(m[0] / RENDER.scale), Math.round(m[1] / RENDER.scale), m[2]] : [0, Math.round(RENDER.cell[1] * 0.55 / RENDER.scale), FIRE_MUZZLE_FRAME]);
  }
  return rows;
}

/** The render's portrait frame and measured muzzles, beside the card: portrait.webp (lossless) and muzzles.json. */
export async function writeExtras(frames: string, card: string): Promise<void> {
  const portrait = join(frames, `${PORTRAIT_ANIM}_0.png`);
  if (existsSync(portrait)) await toWebp(portrait, join(card, 'portrait.webp'), ['-lossless', '-exact', '-quiet']);
  const done = JSON.parse(await readFile(join(frames, 'done.json'), 'utf8'));
  if (done.muzzles && Object.keys(done.muzzles).length) await writeFile(join(card, 'muzzles.json'), `${JSON.stringify(muzzleTable(done))}\n`);
  // (the rifle's, where the card has it)
  if (done.muzzles?.[String(RIFLE.fire)]) await writeFile(join(card, 'rifle_muzzles.json'), `${JSON.stringify(muzzleTable(done, RIFLE.fire))}\n`);
  if (done.hands && existsSync(join(card, 'card.json'))) await writeFile(join(card, 'card.json'), `${JSON.stringify(withHands(await readCardEntry(card), done.hands), null, 2)}\n`);
}

/** The card's entry with each animation's hand track (done.json's `hands`, by anim) where the render measured one. */
export function withHands(entry: CardEntry, hands: Record<string, HandTrack>): CardEntry {
  const anims = { ...entry.anims };
  for (const [anim, track] of Object.entries(hands)) if (anims[anim] && track.length === anims[anim]!.frames) anims[anim] = { ...anims[anim]!, hand: track.map(p => (p ? [p[0], p[1]] : null)) };
  return { ...entry, anims };
}

/**
 * A character's finish, its palette from the first frame of each of its animations as drawn: a retro one's (which wins), an afu
 * one's (from the frames as toned), or none.
 */
export function finishOf(c: Character, dir: string, jobs: AnimJob[], read: (path: string) => Uint8Array): Finish | undefined {
  const firsts = () => jobs.map(j => decodePng(read(join(dir, `${j.anim}_0.png`))));
  if (c.retro) return { palette: paletteOf(firsts(), c.retro.colours), diffuse: false };
  if (c.look === 'afu') return { palette: paletteOf(firsts().map(f => afuTone(f, AFU.lift, AFU.grain)), AFU.colours), diffuse: true };
  return undefined;
}
