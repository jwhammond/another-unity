// SPDX-License-Identifier: GPL-3.0-or-later
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeGrey16, decodesAsGrey, decodeU16, encodeGrey16, pngInfo } from './grey16';

const REFUSED = 'a depth map is a greyscale PNG, 8 or 16 bits, not interlaced';
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A PNG around already filtered scanlines, its zlib stream split over two IDAT chunks. */
function png(width: number, height: number, bitDepth: number, colorType: number, scanlines: number[], interlace = 0): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([bitDepth, colorType, 0, 0, interlace], 8);
  const z = deflateSync(Uint8Array.from(scanlines));
  return new Uint8Array(Buffer.concat([
    Buffer.from(SIGNATURE), chunk('IHDR', ihdr), chunk('IDAT', z.subarray(0, 3)), chunk('IDAT', z.subarray(3)), chunk('IEND', new Uint8Array()),
  ]));
}

/** Filters each row under its own type, by the PNG specification's definitions. */
function filtered(rows: number[][], types: number[], bpp: number): number[] {
  return rows.flatMap((row, y) => {
    const type = types[y]!;
    return [type, ...row.map((x, i) => {
      const a = row[i - bpp] ?? 0, b = rows[y - 1]?.[i] ?? 0, c = rows[y - 1]?.[i - bpp] ?? 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      return (x - [0, a, b, Math.floor((a + b) / 2), paeth][type]!) & 0xff;
    })];
  });
}

describe('grey16', () => {
  it('round-trips 16-bit values', async () => {
    const g = { width: 3, height: 2, data: Uint16Array.of(0, 1, 255, 256, 65534, 65535) };
    const bytes = await encodeGrey16(g);
    expect(pngInfo(bytes)).toEqual({ width: 3, height: 2, bitDepth: 16, colorType: 0, interlace: 0 });
    expect(await decodeGrey16(bytes)).toEqual(g);
  });

  it('refuses to encode data that does not fill the picture', async () => {
    await expect(encodeGrey16({ width: 2, height: 2, data: Uint16Array.of(1, 2, 3) })).rejects.toThrow('the depth map has 3 values: 2×2 needs 4');
    await expect(encodeGrey16({ width: 1, height: 1, data: Uint16Array.of(1, 2) })).rejects.toThrow('the depth map has 2 values: 1×1 needs 1');
  });

  it('writes filter 0 rows, big endian, with a CRC on every chunk', async () => {
    const bytes = Buffer.from(await encodeGrey16({ width: 2, height: 2, data: Uint16Array.of(0x0102, 0x0304, 0x0506, 0x0708) }));
    expect([...bytes.subarray(0, 8)]).toEqual(SIGNATURE);
    const types: string[] = [], idat: Buffer[] = [];
    for (let at = 8; at < bytes.length;) {
      const length = bytes.readUInt32BE(at);
      const body = bytes.subarray(at + 4, at + 8 + length);
      expect(bytes.readUInt32BE(at + 8 + length)).toBe(crc32(body));
      types.push(body.toString('latin1', 0, 4));
      if (types.at(-1) === 'IDAT') idat.push(body.subarray(4));
      at += length + 12;
    }
    expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect([...inflateSync(Buffer.concat(idat))]).toEqual([0, 1, 2, 3, 4, 0, 5, 6, 7, 8]);
  });

  it('undoes all five row filters', async () => {
    const values = [
      [0x1234, 0xfffe, 0x0001, 0x8000],
      [0x00ff, 0xff00, 0x7f80, 0x0102],
      [0xfedc, 0x0000, 0xabcd, 0xffff],
      [0x4000, 0x3fff, 0x0100, 0xc8c8],
      // Under Paeth its third byte takes up-left: left 0x41, up 0x3f, up-left 0x40. Others take left and up.
      [0x4101, 0x0a0b, 0xf0f1, 0x2030],
    ];
    const rows = values.map((row) => row.flatMap((v) => [v >> 8, v & 0xff]));
    const got = await decodeGrey16(png(4, 5, 16, 0, filtered(rows, [0, 1, 2, 3, 4], 2)));
    expect(got).toEqual({ width: 4, height: 5, data: Uint16Array.from(values.flat()) });
  });

  it('widens an 8-bit grey PNG by 257', async () => {
    // The second Paeth byte takes up-left: left 20, up 5, up-left 12.
    const got = await decodeGrey16(png(3, 2, 8, 0, filtered([[12, 5, 255], [20, 7, 9]], [1, 4], 1)));
    expect(got.data).toEqual(Uint16Array.of(3084, 1285, 65535, 5140, 1799, 2313));
  });

  it('reports an RGB PNG and refuses to decode it', async () => {
    const rgb = png(1, 1, 8, 2, [0, 10, 20, 30]);
    expect(pngInfo(rgb)).toEqual({ width: 1, height: 1, bitDepth: 8, colorType: 2, interlace: 0 });
    await expect(decodeGrey16(rgb)).rejects.toThrow(REFUSED);
  });

  it('refuses other grey depths and interlacing', async () => {
    await expect(decodeGrey16(png(8, 1, 1, 0, [0, 0]))).rejects.toThrow(REFUSED);
    await expect(decodeGrey16(png(1, 1, 16, 0, [0, 0, 0], 1))).rejects.toThrow(REFUSED);
  });

  it('says by the IHDR which PNGs it decodes', () => {
    expect(decodesAsGrey(pngInfo(png(1, 1, 16, 0, [0, 0, 0])))).toBe(true);
    expect(decodesAsGrey(pngInfo(png(1, 1, 8, 0, [0, 0])))).toBe(true);
    expect(decodesAsGrey(pngInfo(png(8, 1, 1, 0, [0, 0])))).toBe(false);
    expect(decodesAsGrey(pngInfo(png(1, 1, 8, 2, [0, 10, 20, 30])))).toBe(false);
    expect(decodesAsGrey(pngInfo(png(1, 1, 16, 0, [0, 0, 0], 1)))).toBe(false);
  });

  it('refuses what is not a PNG, and one that stops short', async () => {
    expect(() => pngInfo(Uint8Array.of(1, 2, 3))).toThrow('not a PNG');
    expect(() => pngInfo(Uint8Array.from(SIGNATURE))).toThrow('not a PNG');
    await expect(decodeGrey16(png(2, 2, 16, 0, [0, 0, 1, 0, 2]))).rejects.toThrow('not a PNG');
    await expect(decodeGrey16(png(1, 1, 8, 0, [5, 0]))).rejects.toThrow('not a PNG');
  });

  it('refuses a PNG with no IDAT or a corrupt zlib stream', async () => {
    const good = Buffer.from(png(1, 1, 8, 0, [0, 5]));
    const noIdat = new Uint8Array(Buffer.concat([good.subarray(0, 33), chunk('IEND', new Uint8Array())]));
    const corrupt = new Uint8Array(Buffer.concat([good.subarray(0, 33), chunk('IDAT', Uint8Array.of(1, 2, 3, 4)), chunk('IEND', new Uint8Array())]));
    await expect(decodeGrey16(noIdat)).rejects.toThrow('not a PNG');
    await expect(decodeGrey16(corrupt)).rejects.toThrow('not a PNG');
  });

  it('reads raw little-endian depth', () => {
    expect(decodeU16(Uint8Array.of(0x34, 0x12), 1, 1)).toEqual(Uint16Array.of(0x1234));
    // A view that starts on an odd byte of its buffer.
    expect(decodeU16(Uint8Array.of(9, 1, 0, 2, 0).subarray(1), 2, 1)).toEqual(Uint16Array.of(1, 2));
    expect(() => decodeU16(Uint8Array.of(1, 2, 3), 2, 1)).toThrow('the raw depth is 3 bytes: 2×1 needs 4');
  });
});
