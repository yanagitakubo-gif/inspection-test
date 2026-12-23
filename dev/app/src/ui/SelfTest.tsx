// iPad(実機)での動作チェック。テスト用の調査を一時的に作って、写真・図面・保存・書き出しを一通り試し、最後に消す
import { useState } from 'preact/hooks';
import { Header, go, Progress, isIOS, isStandalone, fmtMB, toast } from './common';
import { APP_VERSION } from '../version';
import { createProject, deleteProject, getProject, mutate, openProject, saveNow, uid } from '../store/state';
import { delDir, delFile, getFile, putFile, storageKind, usage } from '../store/files';
import { kvDel, kvGet, kvSet } from '../store/db';
import type { AppProject } from '../types';
import { addPhotos } from '../lib/photos';
import { newFinding } from '../lib/findings';
import { exportData, loadDataZips, shareBlob } from '../lib/exportData';
import { clearOut } from '../lib/zip';
import { openPdf, renderPage } from '../lib/pdf';
import { sha256 } from '../lib/hash';
import { photoVariants } from '../lib/image';

type R = { name: string; ok: boolean | null; detail: string; ms?: number };
const MB = 1024 * 1024;

/** テスト用の写真(横長 4032×3024)。rotate なら EXIF の向き=6(右に90度回して見る写真)にする */
async function testPhoto(label: string, rotate: boolean): Promise<File> {
  const c = document.createElement('canvas'); c.width = 4032; c.height = 3024;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 4032, 3024); gr.addColorStop(0, '#7aa7d8'); gr.addColorStop(1, '#f2d16b');
  g.fillStyle = gr; g.fillRect(0, 0, 4032, 3024);
  for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${(i * 37) % 360},60%,${30 + (i % 50)}%)`; g.fillRect((i * 997) % 4032, (i * 613) % 3024, 60 + (i % 7) * 30, 40 + (i % 5) * 30); }
  g.fillStyle = '#000'; g.font = 'bold 300px sans-serif'; g.textAlign = 'center'; g.fillText(label, 2016, 1650);
  const blob: Blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('JPEGを作れません')), 'image/jpeg', 0.9));
  c.width = c.height = 0;
  let bytes: Uint8Array = new Uint8Array(await blob.arrayBuffer());
  if (rotate) bytes = withOrientation(bytes, 6);
  return new File([bytes as BlobPart], `${label}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
}
/** JPEG の先頭に、向きだけを書いた EXIF を入れる */
function withOrientation(jpg: Uint8Array, o: number): Uint8Array {
  const app1 = new Uint8Array([0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, o, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00]);
  const out = new Uint8Array(jpg.length + app1.length);
  out.set(jpg.subarray(0, 2)); out.set(app1, 2); out.set(jpg.subarray(2), 2 + app1.length);
  return out;
}
/** 日本語の文字(フォント埋め込みなし)と線のある A3 横の PDF */
export function testPdf(): Blob {
  const hex = (s: string) => [...s].map(ch => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('').toUpperCase();
  const content = ['1 w 0 0 0 RG', '40 40 1111 762 re S', '100 100 m 1091 742 l S',
    `BT /F1 60 Tf 120 650 Td <${hex('動作チェック 1階 平面図')}> Tj ET`, 'BT /F2 30 Tf 120 560 Td (TEST PLAN A3) Tj ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1191 842] /Resources << /Font << /F1 5 0 R /F2 8 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [-92 -250 1010 922] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let s = '%PDF-1.4\n'; const off: number[] = [];
  objs.forEach((o, i) => { off.push(s.length); s += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + off.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([s], { type: 'application/pdf' });
}
async function dims(b: Blob): Promise<{ w: number; h: number }> { const bm = await createImageBitmap(b); const r = { w: bm.width, h: bm.height }; bm.close(); return r; }

async function offlineCheck(): Promise<R> {
  const name = '電波がなくても使えるか';
  if (!('serviceWorker' in navigator) || !('caches' in self)) return { name, ok: false, detail: 'オフライン機能に対応していません' };
  const ctrl = !!navigator.serviceWorker.controller;
  try {
    const t = await (await fetch('./sw.js', { cache: 'no-store' })).text();
    const files: string[] = JSON.parse(/const FILES = (\[[\s\S]*?\]);/.exec(t)?.[1] ?? '[]');
    const cacheName = /const CACHE = '([^']+)'/.exec(t)?.[1] ?? '';
    const keys = await caches.keys();
    if (!keys.includes(cacheName)) return { name, ok: false, detail: `最新版の保存がまだです(制御: ${ctrl ? 'あり' : 'なし'})。一度アプリを閉じて開き直してください。` };
    const c = await caches.open(cacheName); let miss = 0;
    for (const f of files) if (!(await c.match(f, { ignoreSearch: true }))) miss++;
    return { name, ok: miss === 0 && ctrl, detail: `保存済み ${files.length - miss}/${files.length}ファイル・制御 ${ctrl ? 'あり' : 'なし(開き直すと有効)'}` };
  } catch (e: any) { return { name, ok: false, detail: '確認できませんでした: ' + (e?.message ?? e) }; }
}

export function SelfTest() {
  const [rs, setRs] = useState<R[]>([]);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState(false);
  const add = (r: R) => setRs(x => [...x, r]);
  const step = async (name: string, fn: () => Promise<{ ok: boolean | null; detail: string }>) => {
    setBusy(name); const t0 = performance.now();
    try { const r = await fn(); add({ name, ...r, ms: Math.round(performance.now() - t0) }); return r.ok !== false; }
    catch (e: any) { console.error(e); add({ name, ok: false, detail: 'エラー: ' + (e?.message ?? e), ms: Math.round(performance.now() - t0) }); return false; }
  };

  const run = async () => {
    setRs([]); setDone(false);
    const u = await usage(); const kind = await storageKind();
    let persisted = false; try { persisted = await navigator.storage.persisted(); } catch { /* */ }
    add({ name: '端末', ok: null, detail: `v${APP_VERSION} / ${isIOS() ? 'iPad・iPhone' : 'その他'} / ${isStandalone() ? 'ホーム画面から' : 'ブラウザのまま'} / 画面 ${innerWidth}×${innerHeight} ×${devicePixelRatio} / ${navigator.userAgent}` });
    add({ name: '保存領域', ok: kind === 'OPFS' ? true : null, detail: `${kind} / ${u ? `${fmtMB(u.usage)} 使用・上限 ${fmtMB(u.quota)}` : '不明'} / 自動で消されない設定: ${persisted ? 'あり' : 'なし'}` });
    if (isIOS() && !isStandalone()) add({ name: 'ホーム画面', ok: false, detail: 'Safariのまま開いています。ホーム画面に追加したアイコンから開いてください(データが消されにくくなります)' });
    add(await offlineCheck());

    await step('ファイルの保存と読み出し(8MB)', async () => {
      const buf = new Uint8Array(8 * MB); for (let i = 0; i < buf.length; i += 65536) crypto.getRandomValues(buf.subarray(i, i + 65536));
      const h1 = await sha256(buf); await putFile('selftest/big.bin', buf);
      const b = await getFile('selftest/big.bin'); const h2 = b ? await sha256(new Uint8Array(await b.arrayBuffer())) : '';
      await delFile('selftest/big.bin'); await delDir('selftest');
      return { ok: h1 === h2, detail: h1 === h2 ? '一致' : '読み出した中身が違います' };
    });
    await step('記録データの保存と読み出し', async () => {
      const big = { s: 'あ'.repeat(500000), n: Array.from({ length: 2000 }, (_, i) => ({ i, t: `記録${i}` })) };
      await kvSet('selftest', big); const back = await kvGet<typeof big>('selftest'); await kvDel('selftest');
      const ok = !!back && back.s.length === big.s.length && back.n.length === 2000 && back.n[1999].t === '記録1999';
      return { ok, detail: ok ? '一致' : '読み出した中身が違います' };
    });

    const beforeId = getProject()?.id ?? null;
    let tp: AppProject | null = null;
    try {
      tp = await createProject('動作チェック用(自動で消えます)', 'TEST');
      const bid = uid(), flid = uid();
      mutate(pr => { pr.buildings.push({ id: bid, name: 'テスト棟', initial: '', isExterior: false, floors: [{ id: flid, name: '1F', symbol: 'F1', order: 10 }] }); pr.inspectors[0].name = '動作チェック'; });
      const fid = newFinding(bid, flid, { judgment: 'C', situation: '動作チェック', part: '天井', location: 'テスト' });
      let files: File[] = [];
      await step('テスト写真を作る', async () => {
        files = [await testPhoto('写真1', false), await testPhoto('写真2 向き', true), await testPhoto('写真3', false)];
        return { ok: true, detail: files.map(f => fmtMB(f.size)).join('・') };
      });
      await step('写真の取り込み(3枚)', async () => {
        const t0 = performance.now(); const r = await addPhotos(fid, files); const per = Math.round((performance.now() - t0) / 3);
        const p = getProject()!; const phs = p.photos;
        let thumbs = 0; for (const ph of phs) { const b = await getFile(ph.files.thumb); if (b && b.size > 0) thumbs++; }
        const ok = r.added.length === 3 && !r.failed.length && thumbs === 3;
        return { ok, detail: `取り込み ${r.added.length}枚・失敗 ${r.failed.length}・一覧用の小さい画像 ${thumbs}枚・1枚あたり ${per}ms` };
      });
      await step('写真の向き(縦向きに撮った写真)', async () => {
        const ph = getProject()!.photos.find(x => x.origName.includes('向き'));
        if (!ph) return { ok: false, detail: '写真がありません' };
        const t = await getFile(ph.files.thumb); const x = await getFile(ph.files.xl);
        const dt = t ? await dims(t) : { w: 0, h: 0 }; const dx = x ? await dims(x) : { w: 0, h: 0 };
        const ok = ph.width < ph.height && dt.w < dt.h && dx.w < dx.h;
        return { ok, detail: `保存 ${ph.width}×${ph.height}・報告書用 ${dx.w}×${dx.h}・一覧用 ${dt.w}×${dt.h}(縦長なら正しい)` };
      });
      await step('同じ写真の二重取り込みを防ぐ', async () => {
        const r = await addPhotos(fid, [files[0]]);
        return { ok: r.duplicates.length === 1 && !r.added.length, detail: r.duplicates.length ? '飛ばしました' : '二重に入りました' };
      });
      await step('図面PDF(日本語の文字入り)', async () => {
        const doc = await openPdf(testPdf());
        const page = await doc.getPage(1); const tc = await page.getTextContent();
        const text = (tc.items as any[]).map(i => i.str ?? '').join('');
        const r = await renderPage(doc, 1);
        const path = `p/${tp!.id}/plans/${flid}.jpg`; await putFile(path, r.blob);
        mutate(pr => { const f = pr.buildings[0].floors[0]; f.plan = { file: path, width: r.width, height: r.height, source: 'test.pdf p.1' }; });
        const ratio = r.width / r.height; const okText = text.includes('動作チェック');
        return { ok: okText && Math.abs(ratio - 1191 / 842) < 0.02, detail: `文字の読み取り ${okText ? 'OK' : 'NG(' + text.slice(0, 20) + ')'}・画像 ${r.width}×${r.height}・${fmtMB(r.blob.size)}` };
      });
      await step('記録の保存(閉じても残るか)', async () => {
        await saveNow(); const back = await kvGet<AppProject>('project:' + tp!.id);
        const ok = !!back && back.photos.length === 3 && !!back.buildings[0]?.floors[0]?.plan && back.findings.length === 1;
        return { ok, detail: ok ? '保存されています' : '保存した内容が足りません' };
      });
      let parts: { name: string; blob: Blob }[] = [];
      await step('PCへ渡すZIPを作る(分割あり)', async () => {
        const r = await exportData(1); parts = r.parts;
        return { ok: parts.length >= 2 && !r.skipped.length, detail: `${parts.length}本・合計 ${fmtMB(parts.reduce((a, x) => a + x.blob.size, 0))}・入らなかったファイル ${r.skipped.length}` };
      });
      await step('ZIPの中身の照合', async () => {
        const d = await loadDataZips(parts.map(x => new File([x.blob], x.name, { type: 'application/zip' })));
        let same = 0; const p = getProject()!;
        for (const ph of p.photos) { const b = await d.blob(`photos/${ph.id}.jpg`); if (b && await sha256(new Uint8Array(await b.arrayBuffer())) === ph.zipSha) same++; }
        const plan = await d.blob(`plans/${flid}.jpg`);
        const ok = !d.missing.length && same === p.photos.length && !!plan && d.project.findings.length === 1;
        return { ok, detail: `足りないファイル ${d.missing.length}・写真の一致 ${same}/${p.photos.length}・図面 ${plan ? 'あり' : 'なし'}` };
      });
      await step('共有シートで送れるか', async () => {
        const f = new File([parts[0]?.blob ?? new Blob(['x'])], 'test.zip', { type: 'application/zip' });
        const ok = !!(navigator as any).canShare && (navigator as any).canShare({ files: [f] });
        return { ok: ok ? true : null, detail: ok ? 'ファイルを共有できます' : 'この端末ではダウンロードで保存します' };
      });
    } finally {
      setBusy('後片付け');
      try {
        if (tp) { await saveNow(); await deleteProject(tp.id); }
        await clearOut();
        if (beforeId) await openProject(beforeId);
        add({ name: '後片付け', ok: true, detail: 'テスト用の調査を消しました。今までの調査はそのままです。' });
      } catch (e: any) { add({ name: '後片付け', ok: false, detail: 'エラー: ' + (e?.message ?? e) }); }
      setBusy(''); setDone(true);
    }
  };

  const camera = async (f: File) => {
    setBusy('撮った写真を処理しています');
    const t0 = performance.now();
    try {
      const v = await photoVariants(f); const ms = Math.round(performance.now() - t0);
      add({ name: 'カメラで撮った写真', ok: true, detail: `元 ${fmtMB(f.size)}・処理 ${ms}ms・保存 ${v.width}×${v.height}(${v.width < v.height ? '縦長' : '横長'})・ZIP用 ${fmtMB(v.zip.size)}・報告書用 ${fmtMB(v.xl.size)}。撮ったときの向きと同じなら正しい` });
    } catch (e: any) { add({ name: 'カメラで撮った写真', ok: false, detail: 'エラー: ' + (e?.message ?? e) }); }
    setBusy('');
  };

  const text = () => [`動作チェック ${new Date().toLocaleString('ja-JP')}`, ...rs.map(r => `${r.ok === true ? '○' : r.ok === false ? '×' : '・'} ${r.name}: ${r.detail}${r.ms !== undefined ? `(${r.ms}ms)` : ''}`)].join('\n');
  const ng = rs.filter(r => r.ok === false).length;
  return <div class="page">
    <Header title="動作チェック" back={() => go(getProject() ? '' : 'projects')} />
    <main class="narrow">
      <section class="card">
        <h3>このiPadで、アプリが正しく動くかを確かめます</h3>
        <p>テスト用の調査を一時的に作り、写真・図面・保存・PCへ渡すZIPまでを自動で試します。1分ほどで終わり、終わったらテスト用の調査は消します。今までの調査や写真は変わりません。</p>
        <div class="row">
          <button class="big" disabled={!!busy} onClick={() => void run()}>チェックを始める</button>
          <label class={'btn sec' + (busy ? ' disabled' : '')}>カメラでも試す(1枚撮る)<input type="file" accept="image/*" capture="environment" disabled={!!busy} onChange={(e: any) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void camera(f); }} /></label>
        </div>
        {busy && <Progress text={busy + '…'} />}
      </section>
      {rs.length > 0 && <section class="card">
        <h3>結果{done ? (ng ? <span class="ng"> 問題 {ng}件</span> : <span class="ok"> すべて問題なし</span>) : ''}</h3>
        <ul class="selftest">{rs.map(r => <li class={r.ok === true ? 'ok' : r.ok === false ? 'ng' : ''}><b>{r.ok === true ? '○' : r.ok === false ? '×' : '・'} {r.name}</b> {r.detail}{r.ms !== undefined && <span class="sub">({r.ms}ms)</span>}</li>)}</ul>
        <div class="row">
          <button onClick={async () => { try { await navigator.clipboard.writeText(text()); toast('結果をコピーしました。チャットに貼り付けて送ってください'); } catch { toast('コピーできませんでした。「共有」を使ってください', 'warn'); } }}>結果をコピー</button>
          <button class="sec" onClick={async () => { const t = text(); const r = await shareBlob(new Blob([t], { type: 'text/plain' }), `動作チェック_${Date.now()}.txt`); if (r === 'unsupported') { try { await navigator.share({ text: t }); } catch { /* */ } } }}>結果を共有</button>
        </div>
      </section>}
    </main>
  </div>;
}
