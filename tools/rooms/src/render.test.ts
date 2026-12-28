// SPDX-License-Identifier: GPL-3.0-or-later
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseBundle } from './bundle';
import type { RawRender } from './build';
import { readBundleDir } from './bundleFs';
import { renderBox } from './fixture';
import { writeBoxMap } from './testing/boxMap';
import { parseRenderArgs, readRaw, renderParams, renderRoom, writeRaw } from './render';

const TMP = mkdtempSync(join(tmpdir(), 'au-rooms-test-'));
const OUT = join(TMP, 'box-view.room');
// (the scene the fake Blender is said to open: renderRoom checks the source is there)
writeFileSync(join(TMP, 'box.blend'), '');
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** A stand-in for runBlender that copies a work directory the raw render was written into. */
function fakeBlender(raw: RawRender) {
  const made = mkdtempSync(join(TMP, 'made-'));
  writeRaw(made, raw);
  return vi.fn(async (_script: string, out: string, _params: Record<string, unknown>, deps?: { log?: (line: string) => void }) => {
    deps?.log?.('Fra:1 Mem:12.00M | Rendering');
    deps?.log?.('render_room: plate');
    cpSync(made, out, { recursive: true });
    return { seconds: 0, version: 'fake' };
  });
}

describe('rooms render', () => {
  it('reads the command\'s arguments, with its defaults', () => {
    expect(parseRenderArgs(['scenes/bay.blend', '--camera', 'door_view'], '/w')).toMatchObject({
      source: '/w/scenes/bay.blend', camera: 'door_view', out: '/w/scenes/bay-door_view.room', size: [1280, 960], look: 'plain', doorSteps: 6, far: 80, unit: 0.0254,
    });
    expect(parseRenderArgs(['m/maps/lab.bsp', '--camera', 'v', '--look', 'afu', '--size', '2048x960'], '/w')).toMatchObject({ assets: '/w/m', look: 'afu', size: [2048, 960] });
    expect(() => parseRenderArgs(['x.map', '--camera', 'v'], '/w')).toThrow('x.map: render a .blend scene or a compiled .bsp map (compile a .map with q3map2 first)');
    expect(() => parseRenderArgs(['x.blend'], '/w')).toThrow('--camera names the camera to render from');
    expect(() => parseRenderArgs(['x.blend', '--camera', 'v', '--size', '1000x960'], '/w')).toThrow('--size 1000x960: at least 4:3, with an even width and height');
    expect(() => parseRenderArgs(['x.blend', '--camera', 'v', '--size', '1281x960'], '/w')).toThrow('--size 1281x960: at least 4:3, with an even width and height');
    expect(() => parseRenderArgs(['x.blend', '--camera', 'v', '--size', '1280x961'], '/w')).toThrow('--size 1280x961: at least 4:3, with an even width and height');
  });

  it('takes the rest of its options, and refuses what it can\'t use', () => {
    expect(parseRenderArgs(['a.blend', '--camera', 'v', '--out', 'o/a.room', '--floor-height', '-0.5', '--door-steps', '3', '--far', '40'], '/w'))
      .toMatchObject({ out: '/w/o/a.room', floorHeight: -0.5, doorSteps: 3, far: 40 });
    expect(parseRenderArgs(['lab.bsp', '--camera', 'v', '--assets', '/data', '--unit', '0.03'], '/w')).toMatchObject({ assets: '/data', unit: 0.03 });
    expect(() => parseRenderArgs(['lab.bsp', '--camera', 'v'], '/w')).toThrow('lab.bsp is not in a maps folder: say where its textures are with --assets');
    expect(() => parseRenderArgs(['a.blend', '--camera', 'v', '--assets', '/data'], '/w')).toThrow('--assets is for a .bsp map');
    expect(() => parseRenderArgs(['a.blend', '--camera', 'v', '--look', 'shiny'], '/w')).toThrow('--look shiny: plain or afu');
    expect(() => parseRenderArgs(['a.blend', '--camera', 'v', '--door-steps', '0'], '/w')).toThrow('--door-steps 0: a whole number, 1 or more');
    expect(() => parseRenderArgs(['a.blend', '--camera', 'v', '--far', 'x'], '/w')).toThrow('--far x: a distance in metres, more than 0');
    expect(() => parseRenderArgs(['a.blend', '--camera', 'v', '--spin'], '/w')).toThrow('--spin: not an option of rooms render');
    expect(() => parseRenderArgs(['a.blend', '--camera'], '/w')).toThrow('--camera needs a value');
    expect(() => parseRenderArgs(['a.blend', '--camera', 'v', '--camera', 'w'], '/w')).toThrow('--camera is given twice');
    expect(() => parseRenderArgs(['--camera', 'v'], '/w')).toThrow('usage: npm run rooms -- render');
  });

  it('hands Blender the grid at 4 scene px a cell, and the map\'s scene for a .bsp', () => {
    const blend = parseRenderArgs(['bay.blend', '--camera', 'v', '--floor-height', '0.25'], '/w');
    expect(renderParams(blend, '/work')).toEqual({
      input: 'blend', source: '/w/bay.blend', camera: 'v', size: [1280, 960], far: 80, doorSteps: 6, floorHeight: 0.25, grid: { step: 8, columns: 160, rows: 120 },
    });
    const bsp = parseRenderArgs(['m/maps/lab.bsp', '--camera', 'v', '--size', '2048x960'], '/w');
    expect(renderParams(bsp, '/work')).toEqual({
      input: 'bsp', source: '/work/scene.json', camera: 'v', size: [2048, 960], far: 80, doorSteps: 6, grid: { step: 8, columns: 256, rows: 120 },
    });
  });

  it('reads back the raw render it writes', () => {
    const raw = renderBox();
    const dir = mkdtempSync(join(TMP, 'raw-'));
    writeRaw(dir, raw);
    const back = readRaw(dir, parseRenderArgs(['box.blend', '--camera', 'view', '--size', '160x120'], TMP));
    expect(back.source).toBe('blend');
    expect(back.cameraName).toBe('view');
    expect(back.camera).toEqual(raw.camera);
    expect(back.plate).toEqual(raw.plate);
    expect(back.depth).toEqual(raw.depth);
    expect(back.floor).toEqual(raw.floor);
    expect(back.doors).toEqual(raw.doors);
    expect(back.warnings).toEqual([]);
  });

  it('passes on what the render left out as the bundle\'s warnings', async () => {
    const left = 'door frame has no action to open it: left out';
    const dir = mkdtempSync(join(TMP, 'raw-'));
    writeRaw(dir, { ...renderBox(), warnings: [left] });
    const o = parseRenderArgs(['box.blend', '--camera', 'view', '--size', '160x120', '--out', join(TMP, 'noted.room')], TMP);
    expect(readRaw(dir, o).warnings).toEqual([left]);
    const { warnings } = await renderRoom(o, { run: fakeBlender({ ...renderBox(), warnings: [left] }) });
    expect(warnings).toEqual([left]);
    writeFileSync(join(dir, 'warnings.json'), '{"door": 1}');
    expect(() => readRaw(dir, o)).toThrow('warnings.json: a list of strings');
  });

  it('refuses a raw render whose files don\'t agree', () => {
    const dir = mkdtempSync(join(TMP, 'raw-'));
    writeRaw(dir, { ...renderBox(), depth: new Uint16Array(10) });
    const o = parseRenderArgs(['box.blend', '--camera', 'view'], TMP);
    expect(() => readRaw(dir, o)).toThrow('depth.u16 is 20 bytes: 160×120 needs 38400');
    const gap = mkdtempSync(join(TMP, 'raw-'));
    writeRaw(gap, renderBox());
    rmSync(join(gap, 'doors', 'hatch', '2.png'));
    expect(() => readRaw(gap, o)).toThrow('doors/hatch has frames 1, 3: they must run from 1 with none missing');
  });

  it('renders through Blender into a work directory and builds the bundle from it', async () => {
    const run = fakeBlender(renderBox());
    const lines: string[] = [];
    const { out, warnings } = await renderRoom(parseRenderArgs(['box.blend', '--camera', 'view', '--size', '160x120', '--out', OUT], TMP), { run, log: l => lines.push(l) });
    expect(out).toBe(OUT);
    expect(warnings).toEqual([]);
    expect(lines).toEqual(['plate']);
    expect(parseBundle(readBundleDir(out)).meta.camera).toBe('view');
    // (4 scene px is 1 plate px at 160×120)
    expect(run.mock.calls[0]![2]).toMatchObject({ input: 'blend', grid: { step: 1, columns: 160, rows: 120 } });
    const work = run.mock.calls[0]![1];
    expect(work).toMatch(/au-rooms-/);
    expect(existsSync(work)).toBe(false);
  });

  it('keeps the work directory and names it when Blender fails', async () => {
    const run = vi.fn(async () => {
      throw new Error('blender exited 1 running render_room.py:\nRuntimeError: no camera named view');
    });
    const o = parseRenderArgs(['box.blend', '--camera', 'view', '--out', join(TMP, 'failed.room')], TMP);
    const failed = renderRoom(o, { run });
    await expect(failed).rejects.toThrow(/no camera named view \(work files kept in (.*au-rooms-[^)]+)\)$/);
    const work = (run.mock.calls[0] as unknown as [string, string])[1];
    expect(existsSync(work)).toBe(true);
    rmSync(work, { recursive: true, force: true });
    expect(existsSync(join(TMP, 'failed.room'))).toBe(false);
  });

  it('refuses a source that isn\'t there, before making a work directory', async () => {
    const run = vi.fn();
    await expect(renderRoom(parseRenderArgs(['gone.blend', '--camera', 'view'], TMP), { run })).rejects.toThrow(`${join(TMP, 'gone.blend')}: no such file`);
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses an out it couldn\'t write the bundle to, before Blender runs', async () => {
    const taken = mkdtempSync(join(TMP, 'taken-'));
    writeFileSync(join(taken, 'notes.txt'), 'mine');
    const run = vi.fn();
    await expect(renderRoom(parseRenderArgs(['box.blend', '--camera', 'view', '--out', taken], TMP), { run }))
      .rejects.toThrow(`${taken} is not a room bundle (it has no meta.json): not replacing it`);
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps the work directory when the render can\'t be made into a bundle', async () => {
    const raw = renderBox();
    raw.doors[0]!.id = 'Hatch';
    const run = fakeBlender(raw);
    const o = parseRenderArgs(['box.blend', '--camera', 'view', '--size', '160x120', '--out', join(TMP, 'bad.room')], TMP);
    await expect(renderRoom(o, { run })).rejects.toThrow(/door id "Hatch".*\(work files kept in /);
    const work = run.mock.calls[0]![1];
    expect(existsSync(join(work, 'plate.png'))).toBe(true);
    rmSync(work, { recursive: true, force: true });
  });

  it('exports a map\'s scene into the work directory before Blender runs', async () => {
    const root = mkdtempSync(join(TMP, 'map-'));
    writeBoxMap(root);
    const seen: string[] = [];
    const run = vi.fn(async (_script: string, out: string, params: Record<string, unknown>) => {
      seen.push(...['scene.json', 'geometry.bin', 'lightmaps/lm0.png'].filter(f => existsSync(join(out, f))));
      expect(params).toMatchObject({ input: 'bsp', source: join(out, 'scene.json') });
      throw new Error('stop here');
    });
    const o = parseRenderArgs([join(root, 'maps', 'box.bsp'), '--camera', 'view'], TMP);
    await expect(renderRoom(o, { run })).rejects.toThrow(/stop here/);
    expect(seen).toEqual(['scene.json', 'geometry.bin', 'lightmaps/lm0.png']);
    rmSync(run.mock.calls[0]![1], { recursive: true, force: true });
  });
});
