// SPDX-License-Identifier: GPL-3.0-or-later
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodePng } from '@another-unity/characters/pack';
import { depthMetres, parseBundle, projectPoint } from './bundle';
import { buildBundle } from './build';
import { readBundleDir, writeBundle } from './bundleFs';
import { BOX, renderBox } from './fixture';

describe('building a bundle', () => {
  it('builds a bundle: the doors cropped from the raw frames, the floor traced, the parts agreeing', () => {
    const { files, warnings } = buildBundle(renderBox(), 'plain');
    const b = parseBundle(files);
    expect(b.meta).toMatchObject({ format: 'another-unity.room', source: 'blend', camera: 'view', look: 'plain' });
    expect(b.meta.doors).toEqual([{ id: 'hatch', rect: expect.any(Array), frames: 3 }]);
    expect(b.floor.polygons.length).toBe(1);
    expect(warnings).toEqual([]);
  });

  it('leaves out a door that never changes in the view, saying so', () => {
    const raw = renderBox();
    raw.doors.push({ id: 'behind', frames: [raw.plate, raw.plate] });
    const { files, warnings } = buildBundle(raw, 'plain');
    expect(parseBundle(files).meta.doors.map(d => d.id)).toEqual(['hatch']);
    expect(warnings).toEqual(['door behind never changes in this view: left out']);
  });

  it('crops door frames from the finished frames when the look is afu, at the rect measured on the raw ones', () => {
    const plain = parseBundle(buildBundle(renderBox([320, 240]), 'plain').files);
    const afu = parseBundle(buildBundle(renderBox([320, 240]), 'afu').files);
    expect(afu.meta.doors[0]!.rect).toEqual(plain.meta.doors[0]!.rect);
    expect(afu.meta.look).toBe('afu');
  });

  it('refuses a render whose parts disagree', () => {
    const raw = renderBox();
    raw.doors[0]!.id = 'Hatch';
    expect(() => buildBundle(raw, 'plain')).toThrow('door id "Hatch"');
  });
});

describe('the box room', () => {
  const [w, h] = [160, 120];
  const raw = renderBox([w, h]);
  const at = (img: { width: number; data: Uint8Array }, p: { x: number; y: number }) => {
    const i = (Math.floor(p.y) * img.width + Math.floor(p.x)) * 4;
    return [...img.data.subarray(i, i + 3)];
  };
  // the middle of the hatch's opening, low down, on the plate
  const doorway = projectPoint(raw.camera, [0, BOX.room.y[1], 0.5])!;

  it('looks along +y, 20° down, from where BOX puts it', () => {
    expect(raw.camera.position).toEqual(BOX.camera.position);
    expect(raw.camera.back[1]).toBeCloseTo(-Math.cos((20 * Math.PI) / 180), 12);
    expect(raw.camera.back[2]).toBeCloseTo(Math.sin((20 * Math.PI) / 180), 12);
    expect(raw.camera).toMatchObject({ yfov: 50, size: [w, h], depth: { far: 80 } });
  });

  it('shows the hatch shut on the plate and open in its last frame, and the depth with it open', () => {
    const frames = raw.doors[0]!.frames;
    expect(frames).toHaveLength(3);
    expect(at(raw.plate, doorway)).toEqual(BOX.colours.hatch);
    expect(at(frames[2]!, doorway)).not.toEqual(BOX.colours.hatch);
    // through the open doorway the depth reaches past the back wall
    const backWall = BOX.room.y[1] - raw.camera.position[1];
    expect(depthMetres({ camera: raw.camera, depth: raw.depth }, doorway.x, doorway.y)).toBeGreaterThan(backWall);
  });

  it('opens the hatch by its travel, leaving its lip in view', () => {
    const lip = projectPoint(raw.camera, [0, BOX.room.y[1], (BOX.hatch.travel + BOX.hatch.z[1]) / 2])!;
    expect(at(raw.doors[0]!.frames[2]!, lip)).toEqual(BOX.colours.hatch);
  });

  it('has floor under the room and not under the crate or through the doorway', () => {
    const { step, columns, under } = raw.floor.grid;
    expect(step).toBe(h / 120);
    const cell = (p: { x: number; y: number }) => under[Math.floor(p.y / step) * columns + Math.floor(p.x / step)];
    expect(cell(projectPoint(raw.camera, [-1, 3, 0])!)).toBe(1);
    // the crate's footprint is hidden under it; the floor beyond the doorway is the corridor's
    expect(cell(projectPoint(raw.camera, [1.3, 3.6, 0])!)).toBe(0);
    expect(cell(projectPoint(raw.camera, [0, BOX.room.y[1] + 1, 0])!)).toBe(0);
  });
});

describe('bundle folders', () => {
  const dirs: string[] = [];
  const temp = () => {
    const d = mkdtempSync(join(tmpdir(), 'au-rooms-test-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes a bundle and reads it back, replacing what was there', () => {
    const dir = join(temp(), 'box.room');
    const { files } = buildBundle(renderBox(), 'plain');
    writeBundle(dir, new Map([['meta.json', new Uint8Array([1])], ['doors/old/1.png', new Uint8Array([2])]]));
    writeBundle(dir, files);
    const back = readBundleDir(dir);
    expect([...back.keys()].sort()).toEqual([...files.keys()].sort());
    expect(decodePng(back.get('plate.png')!).width).toBe(160);
    expect(readdirSync(join(dir, 'doors'))).toEqual(['hatch']);
  });

  it('reads no hidden files', () => {
    const dir = temp();
    writeFileSync(join(dir, '.DS_Store'), 'x');
    mkdirSync(join(dir, 'doors'));
    writeFileSync(join(dir, 'doors', '.DS_Store'), 'x');
    writeFileSync(join(dir, 'meta.json'), '{}');
    expect([...readBundleDir(dir).keys()]).toEqual(['meta.json']);
  });

  it('refuses to replace a folder that holds something other than a bundle', () => {
    const dir = temp();
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    expect(() => writeBundle(dir, new Map([['meta.json', new Uint8Array([1])]]))).toThrow(`${dir} is not a room bundle (it has no meta.json): not replacing it`);
    expect(readdirSync(dir)).toEqual(['notes.txt']);
  });

  it('refuses to replace a folder that holds only hidden files', () => {
    const dir = temp();
    mkdirSync(join(dir, '.git'));
    expect(() => writeBundle(dir, new Map([['meta.json', new Uint8Array([1])]]))).toThrow(`${dir} is not a room bundle (it has no meta.json): not replacing it`);
    expect(readdirSync(dir)).toEqual(['.git']);
  });

  it('replaces a folder that holds only what the OS leaves in folders (.DS_Store, Thumbs.db)', () => {
    const dir = temp();
    writeFileSync(join(dir, '.DS_Store'), 'x');
    writeFileSync(join(dir, 'Thumbs.db'), 'x');
    writeBundle(dir, new Map([['meta.json', new Uint8Array([1])]]));
    expect(readdirSync(dir)).toEqual(['meta.json']);
  });

  it('refuses to replace a file, or a file where the bundle is written first', () => {
    const file = join(temp(), 'box.room');
    writeFileSync(file, 'mine');
    expect(() => writeBundle(file, new Map([['meta.json', new Uint8Array([1])]]))).toThrow(`${file} is a file, not a room bundle: not replacing it`);

    const dir = join(temp(), 'box.room');
    writeFileSync(`${dir}.part`, 'mine');
    expect(() => writeBundle(dir, new Map([['meta.json', new Uint8Array([1])]]))).toThrow(`${dir}.part is a file, not a part-written room bundle: not replacing it`);
    expect(readFileSync(file, 'utf8')).toBe('mine');
    expect(readFileSync(`${dir}.part`, 'utf8')).toBe('mine');
  });

  it('replaces a part folder left from a write that stopped', () => {
    const dir = join(temp(), 'box.room');
    mkdirSync(`${dir}.part`);
    writeFileSync(join(`${dir}.part`, 'stale.txt'), 'x');
    writeBundle(dir, new Map([['meta.json', new Uint8Array([1])]]));
    expect(readdirSync(dir)).toEqual(['meta.json']);
    expect(existsSync(`${dir}.part`)).toBe(false);
  });
});
