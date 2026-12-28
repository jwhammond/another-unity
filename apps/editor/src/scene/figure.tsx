// SPDX-License-Identifier: GPL-3.0-or-later
/** The editor's stick figures: the scene's scale figures, a route's walker and the Timeline's actors. */
import type { JSX } from 'preact';
import { MAX_SCALE } from '@another-unity/engine';
import { figureScaleAt, type SceneDraft } from '../model/scene';

/** A full-size (256) figure's height in pixels, as the scale figures are drawn. */
export const FIGURE = 100;

/** A stick figure `h` pixels tall standing at (x, y). */
export function stickFigure(x: number, y: number, h: number): JSX.Element {
  const top = y - h;
  const head = h * 0.1;
  return (
    <>
      <circle cx={x} cy={top + head} r={head} />
      <path d={`M ${x} ${top + 2 * head} L ${x} ${top + h * 0.6} M ${x - h * 0.22} ${top + h * 0.33} L ${x + h * 0.22} ${top + h * 0.33} M ${x} ${top + h * 0.6} L ${x - h * 0.15} ${y} M ${x} ${top + h * 0.6} L ${x + h * 0.15} ${y}`} />
    </>
  );
}

/**
 * The scene's scale (256 is full size) at a row, along the line through its figures, clamped as the engine draws figures: at
 * most MAX_SCALE (and at least 16, so a figure far up the picture still shows). Full size without figures (or with both on one row).
 */
export function scaleAt(d: SceneDraft, y: number): number {
  return Math.min(MAX_SCALE, Math.max(16, figureScaleAt(d, y) ?? 256));
}
