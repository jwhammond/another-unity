// SPDX-License-Identifier: GPL-3.0-or-later
import type { PixelFit, SceneCamera, Vec2 } from './types';

/** The default camera's focal length in pixels: a 60° horizontal field of view over 640 pixels. */
export const FOCAL_PX = 554;
export const CENTER_X = 320;
/** The widest a scene may be, in scene pixels: its plate, twice that, is the largest texture every device takes. */
export const MAX_SCENE_WIDTH = 2048;
/** The bottom row of the play area, where z is 0. */
export const NEAR_Y = 399;
/** A flat screen's rows are this much deeper than its columns are wide. */
export const FLAT_DEPTH = 2;
/** The largest floor scale: twice full size (256). */
export const MAX_SCALE = 512;
/** Rows closer to the horizon than this are clamped (the floor there is infinitely far). */
const MIN_ROWS = 2;

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places + 0;
export const round3 = (v: number) => round(v, 3);
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** The focal length depth is measured by: a pitched camera's is focalPx / cos(pitch). */
export function focalLength(camera?: SceneCamera): number {
  return camera ? camera.focalPx / Math.cos(radians(camera.pitch)) : FOCAL_PX;
}

/**
 * A pinhole camera over a screen's floor, from its fitted pixel metric: level, unless the metric has the scene's own
 * pitched camera. A scale s at row y means a pixel there is M·256/s metres wide (walk.cpp Screen::scaleAt; objects
 * drawn at that scale keep their size in metres).
 * The lifter places markers with toWorld; the sim measures in the original's pixels with toPixel.
 */
export class Projection<P extends PixelFit = PixelFit> {
  constructor(readonly params: P) {}

  /** The column the camera looks down: the middle of the scene. */
  get centerX(): number {
    return this.params.centerX ?? CENTER_X;
  }

  /** Above the floor's back edge (sky, walls), or too close to the horizon: such rows are placed on the edge. */
  behindFloor(y: number): boolean {
    return y < this.params.topY || (this.params.kind === 'perspective' && y - this.params.horizonY < MIN_ROWS);
  }

  /** The row a position is placed on. */
  protected row(y: number): number {
    const p = this.params;
    const r = Math.max(y, p.topY);
    return p.kind === 'perspective' ? Math.max(r, p.horizonY + MIN_ROWS) : r;
  }

  focal(): number {
    return focalLength(this.params.camera);
  }

  unitsPerPixel(y: number): number {
    const p = this.params;
    if (p.kind === 'flat') return (p.metersPerPixel * 256) / p.meanScale;
    return (p.metersPerPixel * 256) / (p.slope * (this.row(y) - p.horizonY));
  }

  /** The fitted Screen::scaleAt at row y (unrounded): 256 is full scale. */
  scaleAt(y: number): number {
    const p = this.params;
    return p.kind === 'flat' ? p.meanScale : p.slope * (this.row(y) - p.horizonY);
  }

  /** How many columns' width one row is deep at row y: the sim's metres are round, the original's pixels aren't (Decision 8). */
  depthFactor(y: number): number {
    return this.params.kind === 'flat' ? FLAT_DEPTH : this.focal() / (this.row(y) - this.params.horizonY);
  }

  toWorld(x: number, y: number): Vec2 {
    const r = this.row(y);
    const m = this.unitsPerPixel(r);
    const z = this.params.kind === 'flat'
      ? (r - NEAR_Y) * m * FLAT_DEPTH
      : this.focal() * (this.unitsPerPixel(NEAR_Y) - m);
    return { x: round3((x - this.centerX) * m), z: round3(z) };
  }

  /** toWorld's inverse (unrounded): the pixel a floor position is drawn at. A row toWorld clamped comes back clamped. */
  toPixel(pos: Vec2): { x: number; y: number } {
    const p = this.params;
    if (p.kind === 'flat') {
      const m = this.unitsPerPixel(NEAR_Y);
      return { x: pos.x / m + this.centerX, y: NEAR_Y + pos.z / (m * FLAT_DEPTH) };
    }
    const m = this.unitsPerPixel(NEAR_Y) - pos.z / this.focal();
    return { x: pos.x / m + this.centerX, y: p.horizonY + (p.metersPerPixel * 256) / (p.slope * m) };
  }

  distance(px: number, y: number): number {
    return round3(px * this.unitsPerPixel(y));
  }

  /** How far along the ground from the camera the floor at row y is. Perspective only, as are groundOf and rowAtGround. */
  groundDistance(y: number): number {
    const { sin, height } = this.ground();
    return this.focal() * this.unitsPerPixel(y) - height * sin;
  }

  /** The ground distance of what is drawn on row y (floor or not) at planar camera depth cameraDepth. */
  groundOf(y: number, cameraDepth: number): number {
    const { sin, cos, focalPx } = this.ground();
    const cy = this.params.horizonY + (focalPx * sin) / cos;
    return cameraDepth * (cos - ((y - cy) / focalPx) * sin);
  }

  /** groundDistance's inverse, unclamped: Infinity for a distance no row of the floor's plane shows. */
  rowAtGround(g: number): number {
    const { sin, height } = this.ground();
    const ahead = g + height * sin;
    return ahead > 0 ? this.params.horizonY + (height * this.focal()) / ahead : Infinity;
  }

  /** The camera's pitch and focal length, and H: its height over the floor, divided by cos(pitch). */
  private ground(): { sin: number; cos: number; focalPx: number; height: number } {
    const p = this.params;
    if (p.kind === 'flat') throw new Error('a flat floor has no ground distance');
    const pitch = radians(p.camera?.pitch ?? 0);
    return {
      sin: Math.sin(pitch), cos: Math.cos(pitch), focalPx: p.camera?.focalPx ?? FOCAL_PX,
      height: (p.metersPerPixel * 256) / p.slope,
    };
  }
}
