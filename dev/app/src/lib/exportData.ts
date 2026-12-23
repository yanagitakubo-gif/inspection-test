// 調査データの書き出し(iPad→PC)と読み込み(復元・PCでの報告書作成)
import type { AppProject } from '../types';
import { getPrevious, getProject, listProjects, mutate, projDir, saveNow, uid } from '../store/state';
import { kvSet } from '../store/db';
import { delDir, delFile, forgetUrl, getFile, listFiles, putFile } from '../store/files';
import { clearOut, makeSink, openZip, entryBlob, entryText, ZipWriter, type ZipReader } from './zip';
import { resizeJpeg, THUMB_Q, THUMB_SIDE, XL_Q, XL_SIDE } from './image';
import { assignDisplayNumbers, assignPhotoNumbers } from '../../../src/numbering';
import { ITEM_MASTER } from '../../../src/master';

export interface DataManifest {
  format: 'teiki-data'; version: 1; exportedAt: string; part: number; parts: number;
  project: AppProject;
  /** 入っているファイル。photoId / floorId があれば、その写真・図面(読みやすい名前で入れている) */
  files: { path: string; size: number; part: number; photoId?: string; floorId?: string }[];
}
const MB = 1024 * 1024;
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || '_';
const pad = (n: number) => String(n).padStart(2, '0');
function localStamp(d = new Date()) { return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`; }

/** ZIPの中の名前: 写真は「写真/建物 階/写真番号.jpg」、図面は「図面/建物 階.jpg」(ファイルアプリで開いて見られるように) */
function readablePaths(p: AppProject) {
  const labels = new Map(assignPhotoNumbers(p.buildings, p.findings, p.photos).map(x => [x.photoId, x.label]));
  const fById = new Map(p.findings.map(f => [f.id, f]));
  const used = new Set<string>();
  const uniq = (path: string) => { let q = path, k = 2; while (used.has(q)) q = path.replace(/\.jpg$/, `_${k++}.jpg`); used.add(q); return q; };
  const place = (bId: string, fId: string | null) => {
    const b = p.buildings.find(x => x.id === bId); if (!b) return '不明';
    if (b.isExterior) return '外構';
    return `${b.name} ${b.floors.find(x => x.id === fId)?.name ?? ''}`.trim();
  };
  const photoPath = new Map<string, string>();
  for (const ph of p.photos) {
    const fd = fById.get(ph.findingId);
    photoPath.set(ph.id, uniq(`写真/${safeName(fd ? place(fd.buildingId, fd.floorId) : '不明')}/${safeName(labels.get(ph.id) || ph.id)}.jpg`));
  }
  const planPath = new Map<string, string>();
  for (const b of p.buildings) for (const f of b.floors) if (f.plan) planPath.set(f.id, uniq(`図面/${safeName(b.isExterior ? '外構' : `${b.name} ${f.name}`)}.jpg`));
  return { photoPath, planPath, labels, place };
}

/** 記録の一覧(Excel・Numbersで開ける CSV) */
function recordsCsv(p: AppProject, labels: Map<string, string>, place: (b: string, f: string | null) => string): string {
  const disp = assignDisplayNumbers(p.findings);
  const bi = new Map(p.buildings.map((b, i) => [b.id, i]));
  const fo = new Map(p.buildings.flatMap(b => b.floors.map(f => [f.id, f.order] as const)));
  const rows = [...p.findings].sort((a, c) => (bi.get(a.buildingId) ?? 0) - (bi.get(c.buildingId) ?? 0) || (fo.get(a.floorId ?? '') ?? 0) - (fo.get(c.floorId ?? '') ?? 0) || (disp.get(a.id) ?? 0) - (disp.get(c.id) ?? 0));
  const esc = (v: string) => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const item = (code: string | null, custom?: string) => {
    if (code === null) return `その他 ${custom ?? ''}`.trim();
    const m = ITEM_MASTER.find(x => x.code === code);
    return m ? `${m.middle.replace(/（[^）]*）/g, '')} ${m.label}` : '';
  };
  const lines = [['場所(建物・階)', '番号', '室名など', '部位', '項目コード', '項目', '判定', '指摘内容', '対策等', '改善予定年月', '既存不適格', '写真番号', '図面の位置', '前回から', '更新日時'].join(',')];
  for (const f of rows) {
    lines.push([place(f.buildingId, f.floorId), String(disp.get(f.id) ?? ''), f.location, f.part, f.itemCode ?? '7', item(f.itemCode, f.customItemName), f.judgment, f.situation, f.measure, f.planYM,
      f.kizonFutekikaku ? '該当' : '', f.photoIds.map(id => labels.get(id) ?? '').filter(Boolean).join(' '), f.pin ? 'あり' : 'なし', f.prevId ? '前回から' : '', new Date(f.updatedAt).toLocaleString('ja-JP')].map(esc).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
const README = `このZIPは、定期報告の調査アプリのバックアップです。

・写真 フォルダ: 建物・階ごとのフォルダに、写真番号の名前で写真が入っています(報告書用に縮小したもの)。
・図面 フォルダ: 階ごとの図面です。
・記録一覧.csv: 記録の一覧です(Excel や Numbers で開けます)。
・project.json: アプリが使うデータです。

PCで報告書を作るときや、別のiPadに戻すときは、このZIPをそのまま使います。ZIPの中身は変えないでください。
`;

/** 書き出し(PCへ渡す・バックアップ)。上限(既定1GB)を超えたら分ける。どのZIPにも project.json と一覧が入る */
export async function exportData(limitMB = 1000, onProgress?: (msg: string, i: number, n: number) => void): Promise<{ parts: { name: string; blob: Blob }[]; skipped: string[] }> {
  await saveNow();
  const p = getProject(); if (!p) throw new Error('調査データが開かれていません');
  await clearOut(); // 前回の書き出しで端末に残っているZIPを消す(容量の節約)
  const { photoPath, planPath, labels, place } = readablePaths(p);
  // 入れるファイル: 写真(ZIP用) と 図面
  type Item = { path: string; src: string; size: number; photoId?: string; floorId?: string };
  const items: Item[] = [];
  for (const ph of p.photos) items.push({ path: photoPath.get(ph.id)!, src: ph.files.zip, size: ph.zipSize || 800 * 1024, photoId: ph.id });
  for (const b of p.buildings) for (const f of b.floors) if (f.plan) items.push({ path: planPath.get(f.id)!, src: f.plan.file, size: 1024 * 1024, floorId: f.id });
  const limit = limitMB * MB; const parts: Item[][] = []; let cur: Item[] = [], size = 0;
  for (const it of items) { if (cur.length && size + it.size > limit) { parts.push(cur); cur = []; size = 0; } cur.push(it); size += it.size + 100; }
  parts.push(cur);
  const stamp = localStamp();
  const base = `${p.year || ''}${p.name || '調査'}`.replace(/[\\/:*?"<>|\s]/g, '_');
  const files = parts.flatMap((list, k) => list.map(it => ({ path: it.path, size: it.size, part: k + 1, photoId: it.photoId, floorId: it.floorId })));
  const csv = recordsCsv(p, labels, place);
  const out: { name: string; blob: Blob }[] = [];
  let done = 0; const skipped: string[] = [];
  for (let k = 0; k < parts.length; k++) {
    const name = `${base}_${stamp}_${k + 1}of${parts.length}.zip`;
    const w = new ZipWriter(await makeSink(name));
    const manifest: DataManifest = { format: 'teiki-data', version: 1, exportedAt: new Date().toISOString(), part: k + 1, parts: parts.length, project: p, files };
    await w.add('project.json', JSON.stringify(manifest));
    await w.add('このZIPについて.txt', README);
    await w.add('記録一覧.csv', csv);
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

export interface LoadedData {
  project: AppProject; zips: ZipReader[]; missing: string[];
  blob(path: string, type?: string): Promise<Blob | null>;
  /** 写真(ZIP用)。読みやすい名前で入っていても、古い形式(photos/ID.jpg)でも読める */
  photo(photoId: string): Promise<Blob | null>;
  /** 図面 */
  plan(floorId: string): Promise<Blob | null>;
}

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
  const photoPath = new Map<string, string>(), planPath = new Map<string, string>();
  for (const f of manifest.files) { if (f.photoId) photoPath.set(f.photoId, f.path); if (f.floorId) planPath.set(f.floorId, f.path); }
  const blob = async (path: string, type = 'image/jpeg') => { const z = where.get(path); return z ? entryBlob(z, path, type) : null; };
  return {
    project: manifest.project, zips, missing, blob,
    photo: id => blob(photoPath.get(id) ?? `photos/${id}.jpg`),
    plan: fid => blob(planPath.get(fid) ?? `plans/${fid}.jpg`),
  };
}

/** 書き出したZIPから調査データを復元する(別のiPadへの移し替え・バックアップからの戻し) */
export async function restoreData(files: File[], onProgress?: (i: number, n: number) => void): Promise<AppProject> {
  const d = await loadDataZips(files);
  const p = structuredClone(d.project);
  const newId = uid();
  const dir = `p/${newId}`;
  let i = 0; const n = p.photos.length;
  try {
  for (const ph of p.photos) {
    onProgress?.(i++, n);
    const b = await d.photo(ph.id);
    if (!b) continue;
    const zip = `${dir}/photos/zip/${ph.id}.jpg`, xl = `${dir}/photos/xl/${ph.id}.jpg`, thumb = `${dir}/photos/thumb/${ph.id}.jpg`;
    await putFile(zip, b);
    // 報告書用と一覧用の小さい写真を作り直す(一覧が重くならないように)。元写真は入っていないため、ZIP用の写真で代用
    let small = false;
    try {
      const rx = await resizeJpeg(b, XL_SIDE, XL_Q); await putFile(xl, rx.blob);
      const rt = await resizeJpeg(rx.blob, THUMB_SIDE, THUMB_Q); await putFile(thumb, rt.blob); small = true;
    } catch (e) { console.warn('小さい写真を作れませんでした', ph.id, e); }
    ph.files = small ? { orig: zip, zip, xl, thumb } : { orig: zip, zip, xl: zip, thumb: zip };
  }
  for (const b of p.buildings) for (const f of b.floors) if (f.plan) {
    const blob = await d.plan(f.id);
    if (blob) { const path = `${dir}/plans/${f.id}.jpg`; await putFile(path, blob); f.plan.file = path; }
  }
  } catch (e) { await delDir(dir).catch(() => { /* */ }); throw e; } // 途中まで書いたファイルを残さない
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
