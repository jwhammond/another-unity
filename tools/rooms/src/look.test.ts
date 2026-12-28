// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { AFU_COLOURS, afuLook } from './look';
import { CLOSED, colours, DOOR, differingOutside, FRAME_EXACT, grow, minAlpha, picture, rgbAt } from './testing/pictures';

describe('the AFU look', () => {
  it('finishes the plate and a door frame alike outside the door, so the frame lies over the plate without a seam', () => {
    const look = afuLook(CLOSED, [[FRAME_EXACT]]);
    expect(differingOutside(look(CLOSED), look(FRAME_EXACT), grow([40, 30, 12, 20], 4))).toBe(0);
  });

  it('keeps the size, at most 192 colours, every pixel opaque', () => {
    const out = afuLook(CLOSED, [])(CLOSED);
    expect([out.width, out.height]).toEqual([CLOSED.width, CLOSED.height]);
    expect(colours(out)).toBeLessThanOrEqual(192);
    expect(AFU_COLOURS).toBe(192);
    expect(minAlpha(out)).toBe(255);
    // a render with clear pixels comes out opaque too
    const clear = { ...CLOSED, data: CLOSED.data.map((v, i) => (i % 4 === 3 ? 0 : v)) };
    expect(minAlpha(afuLook(clear, [])(clear))).toBe(255);
  });

  it('takes its colours from the plate and each door\'s last frame', () => {
    // the open door's dark colour is in no picture of the plate, only in the door's last frame
    const [x, y] = [DOOR[0] + 4, DOOR[1] + 4];
    expect(rgbAt(afuLook(CLOSED, [[CLOSED, FRAME_EXACT]])(FRAME_EXACT), x, y)).toEqual([10, 10, 10]);
    expect(rgbAt(afuLook(CLOSED, [[FRAME_EXACT, CLOSED]])(FRAME_EXACT), x, y)).not.toEqual([10, 10, 10]);
    expect(rgbAt(afuLook(CLOSED, [[]])(FRAME_EXACT), x, y)).not.toEqual([10, 10, 10]);
  });

  it('works in 2×2 blocks of pixels', () => {
    const out = afuLook(CLOSED, [])(CLOSED);
    for (const [x, y] of [[0, 0], [10, 6], [158, 118]]) {
      expect(rgbAt(out, x + 1, y)).toEqual(rgbAt(out, x, y));
      expect(rgbAt(out, x, y + 1)).toEqual(rgbAt(out, x, y));
      expect(rgbAt(out, x + 1, y + 1)).toEqual(rgbAt(out, x, y));
    }
  });

  it('refuses a picture with an odd width or height, which would lose a column or a row', () => {
    expect(() => afuLook(picture(9, 8, () => [0, 0, 0]), [])).toThrow('the AFU look needs an even width and height: the picture is 9×8');
    expect(() => afuLook(CLOSED, [])(picture(160, 119, () => [0, 0, 0]))).toThrow('the AFU look needs an even width and height: the picture is 160×119');
  });
});
