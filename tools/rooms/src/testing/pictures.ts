// SPDX-License-Identifier: GPL-3.0-or-later
/** Made-up renders for the look and door crop tests: a smooth closed plate, render noise, and a door that opens. */
import { blank, type Rgba } from '@another-unity/characters/pack';

type Rect = [number, number, number, number];

/** How many noisy renders have been made, so each is different and every run makes the same ones. */
let renders = 0;

/** The door's opening in the test plate: x, y, w, h. */
export const DOOR: Rect = [40, 30, 12, 20];
/** What the opening shows: dark, far from every colour of CLOSED. */
const OPEN: [number, number, number] = [10, 10, 10];

/** A 160×120 closed render: smooth gradients in every channel, so an ordered dither has edges everywhere to flip. */
export const CLOSED: Rgba = picture(160, 120, (x, y) => [60 + x, 60 + y, 100 + Math.round((x + 2 * y) / 6)]);

/** The closed render with the door's rect open. */
export const withBlock = (img: Rgba, rect: Rect): Rgba => map(img, (x, y, rgb) => (inside(x, y, rect) ? OPEN : rgb));

/** The render again, each channel off by up to ±amount, as a path tracer's noise is from one render to the next. */
export function noisy(img: Rgba, amount: number): Rgba {
  const next = random(++renders);
  return map(img, (_x, _y, rgb) => rgb.map(v => Math.max(0, Math.min(255, v + Math.round((next() * 2 - 1) * amount)))) as [number, number, number]);
}

/** A rendered frame of the door opening: the closed render plus ±3 of render noise everywhere, and the rect open. */
export const noisyWithBlock = (img: Rgba, rect: Rect): Rgba => withBlock(noisy(img, 3), rect);

/** A noisy frame of the door open at DOOR, and the same frame without noise. */
export const FRAME = noisyWithBlock(CLOSED, DOOR);
export const FRAME_EXACT = withBlock(CLOSED, DOOR);

/** The rect with n more pixels on every side. */
export const grow = ([x, y, w, h]: Rect, n: number): Rect => [x - n, y - n, w + 2 * n, h + 2 * n];

/** How many pixels outside the rect differ between two pictures of one size. */
export function differingOutside(a: Rgba, b: Rgba, rect: Rect): number {
  let n = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      if (!inside(x, y, rect) && [0, 1, 2, 3].some(c => a.data[i + c] !== b.data[i + c])) n++;
    }
  }
  return n;
}

/** How many different RGB colours a picture has. */
export function colours(img: Rgba): number {
  const seen = new Set<number>();
  for (let i = 0; i < img.data.length; i += 4) seen.add((img.data[i]! << 16) | (img.data[i + 1]! << 8) | img.data[i + 2]!);
  return seen.size;
}

/** The lowest alpha in a picture. */
export function minAlpha(img: Rgba): number {
  let min = 255;
  for (let i = 3; i < img.data.length; i += 4) min = Math.min(min, img.data[i]!);
  return min;
}

/** The colour at a pixel. */
export const rgbAt = (img: Rgba, x: number, y: number): number[] => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];

/** An opaque picture whose pixel (x, y) is rgb(x, y). */
export function picture(width: number, height: number, rgb: (x: number, y: number) => [number, number, number]): Rgba {
  const out = blank(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out.data.set([...rgb(x, y), 255], (y * width + x) * 4);
  return out;
}

function map(img: Rgba, f: (x: number, y: number, rgb: [number, number, number]) => [number, number, number]): Rgba {
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      out.data.set([...f(x, y, [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!]), img.data[i + 3]!], i);
    }
  }
  return out;
}

function inside(x: number, y: number, [rx, ry, rw, rh]: Rect): boolean {
  return x >= rx && x < rx + rw && y >= ry && y < ry + rh;
}

/** A seeded generator of numbers in [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
