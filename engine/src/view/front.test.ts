// SPDX-License-Identifier: GPL-3.0-or-later
import { FloatType, Mesh, MeshBasicMaterial, NearestFilter, RedFormat, Vector2, Vector4, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { makeDissolvable } from './beam';
import { applyLook, type CardLook } from './cardLook';
import { frontMapOf, frontState, frontTexture, setFront, setFrontPan } from './front';
import type { FrontMap } from './frontRows';

const map: FrontMap = { width: 4, height: 4, rows: Float32Array.from([0, 0, 300, 300, 0, 0, 300, 300, 350, 350, 300, 300, 400, 400, 400, 400]) };

/** The shader a material would compile to: its onBeforeCompile run over a stand-in of MeshBasicMaterial's (as cardLook.test.ts). */
function compiled(material: MeshBasicMaterial) {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '', fragmentShader: 'void main() {\n#include <map_fragment>\n#include <opaque_fragment>\n}' };
  material.onBeforeCompile(shader as never, undefined as never);
  return shader;
}

describe('the front map on the GPU', () => {
  it('makes a float texture of the rows, read texel for texel', () => {
    const t = frontTexture(map);
    expect(t.format).toBe(RedFormat);
    expect(t.type).toBe(FloatType);
    expect(t.magFilter).toBe(NearestFilter);
    expect(t.minFilter).toBe(NearestFilter);
    expect(t.generateMipmaps).toBe(false);
    expect(t.flipY).toBe(false);
    expect(t.name).toBe('front');
    expect(frontMapOf(t).rows).toBe(map.rows);
    expect([frontMapOf(t).width, frontMapOf(t).height]).toEqual([4, 4]);
  });

  it("patches a sprite or mesh to discard behind the front map, beside the beam's dissolve", () => {
    const mesh = new Mesh(undefined, new MeshBasicMaterial());
    makeDissolvable(mesh);
    setFront(mesh, frontTexture(map), 312);
    const s = compiled(mesh.material);
    expect(s.fragmentShader).toContain('uFrontRow');
    expect(s.fragmentShader).toContain('uDissolve');
    // (each change once: the heads before main, both tests before the pixel is written)
    expect(s.fragmentShader.match(/void main\(\) \{/g)).toHaveLength(1);
    expect(s.fragmentShader.match(/#include <opaque_fragment>/g)).toHaveLength(1);
    expect(s.fragmentShader.indexOf('uniform float uFrontRow')).toBeLessThan(s.fragmentShader.indexOf('void main() {'));
    expect(s.fragmentShader.indexOf('uFrontRow + 2.0')).toBeLessThan(s.fragmentShader.indexOf('#include <opaque_fragment>'));
    expect(Object.keys(s.uniforms)).toEqual(expect.arrayContaining(['uDissolve', 'uDView', 'uFront', 'uFrontOn', 'uFrontRow', 'uFView']));
    expect(mesh.material.customProgramCacheKey()).toMatch(/\|front$/);
    expect(frontState(mesh)).toEqual({ on: true, row: 312 });
    setFront(mesh, null, 312);
    expect(frontState(mesh)).toEqual({ on: false, row: 312 });
    expect(frontState(new Mesh(undefined, new MeshBasicMaterial()))).toBeNull();
  });

  it('patches once, then only sets the uniforms', () => {
    const mesh = new Mesh(undefined, new MeshBasicMaterial());
    setFront(mesh, null, 100);
    expect(frontState(mesh)).toBeNull();
    const t = frontTexture(map);
    setFront(mesh, t, 100);
    setFront(mesh, t, 140);
    expect(frontState(mesh)).toEqual({ on: true, row: 140 });
    expect(mesh.material.customProgramCacheKey().match(/\|front/g)).toHaveLength(1);
    expect(compiled(mesh.material).uniforms.uFront!.value).toBe(t);
  });

  it('says where the picture is as the object is drawn, as the dissolve does', () => {
    const mesh = new Mesh(undefined, new MeshBasicMaterial());
    makeDissolvable(mesh);
    setFront(mesh, frontTexture(map), 0);
    const renderer = { getCurrentViewport: (v: Vector4) => v.set(10, 20, 1280, 960) } as unknown as WebGLRenderer;
    mesh.onBeforeRender(renderer, null!, null!, null!, mesh.material, null!);
    const u = compiled(mesh.material).uniforms;
    expect((u.uFView!.value as Vector4).toArray()).toEqual([10, 20, 1280, 960]);
    expect((u.uDView!.value as Vector4).toArray()).toEqual([10, 20, 1280, 960]);
  });

  it("keeps a card's look given before it, and is dropped by a look given after (applyLook doesn't chain)", () => {
    const look: CardLook = { lift: [0.1, 0.1, 0.1], gain: [1, 0.9, 0.8], saturation: 0.8, feather: 3, erode: 0.4 };
    const first = new Mesh(undefined, new MeshBasicMaterial());
    applyLook(first.material, look);
    setFront(first, frontTexture(map), 100);
    const both = compiled(first.material).fragmentShader;
    expect(both).toContain('uFrontRow');
    expect(both).toContain('uSat');
    const after = new Mesh(undefined, new MeshBasicMaterial());
    setFront(after, frontTexture(map), 100);
    applyLook(after.material, look);
    expect(compiled(after.material).fragmentShader).not.toContain('uFrontRow');
  });

  it("tracks, for a material shared by two objects, the viewport of the first object's draws only", () => {
    const material = new MeshBasicMaterial();
    const a = new Mesh(undefined, material);
    const b = new Mesh(undefined, material);
    const t = frontTexture(map);
    setFront(a, t, 0);
    setFront(b, t, 0);
    const at = (x: number) => ({ getCurrentViewport: (v: Vector4) => v.set(x, 0, 640, 480) }) as unknown as WebGLRenderer;
    a.onBeforeRender(at(10), null!, null!, null!, material, null!);
    b.onBeforeRender(at(99), null!, null!, null!, material, null!);
    expect((compiled(material).uniforms.uFView!.value as Vector4).x).toBe(10);
  });

  it("adds the pan to the fragment's picture x, and samples by the scene's width", () => {
    const mesh = new Mesh(undefined, new MeshBasicMaterial());
    setFront(mesh, frontTexture(map), 300);
    const s = compiled(mesh.material);
    expect(s.fragmentShader).toContain('uniform vec2 uFrontPan');
    expect(s.fragmentShader).toContain('fq.x + uFrontPan.x');
    expect(s.fragmentShader).toContain('fx / uFrontPan.y');
    // (unset: a 640 scene with no pan, sampled as before)
    expect((s.uniforms.uFrontPan!.value as Vector2).toArray()).toEqual([0, 640]);
    setFrontPan(mesh, 384, 1024);
    expect((compiled(mesh.material).uniforms.uFrontPan!.value as Vector2).toArray()).toEqual([384, 1024]);
    // (an object never given a map has no test to pan)
    const plain = new Mesh(undefined, new MeshBasicMaterial());
    setFrontPan(plain, 384, 1024);
    expect(frontState(plain)).toBeNull();
  });
});
