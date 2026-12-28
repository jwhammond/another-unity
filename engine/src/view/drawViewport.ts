// SPDX-License-Identifier: GPL-3.0-or-later
import { Vector4, type Object3D, type WebGLRenderer } from 'three';

const viewportScratch = new Vector4();

/**
 * Calls `use` with where the picture is on the drawing buffer (in its pixels, as gl_FragCoord counts them) each time `object` is drawn,
 * before any hook it already had. For a shader that finds its pixel's place in the original's 640x480 picture: the dissolve (beam.ts), the
 * front test (front.ts). The viewport is only good during the call.
 */
export function onDrawViewport(object: Object3D, use: (viewport: Vector4) => void): void {
  const before = object.onBeforeRender;
  object.onBeforeRender = (renderer: WebGLRenderer, ...rest: unknown[]) => {
    use(renderer.getCurrentViewport(viewportScratch));
    (before as (...a: unknown[]) => void).call(object, renderer, ...rest);
  };
}
