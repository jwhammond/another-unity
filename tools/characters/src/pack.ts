// SPDX-License-Identifier: GPL-3.0-or-later
import { PNG } from 'pngjs';

/** An RGBA picture, row by row from the top. */
export interface Rgba { width: number; height: number; data: Uint8Array }

export function decodePng(bytes: Uint8Array): Rgba {
  const png = PNG.sync.read(Buffer.from(bytes));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

export function encodePng(img: Rgba): Uint8Array {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data);
  return new Uint8Array(PNG.sync.write(png));
}

export function blank(width: number, height: number): Rgba {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

/** `top` over `bottom` (the same size), straight alpha. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const out = blank(top.width, top.height);
  for (let i = 0; i < top.width * top.height; i++) {
    const ta = top.data[i * 4 + 3]! / 255;
    const ba = bottom.data[i * 4 + 3]! / 255;
    const a = ta + ba * (1 - ta);
    for (let c = 0; c < 3; c++) out.data[i * 4 + c] = a > 0 ? Math.round((top.data[i * 4 + c]! * ta + bottom.data[i * 4 + c]! * ba * (1 - ta)) / a) : 0;
    out.data[i * 4 + 3] = Math.round(a * 255);
  }
  return out;
}

/**
 * A shadow on the floor under the feet: an ellipse `rx` by `ry` pixels at (cx, cy) of black on every other `dither`-pixel block, in a
 * checkerboard, as a pre-rendered sprite's dithered shadow is. The figure is drawn over it (withShadow).
 */
export function footShadow(width: number, height: number, cx: number, cy: number, rx: number, ry: number, dither = 2): Rgba {
  const img = blank(width, height);
  for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(height, Math.ceil(cy + ry)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(width, Math.ceil(cx + rx)); x++) {
      const d = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
      if (d >= 1 || (Math.floor(x / dither) + Math.floor(y / dither)) % 2 === 1) continue;
      img.data[(y * width + x) * 4 + 3] = 255;
    }
  }
  return img;
}

/** A frame with its foot shadow under it: the feet at (feet[0], feet[1]) as fractions of the frame, the shadow about a stride wide. */
export function withShadow(frame: Rgba, feet: [number, number], dither = 2): Rgba {
  // (sized by the frame's height, the figure's scale, so a wider cell doesn't widen it)
  const rx = frame.height * 0.08;
  return over(frame, footShadow(frame.width, frame.height, frame.width * feet[0], frame.height * feet[1], rx, rx * 0.26, dither));
}

/** A picture `n` times bigger, each pixel a block (no smoothing). */
export function enlarge(img: Rgba, n: number): Rgba {
  const out = blank(img.width * n, img.height * n);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) out.data.set(img.data.subarray(((Math.floor(y / n) * img.width) + Math.floor(x / n)) * 4, ((Math.floor(y / n) * img.width) + Math.floor(x / n)) * 4 + 4), (y * out.width + x) * 4);
  }
  return out;
}

/** Frames of one size into a strip, `columns` to a row (the strip wraps into rows when there are more). */
export function strip(frames: Rgba[], columns: number): Rgba {
  const { width: w, height: h } = frames[0]!;
  if (frames.some(f => f.width !== w || f.height !== h)) throw new Error('every frame of a strip is the same size');
  const cols = Math.min(columns, frames.length);
  const rows = Math.ceil(frames.length / cols);
  const out = blank(cols * w, rows * h);
  frames.forEach((f, k) => {
    const ox = (k % cols) * w;
    const oy = Math.floor(k / cols) * h;
    for (let y = 0; y < h; y++) out.data.set(f.data.subarray(y * w * 4, (y + 1) * w * 4), ((oy + y) * out.width + ox) * 4);
  });
  return out;
}

/** The inverse of strip: a strip's cells, left to right and top to bottom. */
export function cells(img: Rgba, cell: [number, number], count: number): Rgba[] {
  const [w, h] = cell;
  const cols = Math.floor(img.width / w);
  return Array.from({ length: count }, (_, k) => {
    const out = blank(w, h);
    const ox = (k % cols) * w;
    const oy = Math.floor(k / cols) * h;
    for (let y = 0; y < h; y++) out.data.set(img.data.subarray(((oy + y) * img.width + ox) * 4, ((oy + y) * img.width + ox + w) * 4), y * w * 4);
    return out;
  });
}

/** Bilinear resize, for a restyled strip that came back from ComfyUI at another size. */
export function resize(img: Rgba, width: number, height: number): Rgba {
  if (img.width === width && img.height === height) return img;
  const out = blank(width, height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(img.height - 1, Math.max(0, ((y + 0.5) * img.height) / height - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(img.width - 1, Math.max(0, ((x + 0.5) * img.width) / width - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const fx = sx - x0;
      for (let c = 0; c < 4; c++) {
        const p = (yy: number, xx: number) => img.data[(yy * img.width + xx) * 4 + c]!;
        out.data[(y * width + x) * 4 + c] = Math.round((p(y0, x0) * (1 - fx) + p(y0, x1) * fx) * (1 - fy) + (p(y1, x0) * (1 - fx) + p(y1, x1) * fx) * fy);
      }
    }
  }
  return out;
}

/** The colours of `colours` with the alpha of `shape` (the same size): a restyled picture cut to the render's silhouette. */
export function withAlphaOf(colours: Rgba, shape: Rgba): Rgba {
  const out = blank(shape.width, shape.height);
  for (let i = 0; i < shape.width * shape.height; i++) {
    for (let c = 0; c < 3; c++) out.data[i * 4 + c] = colours.data[i * 4 + c]!;
    out.data[i * 4 + 3] = shape.data[i * 4 + 3]!;
  }
  return out;
}

/** A picture flattened onto a solid colour: what an image-to-image model is given (it has no alpha). */
export function flatten(img: Rgba, rgb: [number, number, number]): Rgba {
  const ground = blank(img.width, img.height);
  for (let i = 0; i < img.width * img.height; i++) ground.data.set([...rgb, 255], i * 4);
  return over(img, ground);
}

/** A picture's colours: RGB triples. */
export type Palette = [number, number, number][];

/**
 * The `n` colours that best stand for the opaque pixels of the pictures (median cut: the box of colours with the widest spread is
 * split at its median along that channel until there are `n`, each then its mean).
 */
export function paletteOf(images: Rgba[], n: number): Palette {
  const px: [number, number, number][] = [];
  for (const img of images) {
    for (let i = 0; i < img.width * img.height; i++) {
      if (img.data[i * 4 + 3]! >= 128) px.push([img.data[i * 4]!, img.data[i * 4 + 1]!, img.data[i * 4 + 2]!]);
    }
  }
  if (px.length === 0) return [[0, 0, 0]];
  const spread = (box: typeof px): [number, number] => {
    let best = 0, ch = 0;
    for (let c = 0; c < 3; c++) {
      let lo = 255, hi = 0;
      for (const p of box) { lo = Math.min(lo, p[c]!); hi = Math.max(hi, p[c]!); }
      if (hi - lo > best) { best = hi - lo; ch = c; }
    }
    return [best, ch];
  };
  const boxes = [px];
  while (boxes.length < n) {
    let pick = -1, widest = 0, channel = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      const [w, ch] = spread(b);
      if (w > widest) { widest = w; pick = i; channel = ch; }
    });
    if (pick < 0) break;
    const box = boxes[pick]!.sort((a, b) => a[channel]! - b[channel]!);
    const mid = box.length >> 1;
    boxes.splice(pick, 1, box.slice(0, mid), box.slice(mid));
  }
  return boxes.map(b => {
    const sum = b.reduce((s, p) => [s[0]! + p[0], s[1]! + p[1], s[2]! + p[2]], [0, 0, 0]);
    return [Math.round(sum[0]! / b.length), Math.round(sum[1]! / b.length), Math.round(sum[2]! / b.length)] as [number, number, number];
  });
}

/** The 4x4 Bayer matrix's thresholds, 0 to 15. */
/**
 * The afu look's tone: the shadows lifted so black is a charcoal `lift` (a toe: the lift fades out by the light tones, so faces and
 * colours keep their contrast), plus a grain of `grain` spread that belongs to the pixel's place (a hash of x and y), so it holds
 * still from frame to frame rather than boiling. The alpha is kept.
 */
export function afuTone(img: Rgba, lift = 48, grain = 10): Rgba {
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      const g = (((h ^ (h >>> 16)) >>> 0) / 2 ** 32 - 0.5) * grain;
      for (let k = 0; k < 3; k++) {
        const v = img.data[i + k]!;
        out.data[i + k] = Math.max(0, Math.min(255, Math.round(v + lift * (1 - v / 255) ** 2 + g)));
      }
      out.data[i + 3] = img.data[i + 3]!;
    }
  }
  return out;
}

/**
 * The picture in the palette's colours by Floyd-Steinberg error diffusion: each pixel's miss is passed on to its neighbours still to
 * come, so a gradient becomes a fine scatter of colours in proportion. Only the pixels a hard edge keeps (alpha 128 and up) take
 * part; the rest are clear.
 */
export function diffuse(img: Rgba, palette: Palette): Rgba {
  const { width: w, height: h } = img;
  const err = new Float32Array(w * h * 3);
  const out = blank(w, h);
  const solid = (x: number, y: number) => x >= 0 && x < w && y < h && img.data[(y * w + x) * 4 + 3]! >= 128;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!solid(x, y)) continue;
      const i = y * w + x;
      const r = img.data[i * 4]! + err[i * 3]!, g = img.data[i * 4 + 1]! + err[i * 3 + 1]!, b = img.data[i * 4 + 2]! + err[i * 3 + 2]!;
      let best = 0, bd = Infinity;
      palette.forEach((p, k) => {
        const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
        if (d < bd) { bd = d; best = k; }
      });
      const p = palette[best]!;
      out.data.set([p[0], p[1], p[2], 255], i * 4);
      for (const [dx, dy, f] of [[1, 0, 7 / 16], [-1, 1, 3 / 16], [0, 1, 5 / 16], [1, 1, 1 / 16]] as const) {
        if (!solid(x + dx, y + dy)) continue;
        const j = (y + dy) * w + x + dx;
        err[j * 3]! += (r - p[0]) * f;
        err[j * 3 + 1]! += (g - p[1]) * f;
        err[j * 3 + 2]! += (b - p[2]) * f;
      }
    }
  }
  return out;
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * The picture in the palette's colours, with an ordered (Bayer) dither so its gradients become a fixed pattern of two colours rather
 * than bands, and its edge cut hard (a pixel is the figure's or it is clear), as a 256-colour sprite's is. `spread`: how far the
 * dither nudges a pixel before it takes its nearest colour, in 0-255.
 */
export function dither(img: Rgba, palette: Palette, spread = 28): Rgba {
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (img.data[i + 3]! < 128) continue;
      const t = (BAYER[(y & 3) * 4 + (x & 3)]! + 0.5) / 16 - 0.5;
      const r = img.data[i]! + t * spread, g = img.data[i + 1]! + t * spread, b = img.data[i + 2]! + t * spread;
      let best = 0, bd = Infinity;
      palette.forEach((p, k) => {
        const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
        if (d < bd) { bd = d; best = k; }
      });
      const p = palette[best]!;
      out.data[i] = p[0]; out.data[i + 1] = p[1]; out.data[i + 2] = p[2]; out.data[i + 3] = 255;
    }
  }
  return out;
}
