// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { decodePng } from '@another-unity/characters/pack';
import { buildBundle } from './build';
import { FIXTURE_DIR, readBundleDir } from './bundleFs';
import { renderBox } from './fixture';

const totalBytes = (files: Map<string, Uint8Array>) => [...files.values()].reduce((n, bytes) => n + bytes.length, 0);

describe('the committed fixture', () => {
  it('the committed fixture is what renderBox and buildBundle make', () => {
    const made = buildBundle(renderBox(), 'plain').files;
    const committed = readBundleDir(FIXTURE_DIR);
    expect([...committed.keys()].sort()).toEqual([...made.keys()].sort());
    for (const [path, bytes] of made) {
      const kept = committed.get(path)!;
      if (path.endsWith('.png')) {
        // (by the pixels: zlib's bytes can differ from one machine or Node to the next)
        const [a, b] = [decodePng(kept), decodePng(bytes)];
        expect([a.width, a.height], path).toEqual([b.width, b.height]);
        expect(Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)), path).toBe(0);
      } else {
        expect(Buffer.compare(Buffer.from(kept), Buffer.from(bytes)), path).toBe(0);
      }
    }
    expect(totalBytes(committed)).toBeLessThan(64 * 1024);
  });
});
