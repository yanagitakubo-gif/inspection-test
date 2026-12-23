// 写真・図面などのファイル置き場。OPFS(端末内のファイル領域)を使い、使えない端末では IndexedDB に置く
import { idbFileDel, idbFileGet, idbFileKeys, idbFileSet } from './db';

let rootP: Promise<FileSystemDirectoryHandle | null> | null = null;
let useOpfs: boolean | null = null;
async function root(): Promise<FileSystemDirectoryHandle | null> {
  if (!rootP) rootP = (async () => {
    try {
      const r = await navigator.storage.getDirectory();
      // createWritable が使えるか(古いSafariはワーカーでしか書けない)
      const h = await r.getFileHandle('.probe', { create: true });
      if (typeof (h as any).createWritable !== 'function') { useOpfs = false; return null; }
      const w = await (h as any).createWritable(); await w.write('ok'); await w.close();
      await r.removeEntry('.probe');
      useOpfs = true; return r;
    } catch { useOpfs = false; return null; }
  })();
  return rootP;
}
export async function storageKind(): Promise<string> { await root(); return useOpfs ? 'OPFS' : 'IndexedDB'; }

async function dirFor(path: string, create: boolean): Promise<[FileSystemDirectoryHandle, string] | null> {
  const r = await root(); if (!r) return null;
  if (path.endsWith('/')) return null; // フォルダの名前だけのものは扱わない
  const parts = path.split('/').filter(Boolean); const name = parts.pop()!;
  let d = r;
  for (const p of parts) { try { d = await d.getDirectoryHandle(p, { create }); } catch { return null; } }
  return [d, name];
}

export async function putFile(path: string, data: Blob | ArrayBuffer | Uint8Array): Promise<void> {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart]);
  const dn = await dirFor(path, true);
  if (!dn) {
    if (useOpfs) throw new Error(`保存できませんでした: ${path}`);
    await idbFileSet(path, blob); return;
  }
  const fh = await dn[0].getFileHandle(dn[1], { create: true });
  const w = await (fh as any).createWritable(); await w.write(blob); await w.close();
}
export async function getFile(path: string): Promise<Blob | null> {
  const dn = await dirFor(path, false);
  if (!dn) { if (useOpfs) return null; return (await idbFileGet(path)) ?? null; }
  try { return await (await dn[0].getFileHandle(dn[1])).getFile(); } catch { return null; }
}
export async function delFile(path: string): Promise<void> {
  const dn = await dirFor(path, false);
  if (!dn) { if (!useOpfs) await idbFileDel(path); return; }
  try { await dn[0].removeEntry(dn[1]); } catch { /* なければよい */ }
}
export async function delDir(path: string): Promise<void> {
  const r = await root();
  if (!r) { for (const k of await idbFileKeys()) if (String(k).startsWith(path + '/')) await idbFileDel(String(k)); return; }
  const parts = path.split('/').filter(Boolean); const name = parts.pop()!;
  let d = r; for (const p of parts) { try { d = await d.getDirectoryHandle(p); } catch { return; } }
  try { await d.removeEntry(name, { recursive: true }); } catch { /* なし */ }
}

// 表示用の URL(作りすぎないように使い回す)
const urlCache = new Map<string, string>();
export async function fileUrl(path: string): Promise<string | null> {
  const hit = urlCache.get(path); if (hit) return hit;
  const b = await getFile(path); if (!b) return null;
  const u = URL.createObjectURL(b); urlCache.set(path, u);
  if (urlCache.size > 400) { const [k, v] = urlCache.entries().next().value as [string, string]; URL.revokeObjectURL(v); urlCache.delete(k); }
  return u;
}
export function forgetUrl(path: string) { const u = urlCache.get(path); if (u) { URL.revokeObjectURL(u); urlCache.delete(path); } }

export async function persist(): Promise<boolean> { try { return (await navigator.storage.persisted()) || (await navigator.storage.persist()); } catch { return false; } }
export async function usage(): Promise<{ usage: number; quota: number } | null> { try { const e = await navigator.storage.estimate(); return { usage: e.usage ?? 0, quota: e.quota ?? 0 }; } catch { return null; } }
