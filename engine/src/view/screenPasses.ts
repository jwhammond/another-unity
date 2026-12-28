// SPDX-License-Identifier: GPL-3.0-or-later
import {
  DataTexture, GLSL3, Mesh, NearestFilter, NoBlending, OrthographicCamera, PlaneGeometry, RedFormat, Scene, ShaderMaterial, SRGBColorSpace, UnsignedByteType,
  Vector2, WebGLRenderTarget, type Texture, type WebGLRenderer,
} from 'three';
import type { TransitionKind } from '../content/types';
import { DISSOLVE_LEVELS, DISSOLVE_MASKS } from './dissolveMasks';
import { FILM, filmFrame } from './filmLook';
import type { SceneFilter } from './package';
import {
  DOOR_EDGE_RGB, DOOR_EDGE_W, DOOR_PANEL_RGB, TRANSITION_LENGTHS, dissolveRows, doorWidth, transitionLook, type TransitionLook,
} from './transitionLook';

/**
 * The screen transitions and the film filter on the GPU: the stage's frame drawn into render targets and composited to the screen by shaders
 * written from the CPU look's numbers (filmLook.ts, transitionLook.ts, dissolveMasks.ts), so the editor's preview and the game agree.
 *
 * A transition snapshots the frame left (the stage's held frame) once into one target and draws the frame on show into another every frame;
 * the composite picks each pixel from one or the other (the dissolve's masks, in 4×4 blocks of the 640×480 grid), films each side by its own
 * filter, dims it and lays the doors over it. Fade black and the doors are never filmed. With no transition and the film filter on, the room
 * is drawn into the one target and filmed to the screen. The film's dust and grain are worked out per pixel in the shader, so filming a side
 * needs no target of its own: two at most.
 *
 * The targets are sRGB (8 bits stored as sRGB, four samples, as the canvas's antialias): three draws linear into them, the shaders read the
 * samples back as sRGB bytes, do the look's maths on those as the CPU does, and write sRGB straight to the canvas. They are made as they are
 * first needed, follow the drawing buffer's size, and are freed once nothing needs them.
 */

export interface TransitionState { kind: TransitionKind; phase: TransitionLook['phase']; level: number }

const GRID_W = 640, GRID_H = 480;
const DUST_FLECKS = 3, DUST_H = 2;
const BLOCKS_W = GRID_W / 4, BLOCKS_H = GRID_H / 4;

/** A GLSL float literal. */
const float = (n: number): string => (Number.isInteger(n) ? `${n}.0` : String(n));
/** For a hash's 32 bits `h`, `h < hashBelow(chance)` is exactly filmHash's `< chance` (its value is `h / 2^32`). */
const hashBelow = (chance: number): string => `${Math.ceil(chance * 2 ** 32)}u`;
const rgb = (c: readonly number[]): string => `vec3(${c.slice(0, 3).map(float).join(', ')})`;

const VERTEX = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** What both passes share: the pixel's place in the 640×480 grid (top left, floored, as the CPU's loops count it), sRGB bytes, and the film. */
const COMMON = /* glsl */ `
out vec4 fragColor;
uniform vec2 uSize;
uniform int uFrame;
uniform float uFlicker;
uniform int uScratch;
uniform int uDust[${DUST_FLECKS * 3}];

// filmLook's filmHash: every multiply and add wraps at 32 bits, as Math.imul does.
uint filmBits(int a, int b, int c) {
  uint h = uint(a) * 374761393u + uint(b) * 668265263u + uint(c) * 2147483647u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}
// (its top 24 bits, which a float holds exactly)
float filmHash(int a, int b, int c) {
  return float(filmBits(a, b, c) >> 8u) * (1.0 / 16777216.0);
}

ivec2 gridAt(ivec2 frag) {
  ivec2 size = ivec2(uSize);
  return ivec2(frag.x * ${GRID_W} / size.x, (size.y - 1 - frag.y) * ${GRID_H} / size.y);
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// A target's pixel as sRGB bytes, 0 to 255, and its alpha.
vec4 roomAt(sampler2D t, ivec2 frag) {
  vec4 s = texelFetch(t, frag, 0);
  return vec4(floor(toSrgb(s.rgb) * 255.0 + 0.5), s.a);
}

float vignette(int x, int y) {
  float dx = (float(x) - ${float(GRID_W / 2)}) / ${float(GRID_W / 2)}, dy = (float(y) - ${float(GRID_H / 2)}) / ${float(GRID_H / 2)};
  return max(${float(FILM.vignetteFloor)}, 1.0 - ${float(FILM.vignetteDepth)} * pow(dx * dx * ${float(FILM.vignetteAspect)} + dy * dy, ${float(FILM.vignettePower)}));
}

// filmLook's filmValue: a grid pixel's grey from its luma, the scratch included.
float filmValue(float v, int x, int y) {
  float o = v > 0.0 ? 255.0 * pow(v / 255.0, ${float(FILM.crushPower)}) * ${float(FILM.crushGain)} : 0.0;
  o = o * uFlicker * vignette(x, y) + (filmHash(x, y, uFrame) - 0.5) * ${float(FILM.grain)};
  if (x == uScratch && filmBits(y >> 3, uFrame, 9) < ${hashBelow(FILM.scratchCover)}) o = o * ${float(FILM.scratchGain)} + ${float(FILM.scratchLift)};
  return clamp(o, 0.0, 255.0);
}

// A grid pixel filmed, as applyFilm leaves it: the dust over everything.
float film(vec3 c, int x, int y) {
  for (int k = 0; k < ${DUST_FLECKS}; k++) {
    int dx = uDust[k * 3], dy = uDust[k * 3 + 1], w = uDust[k * 3 + 2];
    if (w > 0 && x >= dx && x < dx + w && y >= dy && y < dy + ${DUST_H}) return ${float(FILM.dustValue)};
  }
  return filmValue(dot(c, vec3(${float(FILM.lumaR)}, ${float(FILM.lumaG)}, ${float(FILM.lumaB)})), x, y);
}
`;

/** The film filter alone, over the room on show. */
export const FILM_FRAGMENT = /* glsl */ `${COMMON}
uniform sampler2D uTo;

void main() {
  ivec2 frag = ivec2(gl_FragCoord.xy);
  ivec2 g = gridAt(frag);
  vec4 c = roomAt(uTo, frag);
  fragColor = vec4(vec3(film(c.rgb, g.x, g.y)) / 255.0, c.a);
}`;

/** One moment of a transition, as transitionLook's composeTransition draws it, each side filmed first by its own filter. */
export const TRANSITION_FRAGMENT = /* glsl */ `${COMMON}
uniform sampler2D uFrom;
uniform sampler2D uTo;
uniform sampler2D uRows;
uniform sampler2D uPanel;
uniform ivec2 uPanelSize;
uniform int uShowTo;
uniform int uFilmFrom;
uniform int uFilmTo;
uniform int uDissolve;
uniform float uDim;
uniform int uDoor;
uniform int uHasPanel;
uniform int uPanelSrgb;

// AFU's dissolve masks (graphics.cpp kDissolveMasks), by row then level: a set bit hides that pixel of a 4×4 block.
const uint DM[${DISSOLVE_MASKS.length * DISSOLVE_LEVELS}] = uint[](${DISSOLVE_MASKS.flat().map(m => `${m}u`).join(', ')});

bool hides(int x, int y, int row, int level) {
  uint m = DM[row * ${DISSOLVE_LEVELS} + min(level, ${DISSOLVE_LEVELS - 1})];
  return (m & (1u << uint((y & 3) * 4 + (x & 3)))) != 0u;
}

void main() {
  ivec2 frag = ivec2(gl_FragCoord.xy);
  ivec2 g = gridAt(frag);
  bool fromSide = uShowTo == 0;
  if (uDissolve >= 0) {
    int row = int(texelFetch(uRows, ivec2(g.x >> 2, g.y >> 2), 0).r * 255.0 + 0.5);
    fromSide = hides(g.x, g.y, row, uDissolve);
  }
  vec4 c = fromSide ? roomAt(uFrom, frag) : roomAt(uTo, frag);
  if (fromSide ? uFilmFrom == 1 : uFilmTo == 1) c.rgb = vec3(film(c.rgb, g.x, g.y));
  c.rgb *= 1.0 - uDim;
  bool left = g.x < uDoor;
  if (left || g.x >= ${GRID_W} - uDoor) {
    // how far the pixel is behind its door's leading edge, from 0
    int behind = left ? uDoor - 1 - g.x : g.x - (${GRID_W} - uDoor);
    vec4 p = vec4(behind < ${DOOR_EDGE_W} ? ${rgb(DOOR_EDGE_RGB)} : ${rgb(DOOR_PANEL_RGB)}, 1.0);
    if (uHasPanel == 1) {
      // the panel's own pixel under the grid point (its left half on the left door), sampled at its centre, top row first
      int px = left ? ${GRID_W / 2 - 1} - behind : ${GRID_W / 2} + behind;
      ivec2 texel = ivec2(px * uPanelSize.x / ${GRID_W}, g.y * uPanelSize.y / ${GRID_H});
      vec2 uv = (vec2(float(texel.x), float(uPanelSize.y - 1 - texel.y)) + 0.5) / vec2(uPanelSize);
      vec4 s = textureLod(uPanel, uv, 0.0);
      p = vec4(floor((uPanelSrgb == 1 ? toSrgb(s.rgb) : s.rgb) * 255.0 + 0.5), s.a);
    }
    c = vec4(mix(c.rgb, p.rgb, p.a), p.a + c.a * (1.0 - p.a));
  }
  fragColor = vec4(c.rgb / 255.0, c.a);
}`;

/** A target's picture drawn into another of a new size (linear in, linear out: the targets encode). */
const COPY_FRAGMENT = /* glsl */ `
out vec4 fragColor;
uniform sampler2D uSource;
uniform vec2 uSize;
void main() {
  fragColor = texture(uSource, gl_FragCoord.xy / uSize);
}`;

const material = (fragmentShader: string, uniforms: Record<string, { value: unknown }>): ShaderMaterial =>
  new ShaderMaterial({ glslVersion: GLSL3, vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false });

const makeTarget = (width: number, height: number): WebGLRenderTarget =>
  new WebGLRenderTarget(width, height, { colorSpace: SRGBColorSpace, samples: 4 });

const sizeScratch = new Vector2();

/** The renderer's count of scene draws, where it keeps one (a test's fake may not). */
const drawCount = (r: WebGLRenderer): number | undefined => (r as Partial<WebGLRenderer>).info?.render.frame;

export class ScreenPasses {
  /** The running transition's kind, null for none. */
  private kind: TransitionKind | null = null;
  /** Presentation time since it began, and when the new room came on show (null until then). */
  private ms = 0;
  private readyMs: number | null = null;
  private seed = 0;
  /** The doors' picture: owned from begin until the transition ends. */
  private panel: Texture | null = null;
  /** The filter of the room on show, and one set while the frame left is held (it takes over at ready). */
  private filter: SceneFilter = 'none';
  private pending: SceneFilter | null = null;
  /** A change waits for its room: from begin (a cut's too) until ready or cancel. */
  private held = false;
  /** The filter the snapshot was begun under, and whether it is taken yet. */
  private snapFilter: SceneFilter = 'none';
  private snapped = false;
  /** Presentation time in all, for the film's frame. */
  private clock = 0;
  private snapshot: WebGLRenderTarget | null = null;
  private live: WebGLRenderTarget | null = null;

  private readonly rows = new DataTexture(new Uint8Array(BLOCKS_W * BLOCKS_H), BLOCKS_W, BLOCKS_H, RedFormat, UnsignedByteType);
  /** The seed and level the rows were made for. */
  private rowsFor = '';
  private readonly dust = new Int32Array(DUST_FLECKS * 3);
  private readonly filmUniforms = {
    uSize: { value: new Vector2(1, 1) }, uFrame: { value: 0 }, uFlicker: { value: 1 }, uScratch: { value: -1 }, uDust: { value: this.dust },
  };
  private readonly filmPass = material(FILM_FRAGMENT, { ...this.filmUniforms, uTo: { value: null } });
  private readonly transitionPass = material(TRANSITION_FRAGMENT, {
    ...this.filmUniforms,
    uFrom: { value: null }, uTo: { value: null }, uRows: { value: this.rows }, uPanel: { value: null }, uPanelSize: { value: new Vector2(GRID_W, GRID_H) },
    uShowTo: { value: 0 }, uFilmFrom: { value: 0 }, uFilmTo: { value: 0 }, uDissolve: { value: -1 }, uDim: { value: 0 }, uDoor: { value: 0 },
    uHasPanel: { value: 0 }, uPanelSrgb: { value: 0 },
  });
  private readonly copyPass = material(COPY_FRAGMENT, { uSource: { value: null }, uSize: { value: new Vector2(1, 1) } });
  private readonly quad = new Mesh(new PlaneGeometry(2, 2), this.filmPass);
  private readonly scene = new Scene();
  /** Drawn to make three resolve a target's samples after a draw callback that only cleared it. */
  private readonly empty = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor() {
    this.rows.magFilter = this.rows.minFilter = NearestFilter;
    this.rows.unpackAlignment = 1;
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /**
   * A screen change. `cut` starts nothing (and drops a transition still running); any other kind starts a transition from what is on show now,
   * dropping one already running and its snapshot. Either way the frame left is held until `ready` or `cancel`: a filter set meanwhile waits for
   * the new room. The door panel is this object's from here on: it is freed when the transition ends (at once when there are no doors).
   */
  begin(kind: TransitionKind, opts: { doorPanel: Texture | null; seed: number }): void {
    if (opts.doorPanel === this.panel) this.panel = null;
    this.drop();
    this.held = true;
    if (kind !== 'doors') opts.doorPanel?.dispose();
    if (kind !== 'cut') {
      this.kind = kind;
      this.ms = 0;
      this.seed = opts.seed;
      this.snapFilter = this.filter;
      if (kind === 'doors') this.panel = opts.doorPanel;
    }
    // (after the kind is set, so a snapshot target is kept for a new transition)
    this.trim();
  }

  /** The new room is on show: the transition's way in may start, and a filter set since begin takes over. */
  ready(): void {
    if (this.kind !== null && this.readyMs === null) this.readyMs = this.ms;
    this.release();
  }

  /** Drops a running transition (a load, restart or new world): what is drawn next is drawn as it is. */
  cancel(): void {
    this.drop();
    this.release();
  }

  /** The filter of the room on show from now on (from the new room's ready while a change is held); a snapshot keeps the one it was taken with. */
  setFilter(filter: SceneFilter): void {
    if (this.held) this.pending = filter;
    else this.filter = filter;
    this.trim();
  }

  /** Presentation time passes. */
  update(seconds: number): void {
    this.clock += seconds;
    if (this.kind === null) return;
    this.ms += seconds * 1000;
    if (this.look().phase !== 'done') return;
    this.drop();
    this.trim();
  }

  /** Whether render must be used: a transition runs, or the room on show is filmed. */
  get active(): boolean { return this.kind !== null || this.filter === 'film'; }

  get transitioning(): boolean { return this.kind !== null; }

  /** Whether the next render takes the snapshot of the frame left (a transition began and has not drawn yet): the frame must be there to draw. */
  get snapshotPending(): boolean { return this.kind !== null && !this.snapped; }

  /** The transition's kind, phase and level (the dissolve's level, else the phase's progress from 0 to 1, 0 while waiting), and the filter on show. */
  state(): { transition: TransitionState | null; filter: SceneFilter } {
    if (this.kind === null) return { transition: null, filter: this.filter };
    const look = this.look(), len = TRANSITION_LENGTHS[this.kind];
    let level = look.dissolve;
    if (this.kind !== 'dissolve') {
      const start = Math.max(len.out, this.readyMs ?? 0);
      level = Math.min(1, look.phase === 'out' ? this.ms / len.out : look.phase === 'in' ? (this.ms - start) / len.in : 0);
    }
    return { transition: { kind: this.kind, phase: look.phase, level }, filter: this.filter };
  }

  /**
   * Draws the frame: the first render after begin draws `drawFrom` (the frame left, under the filter it was begun under) into the snapshot once;
   * each render draws `drawTo` (filmed when its filter is) into the live target and composites to the target bound at the call (the screen).
   * The targets follow `renderer.getDrawingBufferSize`. The renderer's target (so its viewport and scissor, which three keeps per target) and
   * autoClear are as they were after. With nothing to do (`!active`) it is `drawTo` straight to the screen.
   */
  render(renderer: WebGLRenderer, drawFrom: (r: WebGLRenderer) => void, drawTo: (r: WebGLRenderer) => void): void {
    if (!this.active) {
      drawTo(renderer);
      return;
    }
    const { x: width, y: height } = renderer.getDrawingBufferSize(sizeScratch);
    const frame = renderer.getRenderTarget(), autoClear = renderer.autoClear;
    try {
      this.live = this.sized(renderer, this.live, width, height, false);
      if (this.kind !== null) {
        this.snapshot = this.sized(renderer, this.snapshot, width, height, this.snapped);
        if (!this.snapped) {
          this.drawInto(renderer, this.snapshot, drawFrom);
          this.snapped = true;
        }
      }
      this.drawInto(renderer, this.live, drawTo);
      this.filmUniforms.uSize.value.set(width, height);
      this.setFilm();
      if (this.kind === null) {
        this.quad.material = this.filmPass;
        this.filmPass.uniforms.uTo!.value = this.live.texture;
      } else {
        this.quad.material = this.transitionPass;
        this.setTransition();
      }
      renderer.setRenderTarget(frame);
      renderer.autoClear = false;
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(frame);
      renderer.autoClear = autoClear;
    }
  }

  /** Compiles the transition's shader now (a game that has transitions, as it starts), so its first transition doesn't stall on it. */
  warm(renderer: WebGLRenderer): void {
    const material = this.quad.material;
    this.quad.material = this.transitionPass;
    try {
      renderer.compile(this.scene, this.camera);
    } finally {
      this.quad.material = material;
    }
  }

  dispose(): void {
    this.drop();
    this.snapshot?.dispose();
    this.live?.dispose();
    this.snapshot = this.live = null;
    this.filmPass.dispose();
    this.transitionPass.dispose();
    this.copyPass.dispose();
    this.quad.geometry.dispose();
    this.rows.dispose();
  }

  private look(): TransitionLook {
    return transitionLook(this.kind!, this.ms, this.readyMs);
  }

  /** Ends the running transition, if any: its panel freed, its snapshot to be taken again (the caller trims the targets). */
  private drop(): void {
    this.kind = null;
    this.readyMs = null;
    this.snapped = false;
    this.panel?.dispose();
    this.panel = null;
    this.transitionPass.uniforms.uPanel!.value = null;
  }

  /** The held frame is gone: a filter set meanwhile takes over. */
  private release(): void {
    this.held = false;
    if (this.pending !== null) this.filter = this.pending;
    this.pending = null;
    this.trim();
  }

  /** Frees the targets nothing needs now. */
  private trim(): void {
    // (and the uniforms that sampled them let go, so no freed texture is kept)
    if (this.kind === null) {
      this.snapshot?.dispose();
      this.snapshot = null;
      this.transitionPass.uniforms.uFrom!.value = null;
    }
    if (!this.active) {
      this.live?.dispose();
      this.live = null;
      this.transitionPass.uniforms.uTo!.value = null;
      this.filmPass.uniforms.uTo!.value = null;
    }
  }

  /** `target` at the drawing buffer's size: made if missing, made again at a new size (its picture carried over when `keep`). */
  private sized(renderer: WebGLRenderer, target: WebGLRenderTarget | null, width: number, height: number, keep: boolean): WebGLRenderTarget {
    if (target && target.width === width && target.height === height) return target;
    const made = makeTarget(width, height);
    if (target && keep) {
      this.copyPass.uniforms.uSource!.value = target.texture;
      (this.copyPass.uniforms.uSize!.value as Vector2).set(width, height);
      this.quad.material = this.copyPass;
      renderer.setRenderTarget(made);
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(this.scene, this.camera);
      renderer.autoClear = autoClear;
      this.copyPass.uniforms.uSource!.value = null;
    }
    target?.dispose();
    return made;
  }

  /** Clears `target` and has `draw` draw into it. three resolves a target's samples after a scene draw, so a draw that only cleared gets an empty one. */
  private drawInto(renderer: WebGLRenderer, target: WebGLRenderTarget, draw: (r: WebGLRenderer) => void): void {
    renderer.setRenderTarget(target);
    renderer.clear();
    const before = drawCount(renderer);
    draw(renderer);
    if (before !== undefined && drawCount(renderer) === before) renderer.render(this.empty, this.camera);
  }

  private setFilm(): void {
    const f = filmFrame(this.clock), u = this.filmUniforms;
    u.uFrame.value = f.f;
    u.uFlicker.value = f.flicker;
    u.uScratch.value = f.scratch;
    this.dust.fill(0);
    f.dust.forEach((d, k) => this.dust.set([d.x, d.y, d.w], k * 3));
  }

  private setTransition(): void {
    const look = this.look(), u = this.transitionPass.uniforms;
    u.uFrom!.value = this.snapshot!.texture;
    u.uTo!.value = this.live!.texture;
    u.uShowTo!.value = look.show === 'to' ? 1 : 0;
    u.uFilmFrom!.value = this.snapFilter === 'film' ? 1 : 0;
    u.uFilmTo!.value = this.filter === 'film' ? 1 : 0;
    u.uDissolve!.value = look.dissolve;
    u.uDim!.value = look.dim;
    u.uDoor!.value = doorWidth(look.doors);
    u.uHasPanel!.value = this.panel ? 1 : 0;
    u.uPanel!.value = this.panel;
    if (this.panel) {
      const image = this.panel.image as { width?: number; height?: number } | null;
      (u.uPanelSize!.value as Vector2).set(image?.width || GRID_W, image?.height || GRID_H);
      u.uPanelSrgb!.value = this.panel.colorSpace === SRGBColorSpace ? 1 : 0;
    }
    if (look.dissolve >= 0) {
      const key = `${this.seed}:${look.dissolve}`;
      if (key !== this.rowsFor) {
        this.rows.image.data!.set(dissolveRows(this.seed, look.dissolve));
        this.rows.needsUpdate = true;
        this.rowsFor = key;
      }
    }
  }
}
