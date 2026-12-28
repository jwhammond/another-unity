// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { SceneError } from '../model/scene';
import type { YamlEdit } from '../model/yamlEdit';
import { addMask, cutMask, maskEntry, maskName, maskObjectPath, masksOf, removeMask } from './mask';

const PLATE = { width: 1280, height: 960 };
/** The entry a presentation edit puts in the masks. */
const valueOf = (e: YamlEdit) => (e as { value: unknown }).value;
const PILLAR = [{ x: 100, y: 200 }, { x: 160, y: 180 }, { x: 150, y: 300 }, { x: 110, y: 290 }];

describe('maskEntry', () => {
  it('bounds the polygon with [x, y, w, h] in 640×480 space and sorts it by its lowest row', () => {
    const m = maskEntry('away.ruins', 'pillar', PILLAR, PLATE);
    expect(m.rect).toEqual([100, 180, 60, 120]);
    expect(m.depth).toBe(300);
    // (a 640×480 plate gives the same: the rect is in the engine's pixels, not the plate's)
    expect(maskEntry('away.ruins', 'pillar', PILLAR, { width: 640, height: 480 }).rect).toEqual([100, 180, 60, 120]);
  });

  it('is an object on the scene with nothing to click, an image beside the plate and an entry in art.rooms.<screen>.masks', () => {
    const m = maskEntry('away.ruins', 'pillar', PILLAR, PLATE);
    // (no walk-to marker, look text, talk or rules: the room gets no hotspot for it, so a click never picks it; active by default, so it draws)
    expect(m.object).toEqual({ id: 'away.ruins.mask_pillar', name: 'Mask pillar', screen: 'away.ruins' });
    expect(m.media).toBe('art/rooms/away/ruins/mask.pillar.png');
    expect(m.presentationEdit).toEqual({
      path: ['art', 'rooms', 'away.ruins', 'masks'],
      value: { object: 'away.ruins.mask_pillar', image: 'art/rooms/away/ruins/mask.pillar.png', rect: [100, 180, 60, 120], depth: 300 },
    });
    expect(maskObjectPath('away.ruins', 'pillar')).toBe('objects/away/ruins/mask_pillar.yaml');
  });

  it('refuses a name that is no object slug, and a polygon with no area', () => {
    expect(() => maskEntry('away.ruins', 'Big pillar', PILLAR, PLATE)).toThrow(SceneError);
    expect(() => maskEntry('away.ruins', 'pillar', PILLAR.slice(0, 2), PLATE)).toThrow(/at least three points/);
    expect(() => maskEntry('away.ruins', 'pillar', [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 30, y: 10 }], PLATE)).toThrow(/width and a height/);
  });
});

describe('addMask', () => {
  const pillar = maskEntry('away.ruins', 'pillar', PILLAR, PLATE).presentationEdit;
  const arch = maskEntry('away.ruins', 'arch', [{ x: 300, y: 50 }, { x: 400, y: 50 }, { x: 350, y: 120 }], PLATE).presentationEdit;

  it("puts the entry in a new game's presentation.yaml in block style, the rect on one line", () => {
    expect(addMask('{}\n', pillar)).toBe([
      'art:',
      '  rooms:',
      '    away.ruins:',
      '      masks:',
      '        - object: away.ruins.mask_pillar',
      '          image: art/rooms/away/ruins/mask.pillar.png',
      '          rect: [100, 180, 60, 120]',
      '          depth: 300',
      '',
    ].join('\n'));
    expect(parse(addMask(undefined, pillar))).toEqual({ art: { rooms: { 'away.ruins': { masks: [valueOf(pillar)] } } } });
  });

  it('adds to the masks already there, keeping the plate and comments, and replaces one for the same object', () => {
    const start = '# the look\nart:\n  hails: { kessa: [a, b] }\n  rooms:\n    away.ruins:\n      plate: art/rooms/away/ruins/plate.png\n';
    const two = addMask(addMask(start, pillar), arch);
    // (the rest of the file as it was, each flow collection with its own padding)
    expect(two.startsWith('# the look\nart:\n  hails: { kessa: [a, b] }\n')).toBe(true);
    expect(parse(two)).toEqual({ art: { hails: { kessa: ['a', 'b'] }, rooms: { 'away.ruins': { plate: 'art/rooms/away/ruins/plate.png', masks: [valueOf(pillar), valueOf(arch)] } } } });
    const moved = maskEntry('away.ruins', 'pillar', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], PLATE).presentationEdit;
    expect(parse(addMask(two, moved)).art.rooms['away.ruins'].masks).toEqual([valueOf(moved), valueOf(arch)]);
  });
});

describe('masksOf and removeMask', () => {
  const pillar = maskEntry('away.ruins', 'pillar', PILLAR, PLATE).presentationEdit;
  const arch = maskEntry('away.ruins', 'arch', [{ x: 300, y: 50 }, { x: 400, y: 50 }, { x: 350, y: 120 }], PLATE).presentationEdit;
  const text = addMask(addMask('# the look\nart:\n  rooms:\n    away.ruins:\n      plate: art/rooms/away/ruins/plate.png\n', pillar), arch);

  it("reads a screen's masks from presentation.yaml, leaving out what isn't one", () => {
    expect(masksOf(parse(text), 'away.ruins')).toEqual([valueOf(pillar), valueOf(arch)]);
    expect(masksOf(parse(text), 'ship.bridge')).toEqual([]);
    expect(masksOf({ art: { rooms: { 'away.ruins': { masks: [{ object: 'x', image: 'y', rect: [1, 2], depth: 3 }, 'z'] } } } }, 'away.ruins')).toEqual([]);
    expect(masksOf(undefined, 'away.ruins')).toEqual([]);
  });

  it("names a mask by its object's last part, or its whole id when it isn't the editor's", () => {
    expect(maskName('away.ruins', 'away.ruins.mask_pillar')).toBe('pillar');
    expect(maskName('away.ruins', 'away.ruins.rock')).toBe('away.ruins.rock');
  });

  it('removes one mask, and the list with its last', () => {
    const one = removeMask(text, 'away.ruins', 'away.ruins.mask_pillar');
    expect(one.startsWith('# the look\n')).toBe(true);
    expect(parse(one).art.rooms['away.ruins'].masks).toEqual([valueOf(arch)]);
    expect(parse(removeMask(one, 'away.ruins', 'away.ruins.mask_arch')).art.rooms['away.ruins']).toEqual({ plate: 'art/rooms/away/ruins/plate.png' });
    // (one that isn't there changes nothing)
    expect(removeMask(text, 'away.ruins', 'away.ruins.mask_door')).toBe(text);
  });
});

describe('cutMask', () => {
  /** What cutMask drew: its canvas's size and the drawImage call (OffscreenCanvas stubbed: the test has no 2D canvas). */
  function stubCanvas() {
    const drawn: { size: [number, number]; image: unknown[] } = { size: [0, 0], image: [] };
    class Canvas {
      constructor(width: number, height: number) { drawn.size = [width, height]; }
      getContext() {
        return { beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {}, drawImage: (...args: unknown[]) => { drawn.image = args; } };
      }
      convertToBlob() { return Promise.resolve(new Blob()); }
    }
    vi.stubGlobal('OffscreenCanvas', Canvas);
    return drawn;
  }
  afterEach(() => { vi.unstubAllGlobals(); });
  const square = [{ x: 900, y: 300 }, { x: 940, y: 300 }, { x: 940, y: 340 }, { x: 900, y: 340 }];
  const plate = {} as ImageBitmap;

  it("cuts a wide scene's plate at the plate's pixels per scene pixel", async () => {
    const drawn = stubCanvas();
    await cutMask(plate, square, { width: 2048, height: 960 }, 1024);
    expect(drawn.size).toEqual([80, 80]);
    expect(drawn.image).toEqual([plate, -1800, -600, 2048, 960]);
  });

  it('cuts a 640 scene as before', async () => {
    const drawn = stubCanvas();
    await cutMask(plate, PILLAR, PLATE);
    expect(drawn.size).toEqual([120, 240]);
    expect(drawn.image).toEqual([plate, -200, -360, 1280, 960]);
  });
});
