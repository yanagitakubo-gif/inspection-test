import { useState } from 'preact/hooks';
import { Header, go, Img, Modal, Progress } from './common';
import { mutate, useStore, uid, projDir } from '../store/state';
import { putFile } from '../store/files';
import { defaultFloorSymbol, defaultInitial } from '../../../src/numbering';
import type { AppBuilding, AppFloor } from '../types';
import { openPdf, renderPage } from '../lib/pdf';
import { PLAN_Q, PLAN_SIDE, resizeJpeg } from '../lib/image';

/** 「B3,B2,B1,1F-15F,P1」→ 階名の配列 */
export function parseFloors(s: string): string[] {
  const out: string[] = [];
  for (const tok of s.normalize('NFKC').split(/[,、\s]+/).filter(Boolean)) {
    const m = /^(B?)(\d+)(F?)[-~〜](B?)(\d+)(F?)$/i.exec(tok);
    if (m && m[1].toUpperCase() === m[4].toUpperCase()) {
      const a = +m[2], b = +m[5], pre = m[1].toUpperCase(), suf = (m[3] || m[6]).toUpperCase();
      const step = a <= b ? 1 : -1;
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) out.push(`${pre}${i}${suf}`);
    } else out.push(tok);
  }
  return out;
}
/** 階の並び順の初期値(地下は小さく、地上はそのまま、屋上・塔屋は大きく) */
function floorOrder(name: string, idx: number): number {
  const s = name.normalize('NFKC').toUpperCase();
  let m = /^B(\d+)/.exec(s) || /^地下(\d+)/.exec(s); if (m) return -(+m[1]) * 10;
  m = /^(\d+)/.exec(s) || /^F(\d+)/.exec(s); if (m) return +m[1] * 10;
  if (/^(R|RF|屋上|P|PH|塔屋)/.test(s)) return 1000 + idx;
  return 500 + idx;
}

export function Settings() {
  const p = useStore()!;
  const [newB, setNewB] = useState('');
  const [planFor, setPlanFor] = useState<{ b: AppBuilding; f: AppFloor } | null>(null);
  const addBuilding = (exterior: boolean) => mutate(pr => {
    const name = exterior ? '外構' : newB.trim(); if (!name) return;
    // 頭文字の初期値: 最初の建物(本庁舎など)はなし(例 F1-1)、ほかは建物名の1文字目(例 議F1-1)、外構は「外」
    const first = !exterior && !pr.buildings.some(x => !x.isExterior);
    const b: AppBuilding = { id: uid(), name, initial: first ? '' : defaultInitial(name, exterior), isExterior: exterior, floors: [] };
    if (exterior) b.floors.push({ id: uid(), name: '外構', symbol: '', order: 0 });
    pr.buildings.push(b); setNewB('');
  });
  const insp = [0, 1, 2].map(i => p.inspectors[i] ?? { name: '', affiliation: '', qualification: '', role: i ? 'その他' : '代表' });
  const setInsp = (i: number, k: 'name' | 'affiliation' | 'qualification', v: string) => mutate(pr => {
    while (pr.inspectors.length <= i) pr.inspectors.push({ name: '', affiliation: '', qualification: '', role: pr.inspectors.length ? 'その他' : '代表' });
    pr.inspectors[i][k] = v; pr.inspectors[i].role = i ? 'その他' : '代表';
    pr.inspectors = pr.inspectors.filter((x, j) => j === 0 || x.name || x.affiliation || x.qualification);
  });
  return <div class="page">
    <Header title="設定" back={() => go('')} />
    <main class="narrow">
      <section class="card">
        <h3>調査</h3>
        <div class="grid2">
          <label>調査名<input value={p.name} onInput={(e: any) => mutate(pr => { pr.name = e.currentTarget.value; })} /></label>
          <label>年度<input value={p.year} onInput={(e: any) => mutate(pr => { pr.year = e.currentTarget.value; })} /></label>
        </div>
      </section>
      <section class="card">
        <h3>調査員(代表1人+その他2人まで)</h3>
        <table class="form">
          <tr><th></th><th>氏名</th><th>所属又は勤務先</th><th>資格</th></tr>
          {insp.map((x, i) => <tr><td>{i ? 'その他' : '代表'}</td>
            <td><input value={x.name} onInput={(e: any) => setInsp(i, 'name', e.currentTarget.value)} /></td>
            <td><input value={x.affiliation} onInput={(e: any) => setInsp(i, 'affiliation', e.currentTarget.value)} /></td>
            <td><input value={x.qualification} onInput={(e: any) => setInsp(i, 'qualification', e.currentTarget.value)} /></td></tr>)}
        </table>
      </section>
      <section class="card">
        <h3>建物(5棟まで。外構は別枠)</h3>
        <div class="row">
          <input placeholder="建物名(例 本庁舎)" value={newB} onInput={(e: any) => setNewB(e.currentTarget.value)} style={{ flex: 1 }} />
          <button disabled={!newB.trim() || p.buildings.filter(b => !b.isExterior).length >= 5} onClick={() => addBuilding(false)}>建物を追加</button>
          <button class="sec" disabled={p.buildings.some(b => b.isExterior)} onClick={() => addBuilding(true)}>外構を追加</button>
        </div>
      </section>
      {p.buildings.map(b => <BuildingCard b={b} onPlan={f => setPlanFor({ b, f })} />)}
    </main>
    {planFor && <PlanDialog b={planFor.b} f={planFor.f} onClose={() => setPlanFor(null)} />}
  </div>;
}

function BuildingCard({ b, onPlan }: { b: AppBuilding; onPlan: (f: AppFloor) => void }) {
  const p = useStore()!;
  const [bulk, setBulk] = useState('');
  const upd = (fn: (x: AppBuilding) => void) => mutate(pr => { const x = pr.buildings.find(y => y.id === b.id); if (x) fn(x); });
  const count = (fid: string) => p.findings.filter(f => f.floorId === fid).length;
  const floors = [...b.floors].sort((x, y) => x.order - y.order);
  const addFloors = () => upd(x => {
    for (const [i, name] of parseFloors(bulk).entries()) {
      if (x.floors.some(f => f.name === name)) continue;
      x.floors.push({ id: uid(), name, symbol: defaultFloorSymbol(name), order: floorOrder(name, i) });
    }
    setBulk('');
  });
  const move = (f: AppFloor, dir: number) => upd(x => {
    const list = [...x.floors].sort((a, c) => a.order - c.order); const i = list.findIndex(y => y.id === f.id); const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]]; list.forEach((y, k) => { y.order = k * 10; });
  });
  return <section class="card">
    <div class="row">
      <h3 style={{ flex: 1, margin: 0 }}>{b.isExterior ? '外構' : b.name}</h3>
      {!b.isExterior && !p.findings.some(f => f.buildingId === b.id) && <button class="danger small" onClick={() => { if (confirm(`${b.name} を削除しますか?`)) mutate(pr => { pr.buildings = pr.buildings.filter(x => x.id !== b.id); }); }}>削除</button>}
    </div>
    <div class="grid4">
      {!b.isExterior && <label>建物名<input value={b.name} onInput={(e: any) => upd(x => { x.name = e.currentTarget.value; })} /></label>}
      <label>写真番号の頭文字<input value={b.initial} onInput={(e: any) => upd(x => { x.initial = e.currentTarget.value; })} placeholder="なし" /></label>
      {!b.isExterior && <label>点検 開始日<input type="date" value={b.inspectionStart ?? ''} onInput={(e: any) => upd(x => { x.inspectionStart = e.currentTarget.value || undefined; })} /></label>}
      {!b.isExterior && <label>点検 終了日<input type="date" value={b.inspectionEnd ?? ''} onInput={(e: any) => upd(x => { x.inspectionEnd = e.currentTarget.value || undefined; })} /></label>}
    </div>
    {!b.isExterior && <div class="row" style={{ marginTop: 8 }}>
      <input placeholder="階をまとめて追加(例 B3-B1, 1F-15F, P1, P2)" value={bulk} onInput={(e: any) => setBulk(e.currentTarget.value)} style={{ flex: 1 }} />
      <button disabled={!bulk.trim()} onClick={addFloors}>追加</button>
    </div>}
    <table class="floors">
      <tr><th>階</th><th>写真番号の階記号</th><th>図面</th><th>記録</th><th></th></tr>
      {floors.map(f => <tr>
        <td><input value={f.name} disabled={b.isExterior} onInput={(e: any) => upd(x => { const y = x.floors.find(z => z.id === f.id)!; y.name = e.currentTarget.value; })} /></td>
        <td><input value={f.symbol} style={{ width: '6em' }} onInput={(e: any) => upd(x => { const y = x.floors.find(z => z.id === f.id)!; y.symbol = e.currentTarget.value; })} />
          <span class="sub"> 例 {b.initial}{f.symbol}-1</span></td>
        <td>{f.plan ? <button class="ghost plan-thumb" onClick={() => onPlan(f)}><Img path={f.plan.file} /></button> : <button class="sec small" onClick={() => onPlan(f)}>図面を設定</button>}</td>
        <td>{count(f.id)}件</td>
        <td class="nowrap">{!b.isExterior && <><button class="ghost small" onClick={() => move(f, -1)}>↑</button><button class="ghost small" onClick={() => move(f, 1)}>↓</button>
          {!count(f.id) && <button class="ghost small" onClick={() => upd(x => { x.floors = x.floors.filter(z => z.id !== f.id); })}>×</button>}</>}</td>
      </tr>)}
    </table>
  </section>;
}

let lastPdf: { file: File; doc: Awaited<ReturnType<typeof openPdf>> } | null = null;

function PlanDialog({ b, f, onClose }: { b: AppBuilding; f: AppFloor; onClose: () => void }) {
  const [pdf, setPdf] = useState(lastPdf);
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<{ url: string; blob: Blob; width: number; height: number } | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const showPage = async (doc = pdf?.doc, n = page) => {
    if (!doc) return; setBusy('図面を描いています…'); setErr('');
    try { const r = await renderPage(doc, n); setPreview({ url: URL.createObjectURL(r.blob), ...r }); } catch (e: any) { setErr(String(e?.message ?? e)); }
    setBusy('');
  };
  const onFile = async (file: File) => {
    setErr(''); setPreview(null);
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      setBusy('PDFを開いています…');
      try { const doc = await openPdf(file); lastPdf = { file, doc }; setPdf(lastPdf); setPage(1); await showPage(doc, 1); } catch (e: any) { setErr('PDFを開けませんでした: ' + (e?.message ?? e)); setBusy(''); }
    } else {
      setBusy('画像を読み込んでいます…');
      try { const r = await resizeJpeg(file, PLAN_SIDE, PLAN_Q, true); setPreview({ url: URL.createObjectURL(r.blob), ...r }); } catch (e: any) { setErr(String(e?.message ?? e)); }
      setBusy('');
    }
  };
  const save = async () => {
    if (!preview) return;
    const path = `${projDir()}/plans/${f.id}-${Date.now()}.jpg`;
    await putFile(path, preview.blob);
    mutate(pr => { const x = pr.buildings.find(y => y.id === b.id)?.floors.find(z => z.id === f.id); if (x) x.plan = { file: path, width: preview.width, height: preview.height, source: pdf ? `${pdf.file.name} p.${page}` : 'image' }; });
    onClose();
  };
  return <Modal title={`図面: ${b.name} ${f.name}`} onClose={onClose} wide>
    <div class="row">
      <label class="btn">PDFか画像を選ぶ<input type="file" accept="application/pdf,image/*" onChange={(e: any) => { const x = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (x) void onFile(x); }} /></label>
      {pdf && <>
        <span>{pdf.file.name}(全{pdf.doc.numPages}ページ)</span>
        <button class="ghost" disabled={page <= 1} onClick={() => { const n = page - 1; setPage(n); void showPage(pdf.doc, n); }}>‹</button>
        <input type="number" min={1} max={pdf.doc.numPages} value={page} style={{ width: '4em' }} onChange={(e: any) => { const n = Math.max(1, Math.min(pdf.doc.numPages, +e.currentTarget.value || 1)); setPage(n); void showPage(pdf.doc, n); }} />
        <button class="ghost" disabled={page >= pdf.doc.numPages} onClick={() => { const n = page + 1; setPage(n); void showPage(pdf.doc, n); }}>›</button>
      </>}
    </div>
    {busy && <Progress text={busy} />}
    {err && <p class="ng">{err}</p>}
    {preview && <div class="plan-preview"><img src={preview.url} /></div>}
    <div class="row end">
      {f.plan && <button class="danger" onClick={() => { if (confirm('図面を外しますか?(記録のピンの位置は残ります)')) { mutate(pr => { const x = pr.buildings.find(y => y.id === b.id)?.floors.find(z => z.id === f.id); if (x) delete x.plan; }); onClose(); } }}>図面を外す</button>}
      <button disabled={!preview} onClick={save}>この図面にする</button>
    </div>
  </Modal>;
}
