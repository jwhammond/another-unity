// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The scene's front map as the canvas shows it (Plan 39): read from its 16-bit PNG, a card layer cut where the picture is in front
 * of it (frontMask, the engine's own test), and every pixel's front row as a heat over the picture (frontHeat).
 */
import { useEffect, useState } from 'preact/hooks';
import { cardFrontRow, frontFromGrey, frontHides, frontRowAt, type FrontMap } from '@another-unity/engine/view/frontRows';
import { decodeGrey16 } from '@another-unity/engine/view/grey16';
import { HEIGHT, WIDTH } from '../map/mapEdits';
import { onPolygon, type SceneDraft } from '../model/scene';

/** How opaque the heat is where it shows. */
const HEAT_ALPHA = 128;

/**
 * A card layer's mask over `rect` ([x, y, w, h] in picture pixels of a scene `width` wide), one RGBA pixel per picture pixel: white, and
 * clear wherever the front map hides a figure standing on `row` (frontHides), so an SVG mask, by luminance or by alpha, cuts it there.
 */
export function frontMask(map: FrontMap, rect: [number, number, number, number], row: number, width = WIDTH): Uint8ClampedArray {
  const [x, y] = rect;
  const [w, h] = sizeOf(rect);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const k = (j * w + i) * 4;
      rgba[k] = rgba[k + 1] = rgba[k + 2] = 255;
      // (each picture pixel at its centre)
      rgba[k + 3] = frontHides(frontRowAt(map, x + i + 0.5, y + j + 0.5, width), row) ? 0 : 255;
    }
  }
  return rgba;
}

/**
 * The row a card layer is tested at, as the engine tests it (stage.ts): at its own depth row, its foot the bottom middle of its rect
 * ([x, y, w, h]) on that row, standing on the scene's open floor or on what is behind its foot (cardFrontRow); never at its hotspot's.
 * `width` is the scene's, in picture pixels.
 */
export function cardRow(map: FrontMap, rect: [number, number, number, number], depth: number, d: SceneDraft, width = WIDTH): number {
  const foot = { x: rect[0] + rect[2] / 2, y: depth };
  const onFloor = d.kind === 'walkable' && d.floor.some(f => f.open && onPolygon(foot, f.points));
  return cardFrontRow(map, depth, foot, onFloor, width);
}

/** A mask's width and height in whole pixels, at least one. */
export function sizeOf(rect: [number, number, number, number]): [number, number] {
  return [Math.max(1, Math.round(rect[2])), Math.max(1, Math.round(rect[3]))];
}

/**
 * The front rows over the picture of a scene `width` wide (one RGBA pixel per picture pixel, width×480): clear where a pixel's row
 * hides nothing (0) or is at or above the horizon; below it, half opaque, blue at the horizon to red at the picture's bottom row and
 * past it.
 */
export function frontHeat(map: FrontMap, horizonY: number, width = WIDTH): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * HEIGHT * 4);
  const span = Math.max(1, HEIGHT - horizonY);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < width; x++) {
      const row = frontRowAt(map, x + 0.5, y + 0.5, width);
      if (row === 0 || row <= horizonY) continue;
      const t = Math.min(1, (row - horizonY) / span);
      const k = (y * width + x) * 4;
      rgba[k] = Math.round(255 * t);
      rgba[k + 1] = Math.round(64 * (1 - Math.abs(2 * t - 1)));
      rgba[k + 2] = Math.round(255 * (1 - t));
      rgba[k + 3] = HEAT_ALPHA;
    }
  }
  return rgba;
}

/** An RGBA picture as a PNG data URL, for an SVG <image>; undefined where the browser has no 2D canvas. */
export function pictureUrl(rgba: Uint8ClampedArray, width: number, height: number): string | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context || typeof ImageData === 'undefined') return undefined;
  context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return canvas.toDataURL('image/png');
}

/** The scene's front map from its PNG at `url`: null with none, while it loads, or if it can't be read. */
export function useFrontMap(url: string | undefined): FrontMap | null {
  const [map, setMap] = useState<{ url: string; map: FrontMap } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${res.status}`);
        const front = frontFromGrey(await decodeGrey16(new Uint8Array(await res.arrayBuffer())));
        if (live) setMap({ url, map: front });
      } catch {
        if (live) setMap(null);
      }
    })();
    return () => { live = false; };
  }, [url]);
  // (a map read from another URL is not this one's)
  return map && map.url === url ? map.map : null;
}
