// SPDX-License-Identifier: GPL-3.0-or-later
import { DataTexture, FloatType, NearestFilter, RedFormat, Vector2, Vector4, type Material, type Mesh, type Sprite, type Texture } from 'three';
import { onDrawViewport } from './drawViewport';
import { FRONT_TOLERANCE, type FrontMap } from './frontRows';
import { textureLedger } from './textureMemory';

/** A front map as a texture: one float a texel, read texel for texel (never blended: a blend of two rows is neither). */
export function frontTexture(map: FrontMap): DataTexture {
  const t = new DataTexture(map.rows as Float32Array<ArrayBuffer>, map.width, map.height, RedFormat, FloatType);
  t.magFilter = NearestFilter;
  t.minFilter = NearestFilter;
  t.generateMipmaps = false;
  // (top row first, as the map is: the shader reads it with v down)
  t.flipY = false;
  t.name = 'front';
  t.needsUpdate = true;
  textureLedger.track(t, 'front');
  return t;
}

/** The map a front texture holds. */
export function frontMapOf(t: DataTexture): FrontMap {
  const image = t.image as unknown as { width: number; height: number; data: Float32Array };
  return { width: image.width, height: image.height, rows: image.data };
}

/**
 * What the front test's shader needs: the map, the row the object stands on, where the picture is as it is drawn, and the view's pan and the
 * scene's width (Plan 43: the map covers the whole scene, the view 640 columns of it).
 */
interface FrontUniforms {
  uFront: { value: Texture | null };
  uFrontOn: { value: boolean };
  uFrontRow: { value: number };
  uFView: { value: Vector4 };
  uFrontPan: { value: Vector2 };
}

const states = new WeakMap<Material, FrontUniforms>();

const SHADER_HEAD = `
uniform highp sampler2D uFront;
uniform bool uFrontOn;
uniform float uFrontRow;
uniform vec4 uFView;
uniform vec2 uFrontPan;
`;

/** The test before the pixel is written: its place in the 640x480 view (y down), moved by the pan to the scene's column, picks the map's texel. */
const SHADER_TEST = `
if (uFrontOn) {
  vec2 fq = (gl_FragCoord.xy - uFView.xy) / uFView.zw * vec2(640.0, 480.0);
  float fx = fq.x + uFrontPan.x;
  float fy = 480.0 - fq.y;
  if (texture(uFront, vec2(fx / uFrontPan.y, fy / 480.0)).r > uFrontRow + ${FRONT_TOLERANCE.toFixed(1)}) discard;
}
`;

/** Patches an object's material with the front test (once: a material already patched is left as it is). */
function patch(object: Mesh | Sprite): FrontUniforms {
  const material = object.material as Material;
  const had = states.get(material);
  if (had) return had;
  const u: FrontUniforms = { uFront: { value: null }, uFrontOn: { value: false }, uFrontRow: { value: 0 }, uFView: { value: new Vector4(0, 0, 640, 480) }, uFrontPan: { value: new Vector2(0, 640) } };
  states.set(material, u);
  const was = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    was.call(material, shader, renderer);
    Object.assign(shader.uniforms, u);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${SHADER_HEAD}\nvoid main() {`)
      .replace('#include <opaque_fragment>', `${SHADER_TEST}\n#include <opaque_fragment>`);
  };
  // (on top of any change the material already has: a card's look, the beam's dissolve)
  const key = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${key()}|front`;
  material.needsUpdate = true;
  onDrawViewport(object, vp => u.uFView.value.copy(vp));
  return u;
}

/**
 * Hides the parts of a mesh or sprite behind the scene's front map: where the map's row is more than FRONT_TOLERANCE in front of `row`, the
 * row the object stands on. The first call with a map patches its material; later calls set the map and row; `null` turns the test off.
 *
 * The patch chains onto the material's onBeforeCompile as it is then, so a material must have its look (cardLook.applyLook) before the test is
 * added: applyLook replaces onBeforeCompile without chaining, and would drop the test. The test's state is the material's, but the viewport it
 * reads (onDrawViewport) is hooked on the object of the first call only: a material shared by several objects tracks that object's viewport.
 */
export function setFront(object: Mesh | Sprite, front: Texture | null, row: number): void {
  const u = front ? patch(object) : states.get(object.material as Material);
  if (!u) return;
  u.uFront.value = front;
  u.uFrontOn.value = front !== null;
  u.uFrontRow.value = row;
}

/**
 * Where the view is in a wide scene (Plan 43), for an object's front test: `pan`, the scene column at the view's left edge, and the scene's width.
 * (0, 640), a 640 scene's, until set. The state is the material's, as setFront's is; an object never given a map is left alone.
 */
export function setFrontPan(object: Mesh | Sprite, pan: number, sceneWidth: number): void {
  states.get(object.material as Material)?.uFrontPan.value.set(pan, sceneWidth);
}

/** Whether an object's front test is on and the row it tests at; null for one never given a map. */
export function frontState(object: Mesh | Sprite): { on: boolean; row: number } | null {
  const u = states.get(object.material as Material);
  return u ? { on: u.uFrontOn.value, row: u.uFrontRow.value } : null;
}
