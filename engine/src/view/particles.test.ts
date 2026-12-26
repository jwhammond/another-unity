// SPDX-License-Identifier: GPL-3.0-or-later
import { BufferAttribute, Points, Scene, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { BURSTS, Particles } from './particles';

describe('particles', () => {
  it('a burst flies out from its point, fades and is taken away when the last of it is gone', () => {
    const scene = new Scene();
    let seed = 1;
    const p = new Particles(scene, () => ((seed = (seed * 16807) % 2147483647) / 2147483647));
    p.burst('blast', new Vector3(1, 0.3, 2));
    p.burst('sparks', new Vector3(0, 1, 0));
    expect(p.active).toBe(2);
    const blast = scene.children.find(o => o.name === 'burst:blast') as Points;
    expect((blast.geometry.getAttribute('position') as BufferAttribute).count).toBe(BURSTS.blast.count);
    const before = (blast.geometry.getAttribute('position') as BufferAttribute).getX(0);
    p.update(0.1);
    expect((blast.geometry.getAttribute('position') as BufferAttribute).getX(0)).not.toBe(before);
    // (the sparks live under half a second, the blast under one)
    p.update(0.5);
    expect(scene.children.some(o => o.name === 'burst:sparks')).toBe(false);
    p.update(0.5);
    expect(p.active).toBe(0);
    expect(scene.children).toHaveLength(0);
  });

  it('leaving a room takes every burst away at once', () => {
    const scene = new Scene();
    const p = new Particles(scene);
    p.burst('smoke', new Vector3());
    p.burst('stun', new Vector3());
    p.clear();
    expect(p.active).toBe(0);
    expect(scene.children).toHaveLength(0);
  });
});
