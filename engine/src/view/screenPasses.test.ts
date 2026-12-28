// SPDX-License-Identifier: GPL-3.0-or-later
import { DataTexture, Mesh, Scene, SRGBColorSpace, Texture, type Camera, type ShaderMaterial, type Vector2, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { DISSOLVE_MASKS } from './dissolveMasks';
import { FILM, filmFrame } from './filmLook';
import { FILM_FRAGMENT, ScreenPasses, TRANSITION_FRAGMENT } from './screenPasses';
import { dissolveRows } from './transitionLook';

/** A renderer that records which target each draw goes to, the composite's material, and what it is left bound to; its drawing buffer is the test's. */
function fakeRenderer(size = { width: 1280, height: 960 }) {
  let target: WebGLRenderTarget | null = null;
  const targets = new Set<WebGLRenderTarget>();
  const draws: { into: WebGLRenderTarget | null; material: ShaderMaterial | null }[] = [];
  const r = {
    autoClear: true,
    size,
    getDrawingBufferSize: (v: Vector2) => v.set(r.size.width, r.size.height),
    getRenderTarget: () => target,
    setRenderTarget: (t: WebGLRenderTarget | null) => { target = t; if (t) targets.add(t); },
    clear: () => {},
    compiled: [] as ShaderMaterial[],
    compile: (scene: Scene) => {
      const quad = scene.children[0];
      if (quad instanceof Mesh) r.compiled.push(quad.material as ShaderMaterial);
    },
    render: (scene: Scene, _camera: Camera) => {
      const quad = scene.children[0];
      draws.push({ into: target, material: quad instanceof Mesh ? quad.material as ShaderMaterial : null });
    },
  };
  return { renderer: r as unknown as WebGLRenderer, state: r, targets, draws, bound: () => target };
}

describe('ScreenPasses', () => {
  let passes: ScreenPasses;
  let fake: ReturnType<typeof fakeRenderer>;
  let r: WebGLRenderer;
  let fromCalls: number, toCalls: number;
  /** What each draw callback drew into. */
  let drewFrom: (WebGLRenderTarget | null)[], drewTo: (WebGLRenderTarget | null)[];
  const from = (x: WebGLRenderer) => { fromCalls++; drewFrom.push(x.getRenderTarget()); };
  const to = (x: WebGLRenderer) => { toCalls++; drewTo.push(x.getRenderTarget()); };
  /** The last draw to the screen's material, its uniforms' values by name. */
  const composite = () => {
    const d = fake.draws.filter(d => d.into === null).at(-1)!;
    return { material: d.material!, u: (name: string) => d.material!.uniforms[name]!.value as unknown };
  };
  const disposed = (t: { addEventListener(type: 'dispose', f: () => void): void }) => {
    const got = { done: false };
    t.addEventListener('dispose', () => { got.done = true; });
    return got;
  };

  beforeEach(() => {
    passes = new ScreenPasses();
    fake = fakeRenderer();
    r = fake.renderer;
    fromCalls = toCalls = 0;
    drewFrom = [];
    drewTo = [];
  });

  it('does nothing for a cut, and nothing without film', () => {
    passes.begin('cut', { doorPanel: null, seed: 1 });
    expect(passes.active).toBe(false);
    passes.ready();
    passes.setFilter('crt');
    expect(passes.active).toBe(false);
    passes.setFilter('film');
    expect([passes.active, passes.transitioning]).toEqual([true, false]);
    expect(passes.state()).toEqual({ transition: null, filter: 'film' });
  });

  it('snapshots the frame left once, then draws the new room each frame under the transition', () => {
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.render(r, from, to); passes.render(r, from, to);
    expect(fromCalls).toBe(1); expect(toCalls).toBe(2);
    // (each into its own target, and the composite to the screen after)
    expect(drewFrom[0]).not.toBeNull();
    expect(drewTo[0]).not.toBeNull();
    expect(drewTo[0]).not.toBe(drewFrom[0]);
    expect(fake.draws.at(-1)!.into).toBeNull();
    expect(composite().material.fragmentShader).toBe(TRANSITION_FRAGMENT);
  });

  it('draws into sRGB targets with four samples, and leaves the renderer as it found it', () => {
    passes.begin('fade', { doorPanel: null, seed: 1 });
    passes.render(r, from, to);
    for (const t of fake.targets) expect([t.texture.colorSpace, t.samples]).toEqual([SRGBColorSpace, 4]);
    expect([fake.bound(), fake.state.autoClear]).toEqual([null, true]);
    expect(composite().material.toneMapped).toBe(false);
  });

  it('runs a dissolve to the end once the room is ready', () => {
    passes.begin('dissolve', { doorPanel: null, seed: 1 }); passes.ready(); passes.update(0.618);
    expect(passes.state().transition).toEqual({ kind: 'dissolve', phase: 'in', level: 3 });
    passes.update(1);
    expect(passes.transitioning).toBe(false);
  });

  it('holds the dissolve until the room is ready, however long that takes', () => {
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.update(3);
    expect(passes.state().transition).toEqual({ kind: 'dissolve', phase: 'wait', level: 0 });
    passes.ready();
    passes.update(0.206);
    expect(passes.state().transition).toEqual({ kind: 'dissolve', phase: 'in', level: 1 });
  });

  it('gives the other kinds\' phase progress as their level', () => {
    passes.begin('fade', { doorPanel: null, seed: 1 });
    passes.update(0.25);
    expect(passes.state().transition).toEqual({ kind: 'fade', phase: 'out', level: 0.5 });
    passes.update(0.5);
    expect(passes.state().transition).toEqual({ kind: 'fade', phase: 'wait', level: 0 });
    passes.ready();
    passes.update(0.125);
    expect(passes.state().transition).toEqual({ kind: 'fade', phase: 'in', level: 0.25 });
  });

  it('starts again from what hold() keeps when a second change comes mid-way', () => {   // Review Focus 1
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.ready();
    passes.update(0.3);
    passes.render(r, from, to);
    passes.begin('fade', { doorPanel: null, seed: 2 });
    passes.render(r, from, to);
    expect(fromCalls).toBe(2);
    expect(passes.state().transition).toEqual({ kind: 'fade', phase: 'out', level: 0 });
    expect(fake.targets.size).toBe(2);
  });

  it('keeps its targets the drawing buffer\'s size', () => {   // Review Focus 4
    passes.begin('doors', { doorPanel: null, seed: 1 });
    passes.render(r, from, to);
    const first = [...fake.targets];
    expect(first.map(t => [t.width, t.height])).toEqual([[1280, 960], [1280, 960]]);
    const gone = first.map(disposed);
    fake.state.size = { width: 1600, height: 1200 };
    fake.targets.clear();
    passes.render(r, from, to);
    expect([...fake.targets].map(t => [t.width, t.height])).toEqual([[1600, 1200], [1600, 1200]]);
    // (the snapshot is carried over into its new target, not drawn again from a frame that may be gone; the old targets are freed)
    expect(fromCalls).toBe(1);
    expect(gone.every(g => g.done)).toBe(true);
    expect(composite().u('uSize')).toMatchObject({ x: 1600, y: 1200 });
  });

  it('films each side with its own filter: the snapshot the one it was begun under, the room the one on show', () => {
    passes.setFilter('film');
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.setFilter('none');
    // (the held frame keeps its filter until the room is ready)
    expect(passes.state().filter).toBe('film');
    passes.render(r, from, to);
    expect([composite().u('uFilmFrom'), composite().u('uFilmTo')]).toEqual([1, 1]);
    passes.ready();
    expect(passes.state().filter).toBe('none');
    passes.render(r, from, to);
    expect([composite().u('uFilmFrom'), composite().u('uFilmTo')]).toEqual([1, 0]);
  });

  it('films the room alone when no transition runs, from the frame time', () => {
    passes.setFilter('film');
    passes.update(1370 / 24 + 0.01);
    passes.render(r, from, to);
    expect([fromCalls, toCalls, fake.targets.size]).toEqual([0, 1, 1]);
    const { material, u } = composite();
    expect(material.fragmentShader).toBe(FILM_FRAGMENT);
    const frame = filmFrame(1370 / 24 + 0.01);
    expect([u('uFrame'), u('uScratch')]).toEqual([frame.f, frame.scratch]);
    expect(u('uFlicker')).toBeCloseTo(frame.flicker);
    expect([...(u('uDust') as Int32Array)].slice(0, frame.dust.length * 3)).toEqual(frame.dust.flatMap(d => [d.x, d.y, d.w]));
  });

  it('frees its targets once nothing needs them', () => {
    passes.begin('fade', { doorPanel: null, seed: 1 });
    passes.render(r, from, to);
    const gone = [...fake.targets].map(disposed);
    passes.ready();
    passes.update(1);
    expect(passes.active).toBe(false);
    expect(gone.every(g => g.done)).toBe(true);
  });

  it('frees the snapshot when a cut drops a running transition', () => {
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.render(r, from, to);
    const gone = [...fake.targets].map(disposed);
    passes.begin('cut', { doorPanel: null, seed: 2 });
    expect(gone.every(g => g.done)).toBe(true);
  });

  it('drops a running transition on cancel, and on a cut', () => {
    passes.begin('doors', { doorPanel: null, seed: 1 });
    passes.cancel();
    expect([passes.active, passes.state().transition]).toEqual([false, null]);
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.begin('cut', { doorPanel: null, seed: 2 });
    expect(passes.transitioning).toBe(false);
  });

  it('applies a filter set while held on cancel too', () => {
    passes.begin('fade', { doorPanel: null, seed: 1 });
    passes.setFilter('film');
    passes.cancel();
    expect(passes.state().filter).toBe('film');
  });

  it('owns the door panel it is given until the doors are done', () => {
    const panel = new Texture();
    const gone = disposed(panel);
    passes.begin('doors', { doorPanel: panel, seed: 1 });
    passes.render(r, from, to);
    expect(composite().u('uPanel')).toBe(panel);
    expect(composite().u('uHasPanel')).toBe(1);
    passes.ready();
    passes.update(0.5);
    expect(gone.done).toBe(false);
    passes.update(1);
    expect(gone.done).toBe(true);
    // (and on cancel, on the next change, and at dispose; at once for a change that has no doors)
    for (const end of [() => passes.cancel(), () => passes.begin('fade', { doorPanel: null, seed: 3 }), () => passes.dispose()]) {
      const next = new Texture(), g = disposed(next);
      passes = new ScreenPasses();
      passes.begin('doors', { doorPanel: next, seed: 2 });
      end();
      expect(g.done).toBe(true);
    }
    const plain = new Texture(), g = disposed(plain);
    passes.begin('cut', { doorPanel: plain, seed: 4 });
    expect(g.done).toBe(true);
  });

  it('draws plain doors without a panel, the door width rounded once', () => {
    passes.begin('doors', { doorPanel: null, seed: 1 });
    passes.update(0.3);
    passes.render(r, from, to);
    expect(composite().u('uHasPanel')).toBe(0);
    expect(composite().u('uDoor')).toBe(160);
  });

  it('remakes the dissolve\'s mask rows as the level changes', () => {
    passes.begin('dissolve', { doorPanel: null, seed: 5 });
    passes.ready();
    passes.update(0.5);
    passes.render(r, from, to);
    const rows = composite().u('uRows') as DataTexture;
    expect(composite().u('uDissolve')).toBe(2);
    expect([...rows.image.data as Uint8Array]).toEqual([...dissolveRows(5, 2)]);
    passes.update(0.3);
    passes.render(r, from, to);
    expect([...rows.image.data as Uint8Array]).toEqual([...dissolveRows(5, 3)]);
  });

  it('draws the room straight to the screen when it has nothing to do', () => {
    passes.render(r, from, to);
    expect([fromCalls, toCalls, drewTo[0], fake.targets.size, fake.draws.length]).toEqual([0, 1, null, 0, 0]);
  });

  it('gives the draw callbacks the autoClear it was called with, a resize\'s copy included', () => {
    let seen: boolean[] = [];
    const watch = (x: WebGLRenderer) => { seen.push(x.autoClear); };
    passes.begin('fade', { doorPanel: null, seed: 1 });
    passes.render(r, watch, watch);
    fake.state.size = { width: 640, height: 480 };
    seen = [];
    passes.render(r, watch, watch);
    expect(seen).toEqual([true]);
    expect(fake.state.autoClear).toBe(true);
  });

  it('frees both targets at dispose', () => {
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.render(r, from, to);
    const gone = [...fake.targets].map(disposed);
    expect(gone).toHaveLength(2);
    passes.dispose();
    expect(gone.every(g => g.done)).toBe(true);
  });

  /** The targets made and not yet freed. */
  const liveTargets = () => [...fake.targets].filter(t => !(t as unknown as { freed?: boolean }).freed);
  const track = () => {
    const setTarget = fake.state.setRenderTarget;
    fake.state.setRenderTarget = t => {
      if (t && !fake.targets.has(t)) t.addEventListener('dispose', () => { (t as unknown as { freed: boolean }).freed = true; });
      setTarget(t);
    };
  };

  it('frees the old room\'s target when a resize comes before the snapshot', () => {
    track();
    passes.setFilter('film');
    passes.render(r, from, to);
    expect(liveTargets()).toHaveLength(1);
    fake.state.size = { width: 800, height: 600 };
    passes.begin('dissolve', { doorPanel: null, seed: 1 });
    passes.render(r, from, to);
    expect(liveTargets().map(t => [t.width, t.height])).toEqual([[800, 600], [800, 600]]);
    expect(fromCalls).toBe(1);
  });

  it('never keeps more than two targets over many changes, and none after', () => {
    track();
    for (let i = 0; i < 50; i++) {
      passes.setFilter(i % 3 === 0 ? 'film' : 'none');
      passes.begin(i % 2 === 0 ? 'dissolve' : 'doors', { doorPanel: null, seed: i });
      passes.render(r, from, to);
      if (i % 5 === 0) fake.state.size = { width: 1280 + i, height: 960 };
      passes.ready();
      passes.render(r, from, to);
      expect(liveTargets().length).toBeLessThanOrEqual(2);
      passes.update(2);
    }
    passes.setFilter('none');
    expect(liveTargets()).toHaveLength(0);
  });

  it('lets go of the textures it frees in its uniforms', () => {
    const panel = new Texture();
    passes.setFilter('film');
    passes.begin('doors', { doorPanel: panel, seed: 1 });
    passes.render(r, from, to);
    passes.ready();
    passes.setFilter('none');
    passes.update(2);
    const transition = fake.draws.find(d => d.material?.fragmentShader === TRANSITION_FRAGMENT)!.material!;
    expect(['uPanel', 'uFrom', 'uTo'].map(u => transition.uniforms[u]!.value)).toEqual([null, null, null]);
    passes.setFilter('film');
    passes.render(r, from, to);
    const filmPass = fake.draws.at(-1)!.material!;
    passes.setFilter('none');
    expect(filmPass.uniforms.uTo!.value).toBeNull();
  });

  it('compiles the transition\'s shader when warmed, drawing nothing', () => {
    passes.warm(r);
    expect(fake.state.compiled.map(m => m.fragmentShader)).toEqual([TRANSITION_FRAGMENT]);
    expect(fake.draws).toHaveLength(0);
  });

  it('builds its shaders from the look\'s numbers', () => {
    expect(FILM_FRAGMENT).toContain(String(FILM.crushPower));
    expect(TRANSITION_FRAGMENT).toContain(String(DISSOLVE_MASKS[0]![3]));
    expect(TRANSITION_FRAGMENT).toContain(String(FILM.crushPower));
  });
});
