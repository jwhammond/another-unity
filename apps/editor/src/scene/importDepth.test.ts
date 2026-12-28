// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import type { Projection } from '@another-unity/engine';
import { greyFromFront } from '@another-unity/engine/view/frontRows';
import { decodeGrey16, encodeGrey16, type Grey16 } from '@another-unity/engine/view/grey16';
import { NEW_FLOOR } from '../map/mapEdits';
import type { SceneDraft } from '../model/scene';
import { depthProjection, fitWarning, floorReport, frontBasis, metricFront, metricGrid, NO_DEPTH_SCENE, relativeFront, relativeGrid } from './frontMap';
import { importDepth, readDepthOriginal, type DepthIO } from './importDepth';

const RENDERED = 'a rendered depth map is a 16-bit .png or a .u16, with its .json beside it';
const FAR = 80;

/** The landing, its floor rows 300-470 across the picture. */
const draft = (): SceneDraft => ({
  id: 'away.landing',
  world: 'away',
  kind: 'walkable',
  ...NEW_FLOOR,
  entries: { arrival: { x: 320, y: 400 } },
  hotspots: [],
});

/** A width×height grey picture whose value at each pixel is `at(row, column)` of its own row and column. */
function greyOf(width: number, height: number, at: (row: number, x: number) => number): Grey16 {
  const data = new Uint16Array(width * height);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) data[j * width + i] = at(j, i);
  return { width, height, data };
}

/** An estimate of the landing: larger nearer, a pillar at columns 300-340 down to row 400. */
const estimate = greyOf(640, 480, (row, x) => 100 * Math.max(0, (x >= 300 && x <= 340 && row <= 400 ? 400 : row) - 100));

/** The landing as a camera renders it (no camera set: camera depth is ground distance), in raw 16-bit, 65535 at FAR. */
function rendered(d: SceneDraft, scale = 1, width = 640, height = 480): Uint16Array {
  const p = projectionOf(d);
  return greyOf(width, height, row => {
    const y = ((row + 0.5) * 480) / height;
    if (y <= p.params.horizonY + 1) return 65535;
    return Math.min(65535, Math.round(((scale * p.groundDistance(y)) / FAR) * 65535));
  }).data;
}

/** The scene's projection, for a scene that has one. */
const projectionOf = (d: SceneDraft): Projection => (depthProjection(d) as { projection: Projection }).projection;

const file = (name: string, bytes: Uint8Array | string) => new File([typeof bytes === 'string' ? bytes : new Uint8Array(bytes)], name);
const u16 = (raw: Uint16Array) => {
  const bytes = new Uint8Array(raw.length * 2);
  const dv = new DataView(bytes.buffer);
  raw.forEach((v, i) => dv.setUint16(2 * i, v, true));
  return bytes;
};

/** A fake DepthIO that keeps what it is sent; `pixels` gives the picture it is made with. */
function fakeIO(picture?: Grey16) {
  const sent = new Map<string, Blob>();
  const io = {
    size: vi.fn(async () => ({ width: 640, height: 480 })),
    send: vi.fn(async (path: string, f: Blob) => {
      sent.set(path, f);
      return { ok: true, problems: [] as string[] };
    }),
    bytes: async (f: Blob) => new Uint8Array(await f.arrayBuffer()),
    pixels: vi.fn(async (): Promise<Grey16> => {
      if (!picture) throw new Error('not a picture the browser can read');
      return picture;
    }),
  } satisfies DepthIO;
  const bytesSent = async (name: string) => new Uint8Array(await sent.get(`art/rooms/away/landing/${name}`)!.arrayBuffer());
  return { io, sent, bytesSent };
}

describe('importDepth: an estimated map', () => {
  it('imports an estimated map: the original as depth, the fitted rows as front.png, and the notes', async () => {
    const d = draft();
    const { io, sent, bytesSent } = fakeIO();
    const r = await importDepth('away.landing', d, 'relative', [file('depth.png', await encodeGrey16(estimate))], io);
    expect(r).toMatchObject({ ok: true, warnings: [], problems: [] });
    // (front.png first: if the original can't be sent, the original there still matches its notes)
    expect([...sent.keys()]).toEqual(['art/rooms/away/landing/front.png', 'art/rooms/away/landing/depth.png']);
    expect(r.media).toEqual(['art/rooms/away/landing/depth.png', 'art/rooms/away/landing/front.png']);
    expect(r.edits).toEqual([
      { path: ['art', 'rooms', 'away.landing', 'depth'], value: 'art/rooms/away/landing/depth.png' },
      { path: ['art', 'rooms', 'away.landing', 'front'], value: 'art/rooms/away/landing/front.png' },
    ]);
    const fitted = relativeFront(relativeGrid(estimate), d);
    expect(r.notes).toEqual({ kind: 'relative', size: [640, 480], p90: fitted.p90, samples: fitted.samples, basis: frontBasis(d) });
    expect(r.notes!.samples).toBeGreaterThan(0);
    expect(r.notes!.p90).toBeLessThan(1);
    expect((await decodeGrey16(await bytesSent('front.png'))).data).toEqual(greyFromFront(fitted.map).data);
    // (the original as it is)
    expect(await bytesSent('depth.png')).toEqual(await encodeGrey16(estimate));
    expect(io.pixels).not.toHaveBeenCalled();
  });

  it("reads a picture that isn't a grey PNG with the browser, and sends it as it is", async () => {
    const { io, bytesSent } = fakeIO(estimate);
    const r = await importDepth('away.landing', draft(), 'relative', [file('Estimate.JPEG', 'jpeg bytes')], io);
    expect(io.pixels).toHaveBeenCalledTimes(1);
    expect(r.media).toEqual(['art/rooms/away/landing/depth.jpg', 'art/rooms/away/landing/front.png']);
    expect(r.edits[0]).toEqual({ path: ['art', 'rooms', 'away.landing', 'depth'], value: 'art/rooms/away/landing/depth.jpg' });
    expect(new TextDecoder().decode(await bytesSent('depth.jpg'))).toBe('jpeg bytes');
  });

  it('warns of a poor fit', async () => {
    // a map that follows the columns, unrelated to the floor's rows
    const unrelated = greyOf(640, 480, (_row, x) => 50 * x);
    const { io } = fakeIO();
    const r = await importDepth('away.landing', draft(), 'relative', [file('depth.png', await encodeGrey16(unrelated))], io);
    expect(r.ok).toBe(true);
    expect(r.notes!.p90).toBeGreaterThan(6);
    expect(r.warnings[0]).toBe(`the depth map fits the floor to within ${r.notes!.p90} rows (90th percentile): over 6, it is unreliable and masks may be needed`);
  });

  it('warns that a scene without an open floor has nothing to fit on', async () => {
    const d: SceneDraft = { ...draft(), floor: NEW_FLOOR.floor.map(f => ({ ...f, open: false })) };
    const { io } = fakeIO();
    const r = await importDepth('away.landing', d, 'relative', [file('depth.png', await encodeGrey16(estimate))], io);
    expect(r.ok).toBe(true);
    expect(r.notes).toMatchObject({ p90: 0, samples: 0 });
    expect(r.warnings).toEqual(['the scene has no open floor to check the depth map against: its front map hides nothing']);
  });

  it('refuses more than one picture, or one the game does not take', async () => {
    const { io } = fakeIO(estimate);
    const png = file('depth.png', await encodeGrey16(estimate));
    for (const files of [[png, png], [file('depth.gif', 'gif')], [file('depth.constructor', 'x')], []]) {
      const r = await importDepth('away.landing', draft(), 'relative', files, io);
      expect(r).toEqual({ ok: false, scene: 'away.landing', media: [], edits: [], notes: null, warnings: [], problems: ['an estimated depth map is one .png, .jpg or .webp picture'] });
    }
    expect(io.send).not.toHaveBeenCalled();
  });
});

describe('importDepth: a rendered map', () => {
  it('imports a rendered .u16 with its .json as a 16-bit depth.png', async () => {
    const d = draft();
    const raw = rendered(d);
    const { io, bytesSent } = fakeIO();
    const json = JSON.stringify({ depth_far: FAR, w: 640, h: 480 });
    const r = await importDepth('away.landing', d, 'metric', [file('shot.json', json), file('shot.u16', u16(raw))], io);
    expect(r).toMatchObject({ ok: true, warnings: [], problems: [] });
    expect(r.media).toEqual(['art/rooms/away/landing/depth.png', 'art/rooms/away/landing/front.png']);
    expect(r.notes).toMatchObject({ kind: 'metric', size: [640, 480], far: 80, basis: frontBasis(d) });
    expect(r.notes!.p90).toBeLessThan(1);
    const depth = await bytesSent('depth.png');
    expect(depth[24]).toBe(16);
    expect((await decodeGrey16(depth)).data).toEqual(raw);
    const front = metricFront(metricGrid(raw, 640, 480, FAR), FAR, projectionOf(d));
    expect((await decodeGrey16(await bytesSent('front.png'))).data).toEqual(greyFromFront(front).data);
    expect(r.notes).toMatchObject(floorReport(front, d));
  });

  it('imports a rendered 16-bit .png as it is', async () => {
    const d = draft();
    const png = await encodeGrey16({ width: 640, height: 480, data: rendered(d) });
    const { io, bytesSent } = fakeIO();
    const r = await importDepth('away.landing', d, 'metric', [file('shot.png', png), file('shot.json', JSON.stringify({ depth_far: FAR }))], io);
    expect(r).toMatchObject({ ok: true, warnings: [], problems: [] });
    expect(r.notes).toMatchObject({ kind: 'metric', far: 80, size: [640, 480] });
    expect(await bytesSent('depth.png')).toEqual(png);
  });

  it("warns where the rendered depth disagrees with the floor's scale, and of pixels with no depth", async () => {
    const d = draft();
    const raw = rendered(d, 0.5);
    raw.fill(0, 0, 640 * 3);
    const { io } = fakeIO();
    const json = JSON.stringify({ depth_far: FAR, w: 640, h: 480 });
    const r = await importDepth('away.landing', d, 'metric', [file('shot.u16', u16(raw)), file('shot.json', json)], io);
    expect(r.ok).toBe(true);
    expect(r.notes!.p90).toBeGreaterThan(6);
    expect(r.warnings).toEqual([
      `the rendered depth disagrees with the floor's scale by ${r.notes!.p90} rows (90th percentile): check the scale figures and the camera`,
      "1920 of the depth map's pixels are 0 (no depth): a surface at the camera, which hides every figure there",
    ]);
  });

  it('refuses a rendered map without its .json, a click scene, and a picture that isn\'t 4:3', async () => {
    const { io } = fakeIO();
    const d = draft();
    const png = await encodeGrey16({ width: 640, height: 480, data: rendered(d) });
    const json = file('shot.json', JSON.stringify({ depth_far: FAR }));
    const refused = async (scene: SceneDraft, kind: 'metric' | 'relative', files: File[]) => {
      const r = await importDepth('away.landing', scene, kind, files, io);
      expect(r).toMatchObject({ ok: false, media: [], edits: [], notes: null });
      return r.problems;
    };
    expect(await refused(d, 'metric', [file('shot.png', png)])).toEqual([RENDERED]);
    expect(await refused(d, 'metric', [file('shot.png', png), json, json])).toEqual([RENDERED]);
    expect(await refused({ ...d, kind: 'click', scale: null, floor: [] }, 'relative', [file('depth.png', await encodeGrey16(estimate))])).toEqual([NO_DEPTH_SCENE]);
    expect(await refused({ ...d, scale: null }, 'metric', [file('shot.png', png), json])).toEqual([NO_DEPTH_SCENE]);
    const wide = await encodeGrey16(greyOf(800, 480, () => 1000));
    expect(await refused(d, 'relative', [file('depth.png', wide)])).toEqual(["800×480 is not 4:3: a depth map has the picture's shape"]);
    expect(await refused(d, 'metric', [file('shot.png', wide), json])).toEqual(["800×480 is not 4:3: a depth map has the picture's shape"]);
    const small = await encodeGrey16(greyOf(320, 240, () => 1000));
    expect(await refused(d, 'relative', [file('depth.png', small)])).toEqual(['320×240 is too small: a depth map is at least 640×480']);
    expect(io.send).not.toHaveBeenCalled();
  });

  it("refuses a .u16 whose .json has no size, a .png that isn't 16-bit, and a .json without depth_far", async () => {
    const { io } = fakeIO();
    const d = draft();
    const raw = rendered(d);
    const refused = async (files: File[]) => (await importDepth('away.landing', d, 'metric', files, io)).problems;
    expect(await refused([file('shot.u16', u16(raw)), file('shot.json', JSON.stringify({ depth_far: FAR }))])).toEqual(['a .u16 depth needs w and h in its .json']);
    // (an 8-bit grey PNG: the IHDR's bit depth is all that is read)
    const eight = await encodeGrey16({ width: 640, height: 480, data: raw });
    eight[24] = 8;
    expect(await refused([file('shot.png', eight), file('shot.json', JSON.stringify({ depth_far: FAR }))])).toEqual([RENDERED]);
    // (an interlaced one: decodeGrey16 can't read it)
    const interlaced = await encodeGrey16({ width: 640, height: 480, data: raw });
    interlaced[28] = 1;
    expect(await refused([file('shot.png', interlaced), file('shot.json', JSON.stringify({ depth_far: FAR }))])).toEqual([RENDERED]);
    expect(await refused([file('shot.png', await encodeGrey16({ width: 640, height: 480, data: raw })), file('shot.json', '{}')])).toEqual([
      "the depth's .json has no depth_far (metres at 65535)",
    ]);
    expect(await refused([file('shot.u16', u16(raw).subarray(2)), file('shot.json', JSON.stringify({ depth_far: FAR, w: 640, h: 480 }))])).toEqual([
      'shot.u16: the raw depth is 614398 bytes: 640×480 needs 614400',
    ]);
    expect(io.send).not.toHaveBeenCalled();
  });

  it("says why a map's file couldn't be read", async () => {
    const { io } = fakeIO();
    const bytes = io.bytes;
    const unreadable = vi.fn(async (f: Blob) => {
      if ((f as File).name === 'shot.png') throw new Error('the file went away');
      return bytes(f);
    });
    const r = await importDepth('away.landing', draft(), 'metric', [file('shot.png', 'x'), file('shot.json', JSON.stringify({ depth_far: FAR }))], { ...io, bytes: unreadable });
    expect(r.problems).toEqual(['shot.png: the file went away']);
  });

  it("passes on the server's refusal", async () => {
    const { io } = fakeIO();
    io.send.mockResolvedValueOnce({ ok: false, problems: ['no room'] });
    const r = await importDepth('away.landing', draft(), 'relative', [file('depth.png', await encodeGrey16(estimate))], io);
    expect(r).toMatchObject({ ok: false, notes: null, problems: ['no room'] });
    expect(io.send).toHaveBeenCalledTimes(1);
  });
});

describe('importDepth: a wide scene (Plan 43)', () => {
  /** The landing 1024 wide. */
  const wide = (): SceneDraft => ({ ...draft(), width: 1024 });

  it("takes a rendered map of the scene's shape, refused on a 640 scene", async () => {
    const d = wide();
    const raw = rendered(d, 1, 2048, 960);
    const files = () => [file('shot.json', JSON.stringify({ depth_far: FAR, w: 2048, h: 960 })), file('shot.u16', u16(raw))];
    const { io, bytesSent } = fakeIO();
    const r = await importDepth('away.landing', d, 'metric', files(), io);
    expect(r).toMatchObject({ ok: true, warnings: [], problems: [] });
    expect(r.notes).toMatchObject({ kind: 'metric', size: [2048, 960], far: 80, basis: frontBasis(d) });
    expect(r.notes!.basis).toContain('"width":1024');
    expect(r.notes!.p90).toBeLessThan(1);
    expect((await decodeGrey16(await bytesSent('depth.png'))).data).toEqual(raw);
    const front = metricFront(metricGrid(raw, 2048, 960, FAR), FAR, projectionOf(d));
    expect((await decodeGrey16(await bytesSent('front.png'))).data).toEqual(greyFromFront(front).data);

    // (Plan 39's wording on a 640 scene)
    const narrow = await importDepth('away.landing', draft(), 'metric', files(), fakeIO().io);
    expect(narrow.problems).toEqual(["2048×960 is not 4:3: a depth map has the picture's shape"]);
  });

  it("refuses a map that isn't the scene's shape, or is smaller than it", async () => {
    const { io } = fakeIO();
    const json = file('shot.json', JSON.stringify({ depth_far: FAR }));
    const refused = async (width: number, height: number, kind: 'metric' | 'relative') => {
      const png = file(kind === 'metric' ? 'shot.png' : 'depth.png', await encodeGrey16(greyOf(width, height, () => 1000)));
      const r = await importDepth('away.landing', wide(), kind, kind === 'metric' ? [png, json] : [png], io);
      expect(r).toMatchObject({ ok: false, media: [], edits: [], notes: null });
      return r.problems;
    };
    expect(await refused(1280, 960, 'metric')).toEqual(["1280×960 is not the scene's shape (1024×480)"]);
    expect(await refused(1280, 960, 'relative')).toEqual(["1280×960 is not the scene's shape (1024×480)"]);
    expect(await refused(512, 240, 'relative')).toEqual(['512×240 is too small: a depth map is at least 1024×480']);
    expect(io.send).not.toHaveBeenCalled();
  });

  it("takes a map whose shape rounds to the scene's width", async () => {
    // (a 2000×900 picture paints a scene round(480 × 2000 / 900) = 1067 wide: 2000 × 480 is not 900 × 1067)
    const d: SceneDraft = { ...draft(), width: 1067 };
    const picture = greyOf(2000, 900, row => 100 * Math.max(0, ((row + 0.5) * 480) / 900 - 100));
    const { io } = fakeIO();
    const r = await importDepth('away.landing', d, 'relative', [file('depth.png', await encodeGrey16(picture))], io);
    expect(r).toMatchObject({ ok: true, problems: [] });
    expect(r.notes).toMatchObject({ size: [2000, 900], basis: frontBasis(d) });
    expect(r.notes!.samples).toBeGreaterThan(0);
  });
});

describe('readDepthOriginal', () => {
  it('reads a grey PNG itself and anything else with the browser', async () => {
    const pixels = vi.fn(async () => estimate);
    const grey = await encodeGrey16(greyOf(4, 3, (row, x) => row * 4 + x));
    expect((await readDepthOriginal(grey, 'depth.png', pixels)).data).toEqual(Uint16Array.from({ length: 12 }, (_, i) => i));
    expect(pixels).not.toHaveBeenCalled();
    // (an RGB PNG, as ComfyUI writes: the IHDR's colour type is all that is read)
    const rgb = grey.slice();
    rgb[25] = 2;
    expect(await readDepthOriginal(rgb, 'depth.png', pixels)).toBe(estimate);
    expect(await readDepthOriginal(new Uint8Array([1, 2, 3]), 'depth.webp', pixels)).toBe(estimate);
    expect(pixels).toHaveBeenCalledTimes(2);
    expect(pixels.mock.calls[1]).toEqual([expect.objectContaining({ type: 'image/webp' })]);
  });
});

describe('fitWarning', () => {
  it("says when a depth map's fit is over 6 rows", () => {
    const notes = { size: [640, 480] as [number, number], basis: '' };
    expect(fitWarning({ ...notes, kind: 'relative', p90: 6 })).toBeNull();
    expect(fitWarning({ ...notes, kind: 'relative', p90: 6.1 })).toBe(
      'the depth map fits the floor to within 6.1 rows (90th percentile): over 6, it is unreliable and masks may be needed',
    );
    expect(fitWarning({ ...notes, kind: 'metric', far: 80, p90: 12 })).toBe(
      "the rendered depth disagrees with the floor's scale by 12 rows (90th percentile): check the scale figures and the camera",
    );
  });

  it('never calls a map with no open floor to check it on a good fit', () => {
    const notes = { size: [640, 480] as [number, number], basis: '', p90: 0, samples: 0 };
    expect(fitWarning({ ...notes, kind: 'metric', far: 80 })).toBe('the scene has no open floor to check the depth map against');
    expect(fitWarning({ ...notes, kind: 'relative' })).toBe('the scene has no open floor to check the depth map against: its front map hides nothing');
    // (notes from before samples were kept are judged by their p90)
    expect(fitWarning({ size: [640, 480], basis: '', kind: 'relative', p90: 0 })).toBeNull();
  });
});
