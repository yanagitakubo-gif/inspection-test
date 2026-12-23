// 調査データの書き出し(iPad→PC)と読み込み(復元・PCでの報告書作成)
import type { AppProject } from '../types';
import { getPrevious, getProject, listProjects, mutate, projDir, saveNow, uid } from '../store/state';
import { kvSet } from '../store/db';
import { delFile, forgetUrl, getFile, listFiles, putFile } from '../store/files';
import { clearOut, makeSink, openZip, entryBlob, entryText, ZipWriter, type ZipReader } from './zip';

export interface DataManifest {
  format: 'teiki-data'; version: 1; exportedAt: string; part: number; parts: number;
  project: AppProject; files: { path: string; size: number; part: number }[];
}
const MB = 1024 * 1024;

/** 書き出し。上限(既定1GB)を超えたら分ける。どのZIPにも project.json が入る */
export async function exportData(limitMB = 1000, onProgress?: (msg: string, i: number, n: number) => void): Promise<{ parts: { name: string; blob: Blob }[]; skipped: string[] }> {
  await saveNow();
  const p = getProject(); if (!p) throw new Error('調査データが開かれていません');
  await clearOut(); // 前回の書き出しで端末に残っているZIPを消す(容量の節約)
  // 入れるファイル: 写真(ZIP用) と 図面
  const items: { path: string; src: string; size: number }[] = [];
  for (const ph of p.photos) items.push({ path: `photos/${ph.id}.jpg`, src: ph.files.zip, size: ph.zipSize || 800 * 1024 });
  for (const b of p.buildings) for (const f of b.floors) if (f.plan) items.push({ path: `plans/${f.id}.jpg`, src: f.plan.file, size: 1024 * 1024 });
  const limit = limitMB * MB; const parts: typeof items[] = []; let cur: typeof items = [], size = 0;
  for (const it of items) { if (cur.length && size + it.size > limit) { parts.push(cur); cur = []; size = 0; } cur.push(it); size += it.size + 100; }
  parts.push(cur);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const base = `${p.year || ''}${p.name || '調査'}`.replace(/[\\/:*?"<>|\s]/g, '_');
  const files = parts.flatMap((list, k) => list.map(it => ({ path: it.path, size: it.size, part: k + 1 })));
  const out: { name: string; blob: Blob }[] = [];
  let done = 0; const skipped: string[] = [];
  for (let k = 0; k < parts.length; k++) {
    const name = `${base}_${stamp}_${k + 1}of${parts.length}.zip`;
    // 前回の書き出しが残っていたら消してから作る
    const w = new ZipWriter(await makeSink(name));
    const manifest: DataManifest = { format: 'teiki-data', version: 1, exportedAt: new Date().toISOString(), part: k + 1, parts: parts.length, project: p, files };
    await w.add('project.json', JSON.stringify(manifest));
    for (const it of parts[k]) {
      onProgress?.(name, done++, items.length);
      const b = await getFile(it.src);
      if (!b) { console.warn('ファイルがありません', it.src); skipped.push(it.path); continue; }
      await w.add(it.path, b);
    }
    const blob = await w.finish();
    if (blob) out.push({ name, blob });
  }
  onProgress?.('完了', items.length, items.length);
  // 書き出した日時を記録(書き出した後の変更があるかを見るため。updatedAt は変えない)
  mutate(pr => { pr.lastExportAt = new Date().toISOString(); }, { touch: false });
  return { parts: out, skipped };
}

/** 記録から外れた写真・図面のファイル(と、外した前回データ)を探す。dryRun=false で消す */
export async function cleanupUnused(dryRun: boolean): Promise<{ count: number; bytes: number }> {
  const p = getProject(); if (!p) return { count: 0, bytes: 0 };
  await saveNow();
  const used = new Set<string>();
  for (const ph of p.photos) for (const v of Object.values(ph.files)) used.add(v);
  for (const b of p.buildings) for (const f of b.floors) if (f.plan) used.add(f.plan.file);
  const dir = projDir();
  const all = [...await listFiles(`${dir}/photos`), ...await listFiles(`${dir}/plans`), ...(getPrevious() ? [] : await listFiles(`${dir}/prev`))];
  let count = 0, bytes = 0;
  for (const f of all) {
    if (used.has(f.path)) continue;
    count++; bytes += f.size;
    if (!dryRun) { forgetUrl(f.path); await delFile(f.path); }
  }
  return { count, bytes };
}

export interface LoadedData { project: AppProject; zips: ZipReader[]; blob(path: string, type?: string): Promise<Blob | null>; missing: string[]; }

/** 書き出したZIP(分割なら全部)を読む */
export async function loadDataZips(files: File[]): Promise<LoadedData> {
  const zips: ZipReader[] = []; let manifest: DataManifest | null = null;
  for (const f of files) {
    const z = await openZip(f);
    const t = await entryText(z, 'project.json');
    if (!t) throw new Error(`${f.name}: 調査データのZIPではありません`);
    const m = JSON.parse(t) as DataManifest;
    if (m.format !== 'teiki-data') throw new Error(`${f.name}: 形式が違います`);
    if (!manifest || m.exportedAt > manifest.exportedAt) manifest = m;
    zips.push(z);
  }
  if (!manifest) throw new Error('ZIPを選んでください');
  const where = new Map<string, ZipReader>();
  for (const z of zips) for (const n of z.entries.keys()) where.set(n, z);
  const missing = manifest.files.map(f => f.path).filter(p => !where.has(p));
  return {
    project: manifest.project, zips, missing,
    blob: async (path, type = 'image/jpeg') => { const z = where.get(path); return z ? entryBlob(z, path, type) : null; },
  };
}

/** 書き出したZIPから調査データを復元する(別のiPadへの移し替え・バックアップからの戻し) */
export async function restoreData(files: File[], onProgress?: (i: number, n: number) => void): Promise<AppProject> {
  const d = await loadDataZips(files);
  const p = structuredClone(d.project);
  const newId = uid();
  const dir = `p/${newId}`;
  let i = 0; const n = p.photos.length;
  for (const ph of p.photos) {
    onProgress?.(i++, n);
    const b = await d.blob(`photos/${ph.id}.jpg`);
    if (!b) continue;
    const files_ = { orig: `${dir}/photos/zip/${ph.id}.jpg`, zip: `${dir}/photos/zip/${ph.id}.jpg`, xl: `${dir}/photos/zip/${ph.id}.jpg`, thumb: `${dir}/photos/zip/${ph.id}.jpg` };
    await putFile(files_.zip, b);
    ph.files = files_; // 元写真は書き出しに入らないため、ZIP用の写真で代用
  }
  for (const b of p.buildings) for (const f of b.floors) if (f.plan) {
    const blob = await d.blob(`plans/${f.id}.jpg`);
    if (blob) { const path = `${dir}/plans/${f.id}.jpg`; await putFile(path, blob); f.plan.file = path; }
  }
  p.id = newId; p.name = p.name + '(読み込み)';
  await kvSet('project:' + newId, p);
  const list = await listProjects(); list.push({ id: newId, name: p.name, year: p.year, updatedAt: p.updatedAt }); await kvSet('projects', list);
  return p;
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}
export async function shareBlob(blob: Blob, name: string): Promise<'shared' | 'unsupported' | 'cancelled'> {
  const f = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (!(navigator as any).canShare || !(navigator as any).canShare({ files: [f] })) return 'unsupported';
  try { await navigator.share({ files: [f], title: name }); return 'shared'; } catch { return 'cancelled'; }
}
