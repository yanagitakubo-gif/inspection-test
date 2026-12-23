// ZIPの読み書き(写真は圧縮済みなので無圧縮で書く)。大きなファイルもメモリに全部載せずに扱う
import { inflateSync } from 'fflate';
import { crc32 } from './hash';

export interface ZipEntry { name: string; size: number; csize: number; method: number; offset: number; crc: number; }
export interface ZipReader { file: Blob; entries: Map<string, ZipEntry>; }

export async function openZip(file: Blob): Promise<ZipReader> {
  const tailLen = Math.min(file.size, 22 + 65535);
  const tail = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
  let p = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { p = i; break; }
  if (p < 0) throw new Error('ZIPファイルではありません(終端が見つかりません)');
  const dv = new DataView(tail.buffer, tail.byteOffset + p);
  let count = dv.getUint16(10, true), cdSize = dv.getUint32(12, true), cdOff = dv.getUint32(16, true);
  if (cdOff === 0xFFFFFFFF || count === 0xFFFF) throw new Error('ZIP64形式には対応していません(4GB未満に分けてください)');
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const entries = new Map<string, ZipEntry>(); let q = 0;
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (cd.getUint32(q, true) !== 0x02014b50) throw new Error('ZIPの目次が壊れています');
    const method = cd.getUint16(q + 10, true), crc = cd.getUint32(q + 16, true), csize = cd.getUint32(q + 20, true), size = cd.getUint32(q + 24, true);
    const nl = cd.getUint16(q + 28, true), el = cd.getUint16(q + 30, true), cl = cd.getUint16(q + 32, true), off = cd.getUint32(q + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + q + 46, nl));
    entries.set(name, { name, size, csize, method, offset: off, crc });
    q += 46 + nl + el + cl;
  }
  return { file, entries };
}
async function dataStart(z: ZipReader, e: ZipEntry): Promise<number> {
  const lh = new DataView(await z.file.slice(e.offset, e.offset + 30).arrayBuffer());
  if (lh.getUint32(0, true) !== 0x04034b50) throw new Error(`${e.name}: ヘッダーが壊れています`);
  return e.offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
}
/** 中身(無圧縮ならコピーせずに切り出す) */
export async function entryBlob(z: ZipReader, name: string, type = ''): Promise<Blob | null> {
  const e = z.entries.get(name); if (!e) return null;
  const s = await dataStart(z, e);
  if (e.method === 0) return z.file.slice(s, s + e.csize, type);
  if (e.method === 8) return new Blob([inflateSync(new Uint8Array(await z.file.slice(s, s + e.csize).arrayBuffer()))], { type });
  throw new Error(`${name}: 対応していない圧縮形式です`);
}
export async function entryBytes(z: ZipReader, name: string): Promise<Uint8Array | null> {
  const b = await entryBlob(z, name); return b ? new Uint8Array(await b.arrayBuffer()) : null;
}
export async function entryText(z: ZipReader, name: string): Promise<string | null> {
  const b = await entryBlob(z, name); return b ? await b.text() : null;
}

// ---------- 書き出し ----------
export interface Sink { write(chunk: Uint8Array | Blob): Promise<void>; close(): Promise<Blob | null>; }
/** OPFSのファイルへ書く(なければメモリ上のBlob) */
/** 書き出し用の一時ファイル(前回の書き出しのZIP)をまとめて消す */
export async function clearOut(): Promise<void> {
  try { const root = await navigator.storage.getDirectory(); await root.removeEntry('out', { recursive: true }); } catch { /* ないときは何もしない */ }
}
export async function makeSink(name: string): Promise<Sink> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('out', { create: true });
    const fh = await dir.getFileHandle(name, { create: true });
    if (typeof (fh as any).createWritable === 'function') {
      const w = await (fh as any).createWritable();
      return { write: c => w.write(c), close: async () => { await w.close(); return await fh.getFile(); } };
    }
  } catch { /* メモリへ */ }
  const parts: BlobPart[] = [];
  return { write: async c => { parts.push(c as BlobPart); }, close: async () => new Blob(parts, { type: 'application/zip' }) };
}
const enc = new TextEncoder();
export class ZipWriter {
  private offset = 0;
  private cd: Uint8Array[] = [];
  private count = 0;
  private t: number; private d: number;
  constructor(private sink: Sink) {
    const now = new Date();
    this.t = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
    this.d = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
  }
  get size() { return this.offset; }
  async add(name: string, data: Blob | Uint8Array | string) {
    const bytes = typeof data === 'string' ? enc.encode(data) : data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
    const crc = crc32(bytes), size = bytes.length, nb = enc.encode(name);
    if (this.offset + size > 0xFFFFFFF0) throw new Error('ZIPが4GBを超えます(分けてください)');
    const lh = new Uint8Array(30 + nb.length), v = new DataView(lh.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); v.setUint16(8, 0, true);
    v.setUint16(10, this.t, true); v.setUint16(12, this.d, true); v.setUint32(14, crc, true); v.setUint32(18, size, true); v.setUint32(22, size, true);
    v.setUint16(26, nb.length, true); lh.set(nb, 30);
    const ch = new Uint8Array(46 + nb.length), w = new DataView(ch.buffer);
    w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true); w.setUint16(8, 0x0800, true);
    w.setUint16(12, this.t, true); w.setUint16(14, this.d, true); w.setUint32(16, crc, true); w.setUint32(20, size, true); w.setUint32(24, size, true);
    w.setUint16(28, nb.length, true); w.setUint32(42, this.offset, true); ch.set(nb, 46);
    await this.sink.write(lh); await this.sink.write(bytes);
    this.cd.push(ch); this.offset += lh.length + size; this.count++;
  }
  async finish(): Promise<Blob | null> {
    let cdSize = 0; for (const c of this.cd) { await this.sink.write(c); cdSize += c.length; }
    const e = new Uint8Array(22), v = new DataView(e.buffer);
    v.setUint32(0, 0x06054b50, true); v.setUint16(8, this.count, true); v.setUint16(10, this.count, true); v.setUint32(12, cdSize, true); v.setUint32(16, this.offset, true);
    await this.sink.write(e);
    return this.sink.close();
  }
}
