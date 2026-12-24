// SPDX-License-Identifier: GPL-3.0-or-later
// Reading the player's CD in the browser: a picked folder, an ISO 9660 image, a BIN/CUE, or a .zip of the CD's files. Blob/File,
// DecompressionStream and WebCrypto only, so the same code runs in the page and under Node. Images and zips are read lazily, with Blob.slice.
import { GateError } from './crypto';
import type { GateParams } from './params';
import { CHECK_PLAINTEXT, deriveGateKey, open } from './crypto';

export interface CdSource {
  label: string;
  /** Set when the files are a .zip's: what's missing is then missing from the .zip. */
  zip?: true;
  has(path: string): boolean;
  read(path: string, offset: number, length: number): Promise<Uint8Array>;
}

const SECTOR = 2048;
const RAW_SECTOR = 2352;
const RAW_DATA_AT = 16;
const MAX_DIRS = 20000;

/** Upper-case, `/` separators, no `;1` version suffix and no one trailing dot. `dropFirst` drops the picked folder's name. */
export function normalizeCdPath(p: string, dropFirst = false): string {
  let segs = p.toUpperCase().replace(/\\/g, '/').split('/').filter(s => s !== '');
  if (dropFirst) segs = segs.slice(1);
  if (segs.length) {
    let last = segs[segs.length - 1].replace(/;\d+$/, '');
    if (last.endsWith('.')) last = last.slice(0, -1);
    segs[segs.length - 1] = last;
  }
  return segs.join('/');
}

async function bytesOf(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

/**
 * The CD's root among `paths` (normalized): the directory of the shallowest STTNG.ZIP, as a prefix (`''` at the top), or undefined
 * with none. Of several as shallow, the one with the most files beside it (more of the CD), then the first by name: never by order.
 */
function cdRoot(paths: Iterable<string>): string | undefined {
  const all = [...paths];
  const roots = all.filter(p => p === 'STTNG.ZIP' || p.endsWith('/STTNG.ZIP')).map(p => p.slice(0, -'STTNG.ZIP'.length));
  if (roots.length === 0) return undefined;
  const depth = (r: string): number => r.split('/').length;
  const shallowest = Math.min(...roots.map(depth));
  const tied = roots.filter(r => depth(r) === shallowest);
  if (tied.length === 1) return tied[0];
  const beside = (r: string): number => all.filter(p => p.startsWith(r) && !p.slice(r.length).includes('/')).length;
  return tied.map(r => ({ r, n: beside(r) })).sort((a, b) => b.n - a.n || (a.r < b.r ? -1 : a.r > b.r ? 1 : 0))[0].r;
}

/** The entries under the CD's root, by their paths from it; with no root, `byPath` itself. */
function fromCdRoot<T>(byPath: Map<string, T>): Map<string, T> {
  const root = cdRoot(byPath.keys());
  if (root === undefined) return byPath;
  return new Map([...byPath].filter(([k]) => k.startsWith(root)).map(([k, v]) => [k.slice(root.length), v]));
}

export function folderSource(files: File[]): CdSource {
  // (the CD's root is wherever its STTNG.ZIP is, so the player may pick the CD's folder or any folder above it)
  const full = new Map<string, File>();
  for (const f of files) full.set(normalizeCdPath(f.webkitRelativePath || f.name), f);
  let byPath = fromCdRoot(full);
  if (byPath === full) {
    byPath = new Map();
    for (const f of files) byPath.set(normalizeCdPath(f.webkitRelativePath || f.name, !!f.webkitRelativePath), f);
  }
  // Without a STTNG.ZIP the player may still have picked a parent of the CD's folder; then the CD's paths are found under a prefix.
  const find = (path: string): File | undefined => {
    const want = normalizeCdPath(path);
    const exact = byPath.get(want);
    if (exact) return exact;
    const hits = [...byPath.entries()].filter(([k]) => k.endsWith('/' + want));
    return hits.length === 1 ? hits[0][1] : undefined;
  };
  const first = files[0]?.webkitRelativePath?.split('/')[0] ?? '';
  return {
    label: first || 'folder',
    has: path => find(path) !== undefined,
    async read(path, offset, length) {
      const f = find(path);
      if (!f) throw new GateError('missing-file', normalizeCdPath(path));
      return bytesOf(f.slice(offset, offset + length));
    },
  };
}

interface Extent { lba: number; size: number }

const u32 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset).getUint32(at, true);

/** Walks every directory once, up front (`has` is synchronous), over `readLogical`, the 2048-byte-sector user data. */
async function discSource(readLogical: (pos: number, len: number) => Promise<Uint8Array>, label: string): Promise<CdSource> {
  const pvd = await readLogical(16 * SECTOR, SECTOR);
  if (pvd.length < SECTOR || pvd[0] !== 1 || String.fromCharCode(...pvd.subarray(1, 6)) !== 'CD001') throw new GateError('unreadable', 'no ISO 9660 volume');
  const root: Extent = { lba: u32(pvd, 156 + 2), size: u32(pvd, 156 + 10) };
  const files = new Map<string, Extent>();
  const seen = new Set<number>([root.lba]);
  const queue: { dir: Extent; prefix: string }[] = [{ dir: root, prefix: '' }];
  for (let q = 0; q < queue.length; q++) {
    if (q > MAX_DIRS) throw new GateError('unreadable', 'too many directories');
    const { dir, prefix } = queue[q];
    const data = await readLogical(dir.lba * SECTOR, dir.size);
    if (data.length < dir.size) throw new GateError('unreadable', 'short directory');
    let at = 0;
    while (at < data.length) {
      const len = data[at];
      // Records never straddle a sector; zero padding ends a sector's records.
      if (len === 0) { at = (Math.floor(at / SECTOR) + 1) * SECTOR; continue; }
      if (at + len > data.length || len < 34) break;
      const idLen = data[at + 32];
      const id = data.subarray(at + 33, at + 33 + idLen);
      const isDir = (data[at + 25] & 2) !== 0;
      if (!(idLen === 1 && (id[0] === 0 || id[0] === 1))) {
        const name = normalizeCdPath(String.fromCharCode(...id));
        const path = prefix ? `${prefix}/${name}` : name;
        const ext: Extent = { lba: u32(data, at + 2), size: u32(data, at + 10) };
        if (isDir) {
          if (!seen.has(ext.lba)) { seen.add(ext.lba); queue.push({ dir: ext, prefix: path }); }
        } else {
          files.set(path, ext);
        }
      }
      at += len;
    }
  }
  return {
    label,
    has: path => files.has(normalizeCdPath(path)),
    async read(path, offset, length) {
      const norm = normalizeCdPath(path);
      const f = files.get(norm);
      if (!f) throw new GateError('missing-file', norm);
      const end = Math.min(offset + length, f.size);
      if (end <= offset) return new Uint8Array(0);
      return readLogical(f.lba * SECTOR + offset, end - offset);
    },
  };
}

export async function isoSource(image: Blob, label: string): Promise<CdSource> {
  return discSource(async (pos, len) => bytesOf(image.slice(pos, pos + len)), label);
}

/** The first MODE1/2352 track of the CUE's first FILE (audio tracks and later FILEs are ignored). */
function firstDataTrackStart(cueText: string): number {
  let fileCount = 0;
  let inTrack = false;
  for (const line of cueText.split(/\r?\n/)) {
    const t = line.trim();
    if (/^FILE\s/i.test(t)) { if (++fileCount > 1) break; continue; }
    if (fileCount !== 1) continue;
    if (/^TRACK\s/i.test(t)) { inTrack = /^TRACK\s+\d+\s+MODE1\/2352\b/i.test(t); continue; }
    const idx = /^INDEX\s+01\s+(\d+):(\d+):(\d+)/i.exec(t);
    if (inTrack && idx) return (Number(idx[1]) * 60 + Number(idx[2])) * 75 + Number(idx[3]);
    if (inTrack && /^TRACK\s/i.test(t)) break;
  }
  if (!inTrack) throw new GateError('unreadable', 'no MODE1/2352 track in the cue');
  return 0;
}

export async function binCueSource(bin: Blob, cueText: string, label: string): Promise<CdSource> {
  const start = firstDataTrackStart(cueText) * RAW_SECTOR;
  return discSource(async (pos, len) => {
    const first = Math.floor(pos / SECTOR);
    const last = Math.floor((pos + len - 1) / SECTOR);
    const raw = await bytesOf(bin.slice(start + first * RAW_SECTOR, start + (last + 1) * RAW_SECTOR));
    const out = new Uint8Array(len);
    let written = 0;
    for (let s = first; s <= last; s++) {
      const base = (s - first) * RAW_SECTOR + RAW_DATA_AT;
      if (base >= raw.length) break;
      const from = s === first ? pos - first * SECTOR : 0;
      const to = Math.min(SECTOR, pos + len - s * SECTOR, raw.length - base);
      if (to <= from) break;
      out.set(raw.subarray(base + from, base + to), written);
      written += to - from;
    }
    return written === len ? out : out.subarray(0, written);
  }, label);
}

interface ZipEntry { method: number; flags: number; compSize: number; size: number; localAt: number; dataAt?: number }
/** Where a deflated entry's stream has got to: `pos` decompressed bytes are behind `pending`, the rest of the last chunk read. */
interface ZipCursor { inflater: Inflater; pos: number; pending: Uint8Array }

/**
 * A deflated stream's decompressed chunks, one at a time. The compressed bytes are fed in only while a chunk is waited for:
 * piping straight into DecompressionStream can run ahead of the reader (Node's runs to the end of the stream, holding all of it).
 */
class Inflater {
  private readonly input: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;
  private readonly writer: WritableStreamDefaultWriter<BufferSource>;
  private readonly output: ReadableStreamDefaultReader<Uint8Array>;
  private writing?: Promise<void>;
  private closed = false;

  constructor(compressed: Blob) {
    let ds: DecompressionStream;
    // (Safari before 16.4 and Firefox before 113 have no deflate-raw)
    try { ds = new DecompressionStream('deflate-raw'); } catch { throw new GateError('unsupported-zip', 'no deflate-raw'); }
    this.input = compressed.stream().getReader();
    this.writer = ds.writable.getWriter();
    this.output = ds.readable.getReader();
    // (a failed write fails the output too, and that's where it is reported)
    this.writer.closed.catch(() => {});
  }

  /** The next chunk, or undefined at the end. */
  async next(): Promise<Uint8Array | undefined> {
    const out = this.output.read();
    let got = false;
    const settled = out.then(() => { got = true; }, () => { got = true; });
    while (!got) {
      if (!this.writing && !this.closed) {
        const r = await this.input.read();
        if (r.done) this.closed = true;
        // (one write at a time; a failed one ends the feeding)
        this.writing = (r.done ? this.writer.close() : this.writer.write(r.value))
          .then(() => { this.writing = undefined; }, () => { this.writing = undefined; this.closed = true; });
      }
      // (the write may wait for the chunk to be read: whichever comes first)
      await Promise.race([this.writing ?? settled, settled]);
    }
    const r = await out;
    return r.done ? undefined : r.value;
  }

  cancel(): void {
    void this.input.cancel().catch(() => {});
    void this.output.cancel().catch(() => {});
  }
}

const ZIP_END = 0x06054b50;
const ZIP64_END = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
const ZIP_MAX_COMMENT = 65535;
const ZIP_MAX_DIRECTORY = 64 << 20;

const u16 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset).getUint16(at, true);
const u64 = (b: Uint8Array, at: number): number => u32(b, at) + u32(b, at + 4) * 0x1_0000_0000;

/** The central directory's offset, size and entry count, from the end record (and the ZIP64 end record when there is one). */
async function zipDirectory(zip: Blob): Promise<{ at: number; size: number; count: number }> {
  const tailAt = Math.max(0, zip.size - (ZIP_MAX_COMMENT + 22));
  const tail = await bytesOf(zip.slice(tailAt));
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) === ZIP_END && i + 22 + u16(tail, i + 20) <= tail.length) { end = i; break; }
  }
  if (end < 0) throw new GateError('unreadable', 'no zip directory');
  let count = u16(tail, end + 10);
  let size = u32(tail, end + 12);
  let at = u32(tail, end + 16);
  // (a ZIP64 zip says so with a locator just before the end record; its fields there are then 0xFFFF or 0xFFFFFFFF)
  if (end >= 20 && u32(tail, end - 20) === ZIP64_LOCATOR) {
    const recAt = u64(tail, end - 20 + 8);
    const rec = await bytesOf(zip.slice(recAt, recAt + 56));
    if (rec.length < 56 || u32(rec, 0) !== ZIP64_END) throw new GateError('unreadable', 'no ZIP64 end record');
    count = u64(rec, 32);
    size = u64(rec, 40);
    at = u64(rec, 48);
  }
  if (size > ZIP_MAX_DIRECTORY || at + size > zip.size) throw new GateError('unreadable', 'bad zip directory');
  return { at, size, count };
}

/** The central directory's files (directories are left out), by normalized path. */
function zipEntries(dir: Uint8Array, count: number): Map<string, ZipEntry> {
  const out = new Map<string, ZipEntry>();
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > dir.length || u32(dir, at) !== ZIP_CENTRAL) throw new GateError('unreadable', 'bad zip directory');
    const flags = u16(dir, at + 8);
    const nameLen = u16(dir, at + 28);
    const extraLen = u16(dir, at + 30);
    const commentLen = u16(dir, at + 32);
    if (at + 46 + nameLen + extraLen + commentLen > dir.length) throw new GateError('unreadable', 'bad zip directory');
    const nameBytes = dir.subarray(at + 46, at + 46 + nameLen);
    // (bit 11: the name is UTF-8; otherwise it's code page 437, which for the CD's names is ASCII)
    const name = flags & 0x800 ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes);
    const e: ZipEntry = { method: u16(dir, at + 10), flags, compSize: u32(dir, at + 20), size: u32(dir, at + 24), localAt: u32(dir, at + 42) };
    // (a ZIP64 entry keeps what doesn't fit in 32 bits in its extra field 0x0001, in this order, only the fields that are 0xFFFFFFFF)
    const extra = dir.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
    for (let x = 0; x + 4 <= extra.length; x += 4 + u16(extra, x + 2)) {
      const fieldEnd = x + 4 + u16(extra, x + 2);
      if (fieldEnd > extra.length) throw new GateError('unreadable', 'bad zip directory');
      if (u16(extra, x) !== 0x0001) continue;
      let v = x + 4;
      // (each value it needs must be inside the field)
      const next = (): number => {
        if (v + 8 > fieldEnd) throw new GateError('unreadable', 'bad zip directory');
        const r = u64(extra, v);
        v += 8;
        return r;
      };
      if (e.size === 0xffffffff) e.size = next();
      if (e.compSize === 0xffffffff) e.compSize = next();
      if (e.localAt === 0xffffffff) e.localAt = next();
    }
    if (!name.endsWith('/')) out.set(normalizeCdPath(name), e);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * A .zip of the CD's files (a DOSBox copy, say), its root wherever its STTNG.ZIP is. Stored entries are sliced; deflated ones are
 * streamed through DecompressionStream from their start, holding only the range asked for and one chunk, and a later read of the
 * same entry carries on from where the last one stopped.
 */
export async function zipSource(zip: Blob, label: string): Promise<CdSource> {
  let files: Map<string, ZipEntry>;
  // (a directory that can't be parsed means the file isn't a zip that can be read; a read that failed is reported as it is)
  try {
    const dir = await zipDirectory(zip);
    files = fromCdRoot(zipEntries(await bytesOf(zip.slice(dir.at, dir.at + dir.size)), dir.count));
  } catch (e) {
    throw e instanceof RangeError ? new GateError('unreadable', 'bad zip directory') : e;
  }
  const cursors = new Map<ZipEntry, ZipCursor>();

  async function dataAt(e: ZipEntry): Promise<number> {
    if (e.dataAt === undefined) {
      const local = await bytesOf(zip.slice(e.localAt, e.localAt + 30));
      if (local.length < 30 || u32(local, 0) !== ZIP_LOCAL) throw new GateError('unreadable', 'bad zip entry');
      e.dataAt = e.localAt + 30 + u16(local, 26) + u16(local, 28);
    }
    return e.dataAt;
  }

  async function inflated(e: ZipEntry, offset: number, end: number): Promise<Uint8Array> {
    let c = cursors.get(e);
    // (a read before the cursor starts the stream again)
    if (!c || offset < c.pos) {
      c?.inflater.cancel();
      const start = await dataAt(e);
      c = { inflater: new Inflater(zip.slice(start, start + e.compSize)), pos: 0, pending: new Uint8Array(0) };
      cursors.set(e, c);
    }
    const out = new Uint8Array(end - offset);
    let filled = 0;
    while (c.pos < end) {
      let chunk = c.pending;
      if (chunk.length === 0) {
        let next: Uint8Array | undefined;
        // (a stream that failed is not carried on from)
        try { next = await c.inflater.next(); } catch (err) { cursors.delete(e); c.inflater.cancel(); throw err; }
        if (!next) break;
        chunk = next;
      }
      const from = Math.max(offset, c.pos);
      const to = Math.min(end, c.pos + chunk.length);
      if (to > from) { out.set(chunk.subarray(from - c.pos, to - c.pos), from - offset); filled = to - offset; }
      const used = Math.min(chunk.length, end - c.pos);
      c.pending = chunk.subarray(used);
      c.pos += used;
    }
    return filled === out.length ? out : out.subarray(0, filled);
  }

  async function readEntry(path: string, offset: number, length: number): Promise<Uint8Array> {
    const norm = normalizeCdPath(path);
    const e = files.get(norm);
    if (!e) throw new GateError('missing-file', norm);
    // (bit 0, or bit 6 for strong encryption: the entry is encrypted)
    if (e.flags & 0x41) throw new GateError('unsupported-zip', 'an encrypted entry');
    if (e.method !== 0 && e.method !== 8) throw new GateError('unsupported-zip', `compression method ${e.method}`);
    if (e.method === 0 && e.size !== e.compSize) throw new GateError('unreadable', 'bad zip entry');
    const end = Math.min(offset + length, e.size);
    if (end <= offset) return new Uint8Array(0);
    if (e.method === 8) return inflated(e, offset, end);
    const start = await dataAt(e);
    return bytesOf(zip.slice(start + offset, start + end));
  }

  // (one read at a time, so two can't share a cursor)
  let queue: Promise<unknown> = Promise.resolve();
  return {
    label,
    zip: true,
    has: path => files.has(normalizeCdPath(path)),
    read(path, offset, length) {
      const next = queue.then(() => readEntry(path, offset, length));
      queue = next.catch(() => {});
      return next;
    },
  };
}

const ext = (f: File, e: string): boolean => f.name.toLowerCase().endsWith(e);

export async function sourceFromFiles(files: File[]): Promise<CdSource> {
  // Image files (and zips) are picked one by one; a picked folder (webkitRelativePath set) is a folder of the CD's files.
  const loose = files.filter(f => !f.webkitRelativePath);
  const iso = loose.find(f => ext(f, '.iso'));
  if (iso) return isoSource(iso, iso.name);
  // (the CD's own STTNG.ZIP among them: these are the CD's files, picked or dropped one by one, not a .zip of them)
  if (loose.some(f => normalizeCdPath(f.name) === 'STTNG.ZIP')) return folderSource(files);
  const zip = loose.find(f => ext(f, '.zip'));
  if (zip) return zipSource(zip, zip.name);
  const bin = loose.find(f => ext(f, '.bin'));
  const cue = loose.find(f => ext(f, '.cue'));
  if (bin && !cue) throw new GateError('no-cue');
  if (cue && !bin) throw new GateError('no-bin');
  if (bin && cue) return binCueSource(bin, await cue.text(), bin.name);
  return folderSource(files);
}

async function sha256(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', b as BufferSource));
}

/** Each range's SHA-256, over exactly its bytes. A short read means the bytes aren't the CD's. */
export async function rangeDigests(src: CdSource, p: GateParams): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (const r of p.ranges) {
    if (!src.has(r.path)) throw new GateError('missing-file', r.path);
    let bytes: Uint8Array;
    try { bytes = await src.read(r.path, r.offset, r.length); }
    catch (e) { throw e instanceof GateError ? e : new GateError('unreadable', r.path); }
    if (bytes.length !== r.length) throw new GateError('wrong-files');
    out.push(await sha256(bytes));
  }
  return out;
}

/** The gate's key from the CD, proved by opening the sealed check. */
export async function unlock(src: CdSource, p: GateParams, check: Uint8Array): Promise<CryptoKey> {
  const key = await deriveGateKey(await rangeDigests(src, p), p.salt);
  let plain: Uint8Array;
  try { plain = await open(key, check); }
  catch (e) { throw e instanceof GateError && e.code === 'wrong-key' ? new GateError('wrong-files') : e; }
  if (new TextDecoder().decode(plain) !== CHECK_PLAINTEXT) throw new GateError('wrong-files');
  return key;
}
