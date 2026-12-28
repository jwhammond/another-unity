// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { cropImage, DOOR_MARGIN, doorCrop } from './doors';
import { afuLook } from './look';
import { CLOSED, differingOutside, DOOR, FRAME, noisy, noisyWithBlock, picture, rgbAt, withBlock } from './testing/pictures';

describe('door crops', () => {
  it('measures a door on the renders, not on the finished pictures', () => {
    // the frame is the closed render plus ±3 of render noise everywhere, and a 12×20 block that opens
    const crop = doorCrop(CLOSED, [noisyWithBlock(CLOSED, [40, 30, 12, 20])], 2);
    expect(crop).toEqual([36, 26, 20, 28]);
    const look = afuLook(CLOSED, [[FRAME]]);
    expect(differingOutside(look(CLOSED), look(FRAME), [40, 30, 12, 20])).toBeGreaterThan(0); // why: the dither flips on noise
  });

  it('gives no door when nothing changes', () => {
    expect(doorCrop(CLOSED, [noisy(CLOSED, 3), noisy(CLOSED, 3)], 2)).toBeNull();
    expect(doorCrop(CLOSED, [], 2)).toBeNull();
  });

  it('takes in every frame, grows by the margin and widens outward to whole scene pixels', () => {
    // one frame opens a strip at the door's left, the next one at its right: the crop covers both
    const frames = [withBlock(CLOSED, [41, 31, 3, 17]), withBlock(CLOSED, [48, 31, 3, 17])];
    expect(doorCrop(CLOSED, frames, 1)).toEqual([41 - DOOR_MARGIN, 31 - DOOR_MARGIN, 10 + 2 * DOOR_MARGIN, 17 + 2 * DOOR_MARGIN]);
    // at 3 plate px a scene pixel: 41-6 = 35 widens to 33, 51+6 = 57 to 57, 31-6 = 25 to 24, 48+6 = 54 to 54
    expect(doorCrop(CLOSED, frames, 3)).toEqual([33, 24, 24, 30]);
  });

  it('keeps the crop on the picture', () => {
    expect(doorCrop(CLOSED, [withBlock(CLOSED, [0, 0, 5, 5])], 2)).toEqual([0, 0, 10, 10]);
    expect(doorCrop(CLOSED, [withBlock(CLOSED, [155, 115, 5, 5])], 2)).toEqual([150, 110, 10, 10]);
    // a width that isn't a whole number of scene pixels clamps to the picture's edge
    const odd = picture(9, 9, () => [200, 200, 200]);
    expect(doorCrop(odd, [withBlock(odd, [8, 8, 1, 1])], 2)).toEqual([4, 4, 5, 5]);
  });

  it('counts only a change of more than the threshold', () => {
    const dim = picture(160, 120, (x, y) => [rgbAt(CLOSED, x, y)[0]! + 14, rgbAt(CLOSED, x, y)[1]! + 13, rgbAt(CLOSED, x, y)[2]! + 13]); // 40: not a door
    expect(doorCrop(CLOSED, [dim], 1)).toBeNull();
    const bright = picture(160, 120, (x, y) => [rgbAt(CLOSED, x, y)[0]! + 14, rgbAt(CLOSED, x, y)[1]! + 14, rgbAt(CLOSED, x, y)[2]! + 13]); // 41
    expect(doorCrop(CLOSED, [bright], 1)).toEqual([0, 0, 160, 120]);
  });

  it('refuses frames of another size and a scene pixel that isn\'t a whole number of plate pixels', () => {
    expect(() => doorCrop(CLOSED, [picture(80, 60, () => [0, 0, 0])], 2)).toThrow('a door frame is 80×60, the plate is 160×120');
    expect(() => doorCrop(CLOSED, [FRAME], 0)).toThrow('align 0 is not a whole number of plate px');
    expect(() => doorCrop(CLOSED, [FRAME], 1.5)).toThrow('align 1.5 is not a whole number of plate px');
  });
});

describe('cropping', () => {
  it('cuts the rect out of a picture', () => {
    const out = cropImage(FRAME, DOOR);
    expect([out.width, out.height]).toEqual([12, 20]);
    expect(rgbAt(out, 0, 0)).toEqual(rgbAt(FRAME, 40, 30));
    expect(rgbAt(out, 11, 19)).toEqual(rgbAt(FRAME, 51, 49));
    expect(cropImage(CLOSED, [0, 0, 160, 120]).data).toEqual(CLOSED.data);
  });

  it('refuses a rect that isn\'t on the picture', () => {
    expect(() => cropImage(CLOSED, [150, 0, 20, 10])).toThrow('the crop 150, 0, 20×10 is not on the 160×120 picture');
    expect(() => cropImage(CLOSED, [0, 0, 0, 10])).toThrow('the crop 0, 0, 0×10 is not on the 160×120 picture');
  });
});
