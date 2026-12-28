import { describe, expect, it } from 'vitest';
import { easePan, panTarget } from './pan';

describe('pan', () => {
  it('never pans a 640 scene', () => {
    expect(panTarget(600, 0, 640)).toBe(0);
  });

  it('pans only when the leader leaves the middle of the view, and never past the scene', () => {
    expect(panTarget(300, 0, 1024)).toBe(0);
    expect(panTarget(700, 0, 1024)).toBe(220);
    expect(panTarget(1000, 0, 1024)).toBe(384);
    expect(panTarget(100, 300, 1024)).toBe(0);
    expect(panTarget(400, 300, 1024)).toBe(240);
  });

  it('eases toward the target and lands on it', () => {
    expect(easePan(0, 384, 1)).toBeCloseTo(384 * (1 - Math.exp(-4)), 6);
    expect(easePan(383.7, 384, 0.016)).toBe(384);
    expect(easePan(0.3, 0, 0.016)).toBe(0);
  });
});
