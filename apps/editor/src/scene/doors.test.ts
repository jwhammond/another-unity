// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parsePresentation } from '@another-unity/engine/view/package';
import { DOOR_DELAY, STRIP_MAX, defaultDoor, doorFiles, stripColumns, stripImage } from './doors';
import { addMask, type MaskValue } from './mask';
import type { DoorImport } from './roomImport';

const [A, B, C] = [1, 2, 3].map(n => new Uint8Array([n]));
const HATCH: DoorImport = { id: 'hatch', exit: 'away.landing.door_hatch', mask: 'away.landing.mask_door_hatch', rect: [300, 140, 340, 216], plateRect: [75, 35, 10, 19], frames: [A!, B!, C!] };
const doorMask = doorFiles('away.landing', HATCH).mask;
/** A wide door: 700 plate px, so seven frames side by side would be 4900 wide. */
const GATE: DoorImport = { ...HATCH, id: 'gate', plateRect: [0, 300, 700, 100], frames: Array.from({ length: 7 }, (_, i) => new Uint8Array([i])) };

/** createImageBitmap giving bitmaps of the sizes, and an OffscreenCanvas recording its size and where each bitmap is drawn. */
function stubCanvas(sizes: [number, number][]) {
  const drawn: { size: [number, number]; at: [number, number][] } = { size: [0, 0], at: [] };
  let n = 0;
  vi.stubGlobal('createImageBitmap', async () => {
    const [width, height] = sizes[n++]!;
    return { width, height, close: () => {} };
  });
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(w: number, h: number) { drawn.size = [w, h]; }
    getContext() { return { drawImage: (_: unknown, x: number, y: number) => drawn.at.push([x, y]) }; }
    async convertToBlob() { return new Blob([new Uint8Array([9])], { type: 'image/png' }); }
  });
  return drawn;
}

describe('doorFiles', () => {
  it('makes a door\'s mask, with the closed cut as its still and the opening as strip 1', () => {
    const f = doorFiles('away.landing', HATCH);
    expect(f.mask).toEqual({ object: 'away.landing.mask_door_hatch', image: 'art/rooms/away/landing/door.hatch.png', rect: [300, 140, 40, 76], depth: 216, anim: 0,
      strips: { '1': { image: 'art/rooms/away/landing/door.hatch.1.png', frames: 3, cell: [10, 19], rect: [300, 140, 40, 76], delays: [80, 80, 80], loop: false } } });
    expect(() => parsePresentation(addMask(undefined, { path: ['art', 'rooms', 'away.landing', 'masks'], value: f.mask }))).not.toThrow();
  });

  it('wraps a wide door\'s strip into rows no wider than 4096, and says its cells to a row', () => {
    expect(STRIP_MAX).toBe(4096);
    const strip = doorFiles('away.landing', GATE).mask.strips!['1']!;
    // (five 700 px cells fit in 4096, so the seven are a row of five and a row of two)
    expect(strip).toMatchObject({ frames: 7, columns: 5, cell: [700, 100] });
    expect(parsePresentation(addMask(undefined, { path: ['art', 'rooms', 'away.landing', 'masks'], value: doorFiles('away.landing', GATE).mask })).art.rooms['away.landing']!.masks[0]!.strips!['1']!.columns).toBe(5);
    // (a strip that fits in one row says nothing, as before)
    expect(doorMask.strips!['1']!.columns).toBeUndefined();
    expect(stripColumns([10, 19], 3)).toBe(3);
    expect(stripColumns([4096, 19], 3)).toBe(1);
  });

  it('refuses a door whose frames are larger than 4096, or too many rows of them', () => {
    expect(() => stripColumns([4097, 10], 1)).toThrow("a door's frames are 4097×10: a strip's cell is at most 4096×4096");
    expect(() => stripColumns([10, 4097], 1)).toThrow("a door's frames are 10×4097: a strip's cell is at most 4096×4096");
    // (2100 px cells are one to a row, and six 1000 px rows are 6000 high)
    expect(() => stripColumns([2100, 1000], 6)).toThrow("a door's 6 frames of 2100×1000 are 6 rows of 1: a strip is at most 4096×4096");
    expect(() => doorFiles('away.landing', { ...GATE, plateRect: [0, 0, 4100, 100] })).toThrow('at most 4096×4096');
  });

  it('names the files after the door, and the object after the door too', () => {
    const f = doorFiles('away.landing', HATCH);
    expect([f.still, f.strip]).toEqual(['art/rooms/away/landing/door.hatch.png', 'art/rooms/away/landing/door.hatch.1.png']);
    expect(f.object).toEqual({ id: 'away.landing.mask_door_hatch', name: 'Door hatch', screen: 'away.landing' });
    expect(DOOR_DELAY).toBe(80);
  });

  it('writes the strip\'s numbers on one line each in presentation.yaml', () => {
    const text = addMask(undefined, { path: ['art', 'rooms', 'away.landing', 'masks'], value: doorMask });
    expect(text).toContain('cell: [ 10, 19 ]');
    expect(text).toContain('delays: [ 80, 80, 80 ]');
    expect(parsePresentation(text).art.rooms['away.landing']!.masks[0]).toEqual(doorMask);
  });
});

describe('defaultDoor', () => {
  it('links an exit to the door its box covers', () => {
    expect(defaultDoor([298, 138, 342, 218], [doorMask])).toBe(doorMask.object);
    expect(defaultDoor([10, 10, 40, 40], [doorMask])).toBeNull();
  });

  it('needs the box over at least half the door, and a mask that opens', () => {
    // (the door is 40 × 76: a box over its left 20 columns covers half of it, 19 columns not)
    expect(defaultDoor([300, 140, 320, 216], [doorMask])).toBe(doorMask.object);
    expect(defaultDoor([300, 140, 319, 216], [doorMask])).toBeNull();
    const still: MaskValue = { object: 'away.landing.mask_rock', image: 'art/rooms/away/landing/mask.rock.png', rect: [300, 140, 40, 76], depth: 216 };
    expect(defaultDoor([298, 138, 342, 218], [still])).toBeNull();
  });

  it('picks the door the box covers most', () => {
    const other: MaskValue = { ...doorMask, object: 'away.landing.mask_door_vent', rect: [310, 140, 40, 76] };
    expect(defaultDoor([298, 138, 342, 218], [other, doorMask])).toBe(doorMask.object);
  });
});

describe('stripImage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses a frame that isn't the door's size, and closes the frames it read", async () => {
    const closed: number[] = [];
    const sizes = [[10, 19], [10, 19], [12, 19]];
    let n = 0;
    vi.stubGlobal('createImageBitmap', async () => {
      const i = n++;
      return { width: sizes[i]![0], height: sizes[i]![1], close: () => closed.push(i) };
    });
    const frames = [A, B, C].map(f => new Blob([f!]));
    await expect(stripImage(frames, [10, 19])).rejects.toThrow('door frame 3 is 12×19: the door is 10×19');
    expect(closed.sort()).toEqual([0, 1, 2]);
    n = 0;
    sizes[2] = [10, 19];
    await expect(stripImage(frames, [10, 20])).rejects.toThrow('door frame 1 is 10×19: the door is 10×20');
    await expect(stripImage([], [10, 19])).rejects.toThrow('at least one frame');
  });

  it('lays the frames out in one row where they fit, the first at the left', async () => {
    const drawn = stubCanvas([[10, 19], [10, 19], [10, 19]]);
    await stripImage([A, B, C].map(f => new Blob([f!])), [10, 19]);
    expect(drawn).toEqual({ size: [30, 19], at: [[0, 0], [10, 0], [20, 0]] });
  });

  it('wraps a wide door\'s frames into rows, row by row from the top left, as doorFiles\' columns say', async () => {
    const drawn = stubCanvas(Array.from({ length: 7 }, () => [700, 100]));
    await stripImage(GATE.frames.map(f => new Blob([new Uint8Array(f)])), [700, 100]);
    expect(doorFiles('away.landing', GATE).mask.strips!['1']!.columns).toBe(5);
    expect(drawn).toEqual({ size: [3500, 200], at: [[0, 0], [700, 0], [1400, 0], [2100, 0], [2800, 0], [0, 100], [700, 100]] });
  });

  it('refuses frames larger than 4096 before reading them', async () => {
    const read = vi.fn();
    vi.stubGlobal('createImageBitmap', read);
    await expect(stripImage([new Blob([A!])], [4097, 10])).rejects.toThrow("a door's frames are 4097×10: a strip's cell is at most 4096×4096");
    expect(read).not.toHaveBeenCalled();
  });
});
