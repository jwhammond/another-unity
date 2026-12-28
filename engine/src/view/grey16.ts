// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 16-bit greyscale PNGs, which a canvas cannot read or write without cutting them to 8 bits, and raw 16-bit depth. No DOM and no dependency:
 * zlib comes from the compression streams that the browser and Node both have.
 */

/** A 16-bit grey picture, top row first. */
export interface Grey16 { width: number; height: number; data: Uint16Array }

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const REFUSED = 'a depth map is a greyscale PNG, 8 or 16 bits, not interlaced';

/** What a PNG's IHDR says. */
export interface PngInfo { width: number; height: number; bitDepth: number; colorType: number; interlace: number }

/** What the IHDR says, without decoding the picture. */
export function pngInfo(bytes: Uint8Array): PngInfo {
  // The signature, then IHDR: its length, its name, 13 bytes of data and a CRC.
  if (bytes.length < 33 || SIGNATURE.some((b, i) => bytes[i] !== b) || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') {
    throw new Error('not a PNG');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: dv.getUint32(16), height: dv.getUint32(20), bitDepth: bytes[24]!, colorType: bytes[25]!, interlace: bytes[28]! };
}

/** Whether decodeGrey16 reads a PNG with this IHDR: greyscale, 8 or 16 bits, not interlaced. */
export function decodesAsGrey({ bitDepth, colorType, interlace }: PngInfo): boolean {
  return colorType === 0 && (bitDepth === 8 || bitDepth === 16) && interlace === 0;
}

export async function decodeGrey16(bytes: Uint8Array): Promise<Grey16> {
  const info = pngInfo(bytes);
  if (!decodesAsGrey(info)) throw new Error(REFUSED);
  const { width, height, bitDepth } = info;

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = dv.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') idat.push(bytes.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  // No IDAT and a corrupt zlib stream both fail here; the platform's own error is put as "not a PNG".
  const raw = await pipe(idat, new DecompressionStream('deflate')).catch(() => {
    throw new Error('not a PNG');
  });

  const bpp = bitDepth / 8;
  const stride = width * bpp;
  if (raw.length !== (stride + 1) * height) throw new Error('not a PNG');
  const data = new Uint16Array(width * height);
  let above: Uint8Array = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const row = raw.subarray(start + 1, start + 1 + stride);
    unfilter(raw[start]!, row, above, bpp);
    for (let x = 0; x < width; x++) data[y * width + x] = bpp === 2 ? (row[2 * x]! << 8) | row[2 * x + 1]! : row[x]! * 257;
    above = row;
  }
  return { width, height, data };
}

/** Restores a scanline in place from the bytes to its left (a), above (b) and above left (c). */
function unfilter(type: number, row: Uint8Array, above: Uint8Array, bpp: number): void {
  if (type > 4) throw new Error('not a PNG');
  if (type === 0) return;
  for (let i = 0; i < row.length; i++) {
    const a = i < bpp ? 0 : row[i - bpp]!;
    const b = above[i]!;
    const c = i < bpp ? 0 : above[i - bpp]!;
    // A Uint8Array keeps the sum modulo 256.
    row[i] = row[i]! + (type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : paeth(a, b, c));
  }
}

function paeth(a: number, b: number, c: number): number {
  const pa = Math.abs(b - c);
  const pb = Math.abs(a - c);
  const pc = Math.abs(a + b - 2 * c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export async function encodeGrey16({ width, height, data }: Grey16): Promise<Uint8Array> {
  if (data.length !== width * height) throw new Error(`the depth map has ${data.length} values: ${width}×${height} needs ${width * height}`);
  const ihdr = new Uint8Array(13);
  const head = new DataView(ihdr.buffer);
  head.setUint32(0, width);
  head.setUint32(4, height);
  ihdr[8] = 16; // bit depth; colour type, compression, filter method and interlace stay 0

  const stride = width * 2 + 1; // each scanline starts with its filter type, 0
  const raw = new Uint8Array(stride * height);
  const rows = new DataView(raw.buffer);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.setUint16(y * stride + 1 + 2 * x, data[y * width + x]!);
  }

  const idat = await pipe([raw], new CompressionStream('deflate'));
  return join([Uint8Array.from(SIGNATURE), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array())]);
}

/** Raw little-endian 16-bit depth, top row first. */
export function decodeU16(bytes: Uint8Array, width: number, height: number): Uint16Array {
  const needed = width * height * 2;
  if (bytes.length !== needed) throw new Error(`the raw depth is ${bytes.length} bytes: ${width}×${height} needs ${needed}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint16Array.from({ length: width * height }, (_, i) => dv.getUint16(2 * i, true));
}

async function pipe(parts: Uint8Array[], through: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const stream = new Blob(parts.map((p) => new Uint8Array(p))).stream().pipeThrough(through);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

/** A chunk: its data's length, its name, the data, and the CRC-32 of name and data. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of out.subarray(4, 8 + data.length)) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  dv.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}
