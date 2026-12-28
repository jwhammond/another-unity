// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The AFU look: a room's pictures finished as the original's backgrounds were, at half size in 192 colours with an
 * ordered dither, then doubled. The dither belongs to the pixel's place, so a door frame and the plate come out alike
 * wherever their renders are alike, and a frame lies over the plate without a seam.
 */
import { dither, enlarge, paletteOf, resize, type Rgba } from '@another-unity/characters/pack';

/** How many colours the look has. */
export const AFU_COLOURS = 192;
/** How far (0-255) the ordered dither nudges a pixel before it takes its nearest colour. */
export const AFU_SPREAD = 18;

/**
 * The look for one room: its palette made from the half-size plate and the half-size last frame of each door (a door's
 * open state shows what the plate doesn't), given to every picture of the room. Each picture is halved, dithered to the
 * palette and doubled, so it keeps its size, which must be even. A room's pictures are opaque: their alpha is ignored.
 */
export function afuLook(plate: Rgba, doorFrames: Rgba[][]): (img: Rgba) => Rgba {
  const lastFrames = doorFrames.filter(frames => frames.length > 0).map(frames => half(frames[frames.length - 1]!));
  const palette = paletteOf([half(plate), ...lastFrames], AFU_COLOURS);
  return img => enlarge(dither(half(img), palette, AFU_SPREAD), 2);
}

/** The picture at half size, each pixel the mean of a 2×2 block, made opaque. */
function half(img: Rgba): Rgba {
  if (img.width % 2 || img.height % 2) throw new Error(`the AFU look needs an even width and height: the picture is ${img.width}×${img.height}`);
  // (at exactly half size, the bilinear resize samples between the four pixels of each block)
  // (resize gives a new picture, as the size changes; a 0×0 picture has no alpha to set)
  const out = resize(img, img.width / 2, img.height / 2);
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return out;
}
