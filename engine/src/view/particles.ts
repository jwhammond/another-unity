// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Bursts of particles for the weapons (this engine's own: the original draws its phaser's beam and nothing else): a grenade's blast
 * and the smoke after it, a stun baton's sparks, a beam's sparks where it lands, and a stun's shimmer. Each burst is one cloud of
 * points that fly out, fall, slow and fade, and is taken off the scene when the last of them is gone.
 */
import { AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, NormalBlending, Points, PointsMaterial, type Scene, type Texture, Vector3 } from 'three';

export type BurstKind = 'blast' | 'smoke' | 'flash' | 'sparks' | 'impact' | 'stun';

/** How a burst's points start and live: metres and seconds, colours from start to end. */
export interface BurstPreset {
  count: number;
  colours: [string, string];
  /** Each point's size in metres. */
  size: number;
  speed: [number, number];
  /** 'sphere' flies every way; 'up' in a cone round straight up; 'ring' out round the middle, rising. */
  shape: 'sphere' | 'up' | 'ring';
  /** Metres a second each second: down is negative. */
  gravity: number;
  /** How much of its speed a point keeps each second. */
  drag: number;
  life: [number, number];
  additive: boolean;
}

export const BURSTS: Record<BurstKind, BurstPreset> = {
  // (a grenade: a ball of fire, the white flash at its heart, and smoke that rises slowly after)
  blast: { count: 70, colours: ['#ffd27a', '#8a1c08'], size: 0.22, speed: [2, 5.5], shape: 'sphere', gravity: -3, drag: 0.15, life: [0.35, 0.8], additive: true },
  flash: { count: 12, colours: ['#ffffff', '#ffb050'], size: 0.6, speed: [0.2, 0.8], shape: 'sphere', gravity: 0, drag: 0.05, life: [0.12, 0.22], additive: true },
  smoke: { count: 26, colours: ['#6a6a70', '#2a2a2e'], size: 0.5, speed: [0.3, 0.9], shape: 'up', gravity: 0.5, drag: 0.4, life: [1.0, 1.8], additive: false },
  // (a stun baton's blow: blue-white sparks, quick and falling)
  sparks: { count: 26, colours: ['#e8f4ff', '#2a60ff'], size: 0.06, speed: [1.5, 3.5], shape: 'sphere', gravity: -7, drag: 0.3, life: [0.2, 0.45], additive: true },
  // (where a beam lands: sparks in the beam's own colours)
  impact: { count: 16, colours: ['#fff0c0', '#ff8a30'], size: 0.07, speed: [1, 2.6], shape: 'sphere', gravity: -5, drag: 0.3, life: [0.18, 0.35], additive: true },
  // (a stun: a blue shimmer rising round the one it took)
  stun: { count: 36, colours: ['#a0d8ff', '#1840a0'], size: 0.08, speed: [0.3, 0.8], shape: 'ring', gravity: 0.6, drag: 0.2, life: [0.5, 0.9], additive: true },
};

interface Cloud {
  points: Points;
  velocity: Float32Array;
  age: Float32Array;
  life: Float32Array;
  preset: BurstPreset;
  from: Color;
  to: Color;
}

let roundTexture: Texture | null = null;

/** A soft round dot, drawn once: each point's picture. */
function dot(): Texture | null {
  if (roundTexture) return roundTexture;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const g = canvas.getContext('2d');
  if (!g) return null;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  roundTexture = new CanvasTexture(canvas);
  return roundTexture;
}

export class Particles {
  private readonly clouds: Cloud[] = [];

  constructor(private readonly scene: Scene, private readonly random: () => number = Math.random) {}

  /** How many bursts are still flying (tests). */
  get active(): number {
    return this.clouds.length;
  }

  /** Lets a burst go at `at`, `scale` times its size and speed; `colours` in place of the preset's (a beam's own). */
  burst(kind: BurstKind, at: Vector3, opts: { scale?: number; colours?: [string, string] } = {}): void {
    const p = BURSTS[kind];
    const n = p.count;
    const scale = opts.scale ?? 1;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const velocity = new Float32Array(n * 3);
    const age = new Float32Array(n);
    const life = new Float32Array(n);
    const from = new Color(opts.colours?.[0] ?? p.colours[0]);
    const to = new Color(opts.colours?.[1] ?? p.colours[1]);
    const r = this.random;
    for (let i = 0; i < n; i++) {
      const speed = (p.speed[0] + r() * (p.speed[1] - p.speed[0])) * scale;
      let d: Vector3;
      if (p.shape === 'up') d = new Vector3((r() - 0.5) * 0.6, 1, (r() - 0.5) * 0.6);
      else if (p.shape === 'ring') {
        const a = r() * Math.PI * 2;
        d = new Vector3(Math.cos(a), 0.6 + r() * 0.8, Math.sin(a));
      } else d = new Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
      d.normalize().multiplyScalar(speed);
      // (a ring starts round the middle of the one it is about, the rest at the point)
      const off = p.shape === 'ring' ? new Vector3(d.x, 0, d.z).normalize().multiplyScalar(0.25 * scale) : new Vector3();
      pos.set([at.x + off.x, at.y + off.y + (p.shape === 'ring' ? (r() - 0.5) * 0.8 * scale : 0), at.z + off.z], i * 3);
      velocity.set([d.x, d.y, d.z], i * 3);
      col.set([from.r, from.g, from.b], i * 3);
      life[i] = p.life[0] + r() * (p.life[1] - p.life[0]);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3));
    geometry.setAttribute('color', new BufferAttribute(col, 3));
    const map = dot();
    const material = new PointsMaterial({
      size: p.size * scale, sizeAttenuation: true, vertexColors: true, transparent: true, depthWrite: false,
      blending: p.additive ? AdditiveBlending : NormalBlending, opacity: p.additive ? 1 : 0.7, ...(map ? { map } : {}),
    });
    const points = new Points(geometry, material);
    points.name = `burst:${kind}`;
    points.frustumCulled = false;
    // (drawn over the room's picture and the cards near it)
    points.renderOrder = 10_000;
    this.scene.add(points);
    this.clouds.push({ points, velocity, age, life, preset: p, from, to });
  }

  /** Moves every burst on by `dt` seconds, fading each point toward its end colour (to black, for an additive one) and taking finished bursts away. */
  update(dt: number): void {
    for (let c = this.clouds.length - 1; c >= 0; c--) {
      const cloud = this.clouds[c]!;
      const pos = cloud.points.geometry.getAttribute('position') as BufferAttribute;
      const col = cloud.points.geometry.getAttribute('color') as BufferAttribute;
      const p = cloud.preset;
      const keep = Math.pow(p.drag, dt);
      let alive = 0;
      for (let i = 0; i < cloud.age.length; i++) {
        cloud.age[i]! += dt;
        const k = Math.min(1, cloud.age[i]! / cloud.life[i]!);
        if (k < 1) alive++;
        const v = cloud.velocity;
        v[i * 3]! *= keep;
        v[i * 3 + 1] = v[i * 3 + 1]! * keep + p.gravity * dt;
        v[i * 3 + 2]! *= keep;
        pos.setXYZ(i, pos.getX(i) + v[i * 3]! * dt, pos.getY(i) + v[i * 3 + 1]! * dt, pos.getZ(i) + v[i * 3 + 2]! * dt);
        // (an additive point fades by darkening to nothing; a smoke point by its colour, the whole cloud thinning)
        const fade = p.additive ? 1 - k : 1;
        col.setXYZ(i, (cloud.from.r + (cloud.to.r - cloud.from.r) * k) * fade, (cloud.from.g + (cloud.to.g - cloud.from.g) * k) * fade, (cloud.from.b + (cloud.to.b - cloud.from.b) * k) * fade);
      }
      if (!p.additive) {
        let sum = 0;
        for (let i = 0; i < cloud.age.length; i++) sum += Math.min(1, cloud.age[i]! / cloud.life[i]!);
        (cloud.points.material as PointsMaterial).opacity = 0.7 * (1 - sum / cloud.age.length);
      }
      pos.needsUpdate = true;
      col.needsUpdate = true;
      if (alive === 0) {
        cloud.points.removeFromParent();
        cloud.points.geometry.dispose();
        (cloud.points.material as PointsMaterial).dispose();
        this.clouds.splice(c, 1);
      }
    }
  }

  /** Takes every burst away now (leaving a room). */
  clear(): void {
    for (const cloud of this.clouds) {
      cloud.points.removeFromParent();
      cloud.points.geometry.dispose();
      (cloud.points.material as PointsMaterial).dispose();
    }
    this.clouds.length = 0;
  }
}
