// SPDX-License-Identifier: GPL-3.0-or-later
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { characterTemplate, fit, inLook, LOOKBOOK_GROUND, LOOKBOOK_LOOKS, lookbookSheet, newCharacter, previewJob, stampOf } from './lookbook';
import { blank, type Rgba } from './pack';
import { characterSchema, ENEMY_ANIM, RENDER, STILL_ANIM, type Character } from './spec';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'au-lookbook-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const base = (): Character => characterSchema.parse(parse(characterTemplate('dr-sela')));
const solid = (w: number, h: number, rgb: [number, number, number]): Rgba => {
  const img = blank(w, h);
  for (let i = 0; i < w * h; i++) img.data.set([...rgb, 255], i * 4);
  return img;
};
const px = (img: Rgba, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

describe('a character file', () => {
  it('starts from a template that parses as it is, its id and name from the file', () => {
    const c = base();
    expect(c.id).toBe('dr-sela');
    expect(c.name).toBe('Dr Sela');
    expect(c.uniform.style).toBe('duty');
  });
  it('may name a PNG reference', () => {
    expect(characterSchema.safeParse({ ...base(), ref: 'ref/sela.png' }).success).toBe(true);
    expect(characterSchema.safeParse({ ...base(), ref: 'ref/sela.jpg' }).success).toBe(false);
  });
  it('is written new, never over another', () => {
    const p = join(dir, 'sela.yaml');
    newCharacter(p);
    expect(characterSchema.parse(parse(readFileSync(p, 'utf8'))).id).toBe('sela');
    expect(() => newCharacter(p)).toThrow(/already exists/);
    expect(() => newCharacter(join(dir, 'Bad_Id.yaml'))).toThrow(/an id is/);
  });
});

describe('a lookbook', () => {
  it('draws retro as comic with the file\'s own finish or the default', () => {
    expect(inLook(base(), 'toon')).toMatchObject({ look: 'toon' });
    expect(inLook({ ...base(), retro: { colours: 16, pixel: 3 } }, 'toon').retro).toBeUndefined();
    expect(inLook(base(), 'retro')).toMatchObject({ look: 'comic', retro: { colours: 24, pixel: 2 } });
    expect(inLook({ ...base(), retro: { colours: 16, pixel: 3 } }, 'retro').retro).toEqual({ colours: 16, pixel: 3 });
  });
  it('draws afu as its own look, without a retro finish', () => {
    expect(LOOKBOOK_LOOKS).toContain('afu');
    expect(inLook({ ...base(), retro: { colours: 16, pixel: 3 } }, 'afu')).toMatchObject({ look: 'afu' });
    expect(inLook({ ...base(), retro: { colours: 16, pixel: 3 } }, 'afu').retro).toBeUndefined();
  });
  it('shows the card\'s still: a crew member\'s front stand, an enemy\'s idle', () => {
    expect(previewJob(base())).toMatchObject({ anim: STILL_ANIM, action: 'stand', frames: 1 });
    expect(previewJob({ ...base(), enemy: { clock: 7, weapon: 'arm', turns: false } })).toMatchObject({ anim: ENEMY_ANIM.idle, clock: 7, frames: 1 });
  });
  it('re-renders only when the character or the scripts change', () => {
    const s = join(dir, 'figure.py');
    writeFileSync(s, 'a');
    const one = stampOf(inLook(base(), 'lit'), [s]);
    expect(stampOf(inLook(base(), 'lit'), [s])).toBe(one);
    expect(stampOf(inLook(base(), 'toon'), [s])).not.toBe(one);
    writeFileSync(s, 'b');
    expect(stampOf(inLook(base(), 'lit'), [s])).not.toBe(one);
  });
  it('fits a reference into a cell keeping its shape', () => {
    const f = fit(solid(100, 100, [255, 0, 0]), 200, 400);
    expect([f.width, f.height]).toEqual([200, 400]);
    expect(px(f, 100, 200)).toEqual([255, 0, 0, 255]);
    expect(px(f, 100, 50)[3]).toBe(0);
  });
  it('lays out a column per character, references on top, a row per look, blanks where a render failed', () => {
    const [w, h] = RENDER.cell;
    const sheet = lookbookSheet([
      { ref: solid(w, h, [255, 0, 0]), looks: [solid(w, h, [0, 255, 0]), undefined] },
      { looks: [solid(w, h, [0, 0, 255]), solid(w, h, [9, 9, 9])] },
    ]);
    expect([sheet.width, sheet.height]).toEqual([2 * w, 3 * h]);
    expect(px(sheet, 10, 10)).toEqual([255, 0, 0, 255]);
    expect(px(sheet, w + 10, 10)).toEqual([...LOOKBOOK_GROUND, 255]);
    expect(px(sheet, 10, h + 10)).toEqual([0, 255, 0, 255]);
    expect(px(sheet, 10, 2 * h + 10)).toEqual([...LOOKBOOK_GROUND, 255]);
    expect(px(sheet, w + 10, 2 * h + 10)).toEqual([9, 9, 9, 255]);
    expect(lookbookSheet([{ looks: [solid(w, h, [1, 2, 3])] }]).height).toBe(h);
  });
});
