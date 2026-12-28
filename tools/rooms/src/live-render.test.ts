// SPDX-License-Identifier: GPL-3.0-or-later
// Renders the box room with Blender, from a map and from a .blend, and compares each with the committed fixture.
// Heavy: runs only with ROOMS_LIVE=1 and a Blender binary (`ROOMS_LIVE=1 npx vitest run tools/rooms/src/live-render.test.ts --maxWorkers=1`).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLENDER_SCRIPTS, blenderPath, runBlender } from '../../art/src/blender';
import { parseBundle, type RoomBundle } from './bundle';
import { FIXTURE_DIR, readBundleDir } from './bundleFs';
import { BOX } from './fixture';
import { parseRenderArgs, renderRoom } from './render';
import { writeBoxMap } from './testing/boxMap';

const skip = !process.env.ROOMS_LIVE || !blenderPath();

type Point = { x: number; y: number };

/** How far p is from the segment a–b. */
function segmentDistance(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** How far p is from the nearest edge of any of the polygons. */
const outlineDistance = (p: Point, polygons: Point[][]) =>
  Math.min(...polygons.flatMap(poly => poly.map((a, i) => segmentDistance(p, a, poly[(i + 1) % poly.length]!))));

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** The rendered bundle against the committed fixture: the same camera, floor, depth and door, within a render's noise. */
function expectLikeFixture(made: RoomBundle, doorId: string): void {
  const fixture = parseBundle(readBundleDir(FIXTURE_DIR));
  const { camera } = made;
  for (const key of ['position', 'right', 'up', 'back'] as const) {
    camera[key].forEach((v, i) => expect(Math.abs(v - fixture.camera[key][i]!), `${key}[${i}]`).toBeLessThanOrEqual(1e-4));
  }
  expect(Math.abs(camera.yfov - fixture.camera.yfov)).toBeLessThanOrEqual(1e-4);
  expect(camera.size).toEqual(fixture.camera.size);
  expect(camera.depth.far).toBe(fixture.camera.depth.far);

  expect(made.floor.polygons.length).toBe(fixture.floor.polygons.length);
  expect(Math.abs(made.floor.height - fixture.floor.height)).toBeLessThanOrEqual(1e-3);
  for (const p of made.floor.polygons.flat()) expect(outlineDistance(p, fixture.floor.polygons), `floor vertex ${p.x}, ${p.y}`).toBeLessThanOrEqual(1.5);

  const metres = camera.depth.far / 65535;
  const differences = Array.from(made.depth, (v, i) => Math.abs(v - fixture.depth[i]!) * metres);
  expect(median(differences)).toBeLessThanOrEqual(0.02);

  expect(made.meta.doors.length).toBe(1);
  const [door] = made.meta.doors;
  expect(door!.id).toBe(doorId);
  expect(door!.frames).toBe(3);
  door!.rect.forEach((v, i) => expect(Math.abs(v - fixture.meta.doors[0]!.rect[i]!), `door rect[${i}]`).toBeLessThanOrEqual(1));
}

describe.skipIf(skip)('live room renders', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'au-rooms-live-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('renders the box map like the committed fixture', async () => {
    const map = writeBoxMap(join(dir, 'game'));
    const o = parseRenderArgs([map, '--camera', 'view', '--size', '160x120', '--door-steps', '3', '--out', join(dir, 'map.room')], dir);
    const { out, warnings } = await renderRoom(o);
    expect(warnings).toEqual([]);
    const made = parseBundle(readBundleDir(out));
    expect(made.meta.source).toBe('bsp');
    expectLikeFixture(made, 'door1');
  }, 300_000);

  it('renders the box .blend like the committed fixture', async () => {
    const blend = join(dir, 'box.blend');
    await runBlender(join(BLENDER_SCRIPTS, 'rooms', 'box_scene.py'), blend, BOX as unknown as Record<string, unknown>);
    const o = parseRenderArgs([blend, '--camera', BOX.camera.name, '--size', '160x120', '--door-steps', '3', '--out', join(dir, 'blend.room')], dir);
    const { out, warnings } = await renderRoom(o);
    expect(warnings).toEqual([]);
    const made = parseBundle(readBundleDir(out));
    expect(made.meta.source).toBe('blend');
    expectLikeFixture(made, BOX.hatch.id);
  }, 300_000);

  it('traces the floor of a room kept in a collection hidden with its eye, and takes a door under a parent that has no action', async () => {
    const blend = join(dir, 'box-hidden.blend');
    await runBlender(join(BLENDER_SCRIPTS, 'rooms', 'box_scene.py'), blend, { ...BOX, eyeHidden: true, doorFrame: true });
    const o = parseRenderArgs([blend, '--camera', BOX.camera.name, '--size', '160x120', '--door-steps', '3', '--out', join(dir, 'hidden.room')], dir);
    const { out, warnings } = await renderRoom(o);
    expect(warnings).toEqual(['door frame has no action to open it: left out']);
    expectLikeFixture(parseBundle(readBundleDir(out)), BOX.hatch.id);
  }, 300_000);
});
