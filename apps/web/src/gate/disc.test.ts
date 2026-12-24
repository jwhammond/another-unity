// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GateError } from './crypto';
import { CHECK_PLAINTEXT, deriveGateKey, deriveIvKey, seal } from './crypto';
import { binCueSource, folderSource, isoSource, normalizeCdPath, rangeDigests, sourceFromFiles, unlock, zipSource } from './disc';
import { fakeFiles, makeBinCue, makeIso, makeZip } from './testDisc';
import type { GateParams } from './params';

// Deterministic made-up bytes.
function noise(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out[i] = x & 255; }
  return out;
}

const FILES: Record<string, Uint8Array> = {
  'ALPHA.DAT': noise(70000, 1), // over two sectors
  'SUB/BETA.DAT': noise(9000, 2),
  'SUB/DEEP/GAMMA.DAT': noise(3000, 3),
};
// Enough names that the root directory spans several sectors.
for (let i = 0; i < 120; i++) FILES[`FILLER_NUMBER_${String(i).padStart(4, '0')}.DAT`] = noise(10, 100 + i);

const sha = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));

describe('normalizeCdPath', () => {
  it('normalizes lower-case, version suffixes and the picked folder', () => {
    expect(normalizeCdPath('sub\\file.dat;1')).toBe('SUB/FILE.DAT');
    expect(normalizeCdPath('NAME.;1')).toBe('NAME');
    expect(normalizeCdPath('cd/sttng.zip;1', true)).toBe('STTNG.ZIP');
    expect(normalizeCdPath('sttng.zip')).toBe('STTNG.ZIP');
  });
});

describe('folderSource', () => {
  it('reads a range from a folder', async () => {
    const src = folderSource(fakeFiles({ 'sub/beta.dat': FILES['SUB/BETA.DAT'] }));
    expect(src.has('SUB/BETA.DAT')).toBe(true);
    expect(src.has('SUB/NOPE.DAT')).toBe(false);
    expect(await src.read('SUB/BETA.DAT', 5000, 100)).toEqual(FILES['SUB/BETA.DAT'].subarray(5000, 5100));
  });

  it('a lower-case folder under a parent unlocks', async () => {
    const src = folderSource(fakeFiles({ 'sub/beta.dat': FILES['SUB/BETA.DAT'] }, 'parent/cd'));
    expect(src.has('SUB/BETA.DAT')).toBe(true);
    expect(await src.read('SUB/BETA.DAT', 0, 4)).toEqual(FILES['SUB/BETA.DAT'].subarray(0, 4));
  });
});

describe('disc images', () => {
  it('reads the same range from an ISO and from a BIN/CUE of the same files', async () => {
    const iso = await isoSource(new Blob([makeIso(FILES) as BlobPart]), 'a.iso');
    const bc = makeBinCue(FILES);
    const bin = await binCueSource(new Blob([bc.bin as BlobPart]), bc.cue, 'a.bin');
    for (const [path, [off, len]] of [['ALPHA.DAT', [2000, 5000]], ['SUB/BETA.DAT', [100, 8000]], ['SUB/DEEP/GAMMA.DAT', [0, 3000]], ['FILLER_NUMBER_0119.DAT', [0, 10]]] as const) {
      const want = FILES[path].subarray(off, off + len);
      expect(iso.has(path)).toBe(true);
      expect(await iso.read(path, off, len)).toEqual(want);
      expect(await bin.read(path, off, len)).toEqual(want);
    }
    expect(iso.has('MISSING.DAT')).toBe(false);
  });

  it('an ISO reader reads only slices', async () => {
    const blob = new Blob([makeIso({ ...FILES, 'BIG.DAT': noise(2_000_000, 9) }) as BlobPart]);
    const sizes: number[] = [];
    const spy = { size: blob.size, slice: (a?: number, b?: number) => { sizes.push((b ?? blob.size) - (a ?? 0)); return blob.slice(a, b); } } as unknown as Blob;
    const iso = await isoSource(spy, 'big.iso');
    const got = await iso.read('BIG.DAT', 1000, 1 << 20);
    expect(got).toEqual(noise(2_000_000, 9).subarray(1000, 1000 + (1 << 20)));
    expect(Math.max(...sizes)).toBeLessThanOrEqual((1 << 20) + 2 * 2048);
  });

  it('a BIN without a CUE says no-cue; a CUE alone says no-bin', async () => {
    const bc = makeBinCue(FILES);
    const bin = new File([bc.bin as BlobPart], 'disc.bin');
    const cue = new File([bc.cue], 'disc.cue');
    await expect(sourceFromFiles([bin])).rejects.toMatchObject({ code: 'no-cue' });
    await expect(sourceFromFiles([cue])).rejects.toMatchObject({ code: 'no-bin' });
    const src = await sourceFromFiles([bin, cue]);
    expect(await src.read('SUB/BETA.DAT', 0, 8)).toEqual(FILES['SUB/BETA.DAT'].subarray(0, 8));
  });

  it('sourceFromFiles takes an .iso and a picked folder', async () => {
    const iso = await sourceFromFiles([new File([makeIso(FILES) as BlobPart], 'DISC.ISO')]);
    expect(iso.has('ALPHA.DAT')).toBe(true);
    const folder = await sourceFromFiles(fakeFiles({ 'alpha.dat': FILES['ALPHA.DAT'] }));
    expect(folder.has('ALPHA.DAT')).toBe(true);
  });
});

describe('rangeDigests', () => {
  const params: GateParams = {
    version: 1, salt: new Uint8Array(32),
    ranges: [{ path: 'ALPHA.DAT', offset: 5000, length: 65000 }, { path: 'SUB/BETA.DAT', offset: 5000, length: 4000 }],
  };

  it('hashes exactly the range', async () => {
    const src = folderSource(fakeFiles({ 'alpha.dat': FILES['ALPHA.DAT'], 'sub/beta.dat': FILES['SUB/BETA.DAT'] }));
    const d = await rangeDigests(src, params);
    expect(d[0]).toEqual(await sha(FILES['ALPHA.DAT'].subarray(5000, 70000)));
    expect(d[1]).toEqual(await sha(FILES['SUB/BETA.DAT'].subarray(5000, 9000)));
  });

  it('the wrong files say wrong-files', async () => {
    const src = folderSource(fakeFiles({ 'alpha.dat': FILES['ALPHA.DAT'].subarray(0, 1000), 'sub/beta.dat': FILES['SUB/BETA.DAT'] }));
    await expect(rangeDigests(src, params)).rejects.toMatchObject({ code: 'wrong-files' });
  });

  it('a missing file says missing-file with its path', async () => {
    const src = folderSource(fakeFiles({ 'alpha.dat': FILES['ALPHA.DAT'] }));
    const err = await rangeDigests(src, params).catch(e => e);
    expect(err).toBeInstanceOf(GateError);
    expect(err.code).toBe('missing-file');
    expect(err.detail).toBe('SUB/BETA.DAT');
  });
});

describe('zips', () => {
  const big = noise(200_000, 7);
  const zipOf = (method: number, extra: { name: string; data: Uint8Array; method?: number; flags?: number }[] = []) => new Blob([makeZip([
    { name: 'stunity/', data: new Uint8Array(0) },
    { name: 'stunity/cd/STTNG.ZIP', data: big, method },
    { name: 'stunity/cd/OTHER.DAT', data: noise(5000, 8), method },
    { name: 'stunity/STTNG/GAME.EXE', data: noise(3000, 9), method },
    ...extra,
  ]) as BlobPart]);

  it("a zip's CD root is where STTNG.ZIP is", async () => {
    const src = await zipSource(zipOf(0), 'a.zip');
    expect(src.label).toBe('a.zip');
    expect(src.has('STTNG.ZIP')).toBe(true);
    expect(src.has('OTHER.DAT')).toBe(true);
    expect(src.has('GAME.EXE')).toBe(false);
    expect(src.has('STTNG/GAME.EXE')).toBe(false);
  });

  it("reads a stored entry's range", async () => {
    const src = await zipSource(zipOf(0), 'a.zip');
    expect(await src.read('STTNG.ZIP', 1000, 64)).toEqual(big.subarray(1000, 1064));
    expect(await src.read('OTHER.DAT', 4990, 64)).toEqual(noise(5000, 8).subarray(4990));
  });

  it("reads a deflated entry's range", async () => {
    const src = await zipSource(zipOf(8), 'a.zip');
    expect(await src.read('STTNG.ZIP', 1000, 64)).toEqual(big.subarray(1000, 1064));
    expect(await src.read('OTHER.DAT', 4990, 64)).toEqual(noise(5000, 8).subarray(4990));
  });

  it('successive deflated reads continue the stream', async () => {
    const src = await zipSource(zipOf(8), 'a.zip');
    expect(await src.read('STTNG.ZIP', 70_000, 65_536)).toEqual(big.subarray(70_000, 135_536));
    expect(await src.read('STTNG.ZIP', 150_000, 40_000)).toEqual(big.subarray(150_000, 190_000));
    expect(await src.read('STTNG.ZIP', 5000, 65_536)).toEqual(big.subarray(5000, 70_536));
    // (and straight after, the same range again, and one that starts inside the last chunk read)
    expect(await src.read('STTNG.ZIP', 5000, 65_536)).toEqual(big.subarray(5000, 70_536));
    expect(await src.read('STTNG.ZIP', 70_540, 10)).toEqual(big.subarray(70_540, 70_550));
  });

  it('a deflated read takes in only the compressed bytes it needs', async () => {
    const huge = noise(4_000_000, 13);
    const blob = new Blob([makeZip([{ name: 'cd/STTNG.ZIP', data: huge, method: 8 }]) as BlobPart]);
    let pulled = 0;
    // (each slice's stream gives 64 KiB a pull, as a file's does, and counts what is read from it)
    const counted = (b: Blob): Blob => ({
      slice: (a?: number, z?: number) => counted(b.slice(a, z)),
      stream: () => {
        let at = 0;
        return new ReadableStream<Uint8Array>({
          async pull(ctrl) {
            if (at >= b.size) { ctrl.close(); return; }
            const chunk = new Uint8Array(await b.slice(at, at + 65536).arrayBuffer());
            at += chunk.length;
            pulled += chunk.length;
            ctrl.enqueue(chunk);
          },
        }, { highWaterMark: 0 });
      },
      size: b.size,
      arrayBuffer: () => b.arrayBuffer(),
    }) as unknown as Blob;
    const src = await zipSource(counted(blob), 'a.zip');
    expect(await src.read('STTNG.ZIP', 1000, 64)).toEqual(huge.subarray(1000, 1064));
    await new Promise(res => setTimeout(res, 50));
    expect(pulled).toBeLessThan(512 * 1024);
  });

  it('an encrypted or unknown-method entry is refused', async () => {
    const src = await zipSource(zipOf(0, [
      { name: 'stunity/cd/LOCKED.DAT', data: noise(100, 10), flags: 1 },
      { name: 'stunity/cd/BZIP.DAT', data: noise(100, 11), method: 12 },
    ]), 'a.zip');
    for (const path of ['LOCKED.DAT', 'BZIP.DAT']) {
      const err = await src.read(path, 0, 10).catch(e => e);
      expect(err).toBeInstanceOf(GateError);
      expect(err.code).toBe('unsupported-zip');
    }
    // (the rest of the zip still reads)
    expect(await src.read('STTNG.ZIP', 0, 8)).toEqual(big.subarray(0, 8));
  });

  it('reads a ZIP64 zip', async () => {
    const blob = new Blob([makeZip([{ name: 'cd/STTNG.ZIP', data: big, method: 8 }, { name: 'cd/OTHER.DAT', data: noise(5000, 8) }], { zip64: true }) as BlobPart]);
    const src = await zipSource(blob, 'a.zip');
    expect(await src.read('STTNG.ZIP', 1000, 64)).toEqual(big.subarray(1000, 1064));
    expect(await src.read('OTHER.DAT', 1000, 64)).toEqual(noise(5000, 8).subarray(1000, 1064));
  });

  it('a file that is not a zip is unreadable', async () => {
    await expect(zipSource(new Blob([noise(1000, 12) as BlobPart]), 'a.zip')).rejects.toMatchObject({ code: 'unreadable' });
  });

  it("a zip whose bytes can't be read fails as the read did; one that can't be parsed is unreadable", async () => {
    const failing = (err: Error): Blob => ({ size: 1000, slice: () => ({ arrayBuffer: () => Promise.reject(err) }) }) as unknown as Blob;
    const gone = new DOMException('gone', 'NotReadableError');
    await expect(zipSource(failing(gone), 'a.zip')).rejects.toBe(gone);
    await expect(zipSource(failing(new RangeError('Offset is outside the bounds of the DataView')), 'a.zip')).rejects.toMatchObject({ code: 'unreadable' });
  });

  describe('a damaged zip is unreadable', () => {
    // (one entry, so its central record starts the directory; the end record's directory offset is 6 bytes from its end)
    const one = (zip64 = false) => makeZip([{ name: 'cd/STTNG.ZIP', data: noise(100, 1) }], { zip64 });
    const dirAt = (z: Uint8Array): number => new DataView(z.buffer).getUint32(z.length - 6, true);
    const open = (z: Uint8Array) => zipSource(new Blob([z as BlobPart]), 'a.zip');

    it('a directory past the end of the file', async () => {
      const z = one();
      new DataView(z.buffer).setUint32(z.length - 6, z.length + 100, true);
      await expect(open(z)).rejects.toMatchObject({ code: 'unreadable' });
    });

    it('a last central record that runs past the directory', async () => {
      const z = one();
      new DataView(z.buffer).setUint16(dirAt(z) + 32, 1000, true); // (its comment length)
      await expect(open(z)).rejects.toMatchObject({ code: 'unreadable' });
    });

    it('a ZIP64 field shorter than its values need', async () => {
      const z = one(true);
      // (the ZIP64 end record holds the directory's offset: the central record's extra field says 8 bytes, the record 12, for 24 needed)
      const v = new DataView(z.buffer);
      const cd = Number(v.getBigUint64(z.length - 22 - 20 - 56 + 48, true));
      const nameLen = v.getUint16(cd + 28, true);
      v.setUint16(cd + 30, 12, true);
      v.setUint16(cd + 46 + nameLen + 2, 8, true);
      await expect(open(z)).rejects.toMatchObject({ code: 'unreadable' });
    });

    it('a stored entry whose sizes differ', async () => {
      const z = one();
      new DataView(z.buffer).setUint32(dirAt(z) + 20, 50, true); // (its compressed size)
      const src = await open(z);
      await expect(src.read('STTNG.ZIP', 0, 10)).rejects.toMatchObject({ code: 'unreadable' });
    });
  });

  describe('a browser without deflate-raw', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it('refuses a deflated entry as an unsupported zip', async () => {
      const src = await zipSource(zipOf(8), 'a.zip');
      vi.stubGlobal('DecompressionStream', class { constructor() { throw new TypeError('Unsupported compression format'); } });
      await expect(src.read('STTNG.ZIP', 0, 10)).rejects.toMatchObject({ code: 'unsupported-zip' });
    });
  });

  it('a picked folder above the CD works', async () => {
    const files = fakeFiles({ 'stunity/cd/sttng.zip': big, 'stunity/cd/sub/beta.dat': FILES['SUB/BETA.DAT'], 'stunity/STTNG/GAME.EXE': noise(10, 1) }, 'top');
    const src = await sourceFromFiles(files);
    expect(src.has('STTNG.ZIP')).toBe(true);
    expect(src.has('SUB/BETA.DAT')).toBe(true);
    expect(src.has('GAME.EXE')).toBe(false);
    expect(await src.read('SUB/BETA.DAT', 100, 50)).toEqual(FILES['SUB/BETA.DAT'].subarray(100, 150));
    // (picking stunity/ itself, or cd/, finds the same root)
    expect(folderSource(fakeFiles({ 'cd/sttng.zip': big }, 'stunity')).has('STTNG.ZIP')).toBe(true);
    expect(folderSource(fakeFiles({ 'sttng.zip': big }, 'cd')).has('STTNG.ZIP')).toBe(true);
  });

  it('the shallowest STTNG.ZIP is the root', async () => {
    const src = await zipSource(new Blob([makeZip([
      { name: 'a/b/c/STTNG.ZIP', data: noise(10, 1) },
      { name: 'a/b/c/DEEP.DAT', data: noise(10, 2) },
      { name: 'a/STTNG.ZIP', data: noise(10, 3) },
      { name: 'a/TOP.DAT', data: noise(10, 4) },
    ]) as BlobPart]), 'a.zip');
    expect(src.has('TOP.DAT')).toBe(true);
    expect(src.has('B/C/DEEP.DAT')).toBe(true);
    expect(await src.read('STTNG.ZIP', 0, 10)).toEqual(noise(10, 3));
  });

  it('of two STTNG.ZIPs as shallow, the root is the one with more of the CD beside it, whatever their order', async () => {
    const cd = [
      { name: 'b/STTNG.ZIP', data: noise(10, 1) },
      { name: 'b/ONE.DAT', data: noise(10, 2) },
      { name: 'b/TWO.DAT', data: noise(10, 3) },
    ];
    const lone = [{ name: 'a/STTNG.ZIP', data: noise(10, 4) }, { name: 'a/NOTES/README.TXT', data: noise(10, 5) }];
    for (const entries of [[...cd, ...lone], [...lone, ...cd], [...cd].reverse().concat(lone)]) {
      const src = await zipSource(new Blob([makeZip(entries) as BlobPart]), 'a.zip');
      expect(src.has('ONE.DAT')).toBe(true);
      expect(await src.read('STTNG.ZIP', 0, 10)).toEqual(noise(10, 1));
      const folder = folderSource(fakeFiles(Object.fromEntries(entries.map(e => [e.name, e.data])), 'top'));
      expect(folder.has('TWO.DAT')).toBe(true);
      expect(await folder.read('STTNG.ZIP', 0, 10)).toEqual(noise(10, 1));
    }
  });

  describe("the CD's own STTNG.ZIP, picked loose", () => {
    const params: GateParams = {
      version: 1, salt: Uint8Array.from({ length: 32 }, (_, i) => i),
      ranges: [{ path: 'STTNG.ZIP', offset: 5000, length: 65536 }, { path: 'ALPHA.DAT', offset: 6000, length: 60000 }],
    };
    // (files chosen one by one, or dropped without a folder: no webkitRelativePath)
    const loose = (map: Record<string, Uint8Array>): File[] => Object.entries(map).map(([name, data]) => new File([data as BlobPart], name));

    it("with the CD's other files, is read as the CD's folder", async () => {
      const disc = { 'STTNG.ZIP': big, 'ALPHA.DAT': FILES['ALPHA.DAT'] };
      const d = await rangeDigests(folderSource(fakeFiles(disc)), params);
      const check = await seal(await deriveGateKey(d, params.salt), await deriveIvKey(d, params.salt), 'check', new TextEncoder().encode(CHECK_PLAINTEXT));
      for (const files of [loose(disc), loose(disc).reverse()]) {
        const src = await sourceFromFiles(files);
        expect((await unlock(src, params, check)).type).toBe('secret');
      }
    });

    it("alone, is missing the CD's other files", async () => {
      const src = await sourceFromFiles(loose({ 'sttng.zip': big }));
      await expect(rangeDigests(src, params)).rejects.toMatchObject({ code: 'missing-file', detail: 'ALPHA.DAT' });
    });
  });

  it('unlock works through a zip', async () => {
    const params: GateParams = {
      version: 1, salt: Uint8Array.from({ length: 32 }, (_, i) => i),
      ranges: [{ path: 'STTNG.ZIP', offset: 5000, length: 65536 }, { path: 'SUB/BETA.DAT', offset: 5000, length: 4000 }, { path: 'ALPHA.DAT', offset: 6000, length: 60000 }],
    };
    const disc = { 'sttng.zip': big, 'sub/beta.dat': FILES['SUB/BETA.DAT'], 'alpha.dat': FILES['ALPHA.DAT'] };
    const d = await rangeDigests(folderSource(fakeFiles(disc)), params);
    const check = await seal(await deriveGateKey(d, params.salt), await deriveIvKey(d, params.salt), 'check', new TextEncoder().encode(CHECK_PLAINTEXT));
    for (const method of [0, 8]) {
      const zip = makeZip(Object.entries(disc).map(([path, data]) => ({ name: `x/cd/${path}`, data, method })));
      const src = await sourceFromFiles([new File([zip as BlobPart], 'Copy.ZIP')]);
      expect((await unlock(src, params, check)).type).toBe('secret');
    }
  });
});
