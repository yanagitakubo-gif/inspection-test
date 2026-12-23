import { useMemo, useState } from 'preact/hooks';
import { Header, go, Img, Seg, Modal, JUDGE_OPTS, MEASURE_BY_JUDGE, PARTS, Progress, Badge } from './common';
import { getPrevious, mutate, useStore, useVersion } from '../store/state';
import { assignDisplayNumbers } from '../../../src/numbering';
import { ITEM_MASTER, MAJOR_TITLES } from '../../../src/master';
import type { Judgment } from '../../../src/model';
import type { AppFinding } from '../types';
import { addPhotos, removePhoto } from '../lib/photos';
import { itemName, openFloorForMove } from './Survey';
import { prevFile } from '../lib/previous';

export function Editor({ findingId }: { findingId: string }) {
  const p = useStore()!;
  const v = useVersion();
  const f = p.findings.find(x => x.id === findingId);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState<{ i: number; n: number } | null>(null);
  const [msg, setMsg] = useState('');
  const [big, setBig] = useState<string | null>(null);
  const disp = useMemo(() => assignDisplayNumbers(p.findings), [v]);
  const prev = getPrevious();
  // 入力候補: 同じ項目の、今回と前回の指摘内容
  const suggestions = useMemo(() => {
    const own = p.findings.filter(x => f && x.itemCode === f.itemCode && x.id !== f.id).map(x => x.situation);
    const pv = prev ? prev.photos14.filter(x => f && x.code === f.itemCode).map(x => x.text.split('\n').pop() ?? '') : [];
    const cnt = new Map<string, number>();
    for (const s of [...own, ...pv]) { const t = s.trim(); if (t && t.length <= 40) cnt.set(t, (cnt.get(t) ?? 0) + 1); }
    return [...cnt.entries()].sort((a, c) => c[1] - a[1]).slice(0, 10).map(x => x[0]);
  }, [f?.itemCode, v]);
  const locations = useMemo(() => [...new Set(p.findings.filter(x => f && x.floorId === f.floorId).map(x => x.location).filter(Boolean))].slice(0, 30), [v]);
  const recentCodes = useMemo(() => [...new Set([...p.findings].sort((a, c) => c.updatedAt.localeCompare(a.updatedAt)).map(x => x.itemCode).filter((c): c is string => !!c))].slice(0, 8), [v]);

  if (!f) return <div class="page"><Header title="記録が見つかりません" back={() => history.back()} /></div>;
  const b = p.buildings.find(x => x.id === f.buildingId)!;
  const fl = b.floors.find(x => x.id === f.floorId);
  const upd = (fn: (x: AppFinding) => void) => mutate(pr => { const x = pr.findings.find(y => y.id === f.id); if (x) { fn(x); x.updatedAt = new Date().toISOString(); } });
  const photos = p.photos.filter(x => x.findingId === f.id).sort((a, c) => a.seq - c.seq);
  const prevRec = f.prevId ? prev?.photos14.find(x => x.id === f.prevId) : undefined;
  const onPhotos = async (files: File[]) => {
    if (!files.length) return;
    setMsg(''); setBusy({ i: 0, n: files.length });
    const r = await addPhotos(f.id, files, (i, n) => setBusy({ i, n }));
    setBusy(null);
    const m: string[] = [];
    if (r.duplicates.length) m.push(`同じ写真がすでにあるため飛ばしました: ${r.duplicates.length}枚`);
    if (r.failed.length) m.push(`取り込めなかった写真: ${r.failed.join('、')}`);
    setMsg(m.join(' / '));
  };
  const setJudge = (j: Judgment) => upd(x => {
    const wasDefault = !x.measure || Object.values(MEASURE_BY_JUDGE).includes(x.measure);
    x.judgment = j; if (wasDefault) x.measure = MEASURE_BY_JUDGE[j];
  });
  const newNext = () => {
    // 同じ区画で次の記録(位置なし)
    location.hash = `#/floor/${encodeURIComponent(f.buildingId)}/${encodeURIComponent(f.floorId ?? '')}`;
  };
  return <div class="page">
    <Header title={<span>{b.isExterior ? '外構' : `${b.name} ${fl?.name ?? ''}`} の記録 <b>{disp.get(f.id)}</b></span>} back={() => go('floor', f.buildingId, f.floorId ?? '')}
      right={<button class="ghost" onClick={newNext}>一覧へ</button>} />
    <main class="editor">
      <section class="card">
        <div class="row">
          <label class="btn big">📷 撮影<input type="file" accept="image/*" capture="environment" multiple onChange={(e: any) => { const xs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; void onPhotos(xs); }} /></label>
          <label class="btn sec">写真を選ぶ<input type="file" accept="image/*" multiple onChange={(e: any) => { const xs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; void onPhotos(xs); }} /></label>
          <span class="sub">{photos.length}枚</span>
        </div>
        {busy && <Progress text="写真を保存しています" i={busy.i} n={busy.n} />}
        {msg && <p class="warn">{msg}</p>}
        <div class="photo-grid">
          {photos.map(ph => <div class="ph"><button class="ghost" onClick={() => setBig(ph.files.xl)}><Img path={ph.files.thumb} /></button>
            <button class="x" onClick={() => { if (confirm('この写真を外しますか?')) removePhoto(ph.id); }}>×</button></div>)}
        </div>
      </section>
      <section class="card">
        <div class="field"><span class="lbl">判定</span><Seg value={f.judgment} options={JUDGE_OPTS} onChange={setJudge} /></div>
        <div class="field"><span class="lbl">項目</span>
          <button class="item-btn" onClick={() => setPicker(true)}>{f.itemCode === null ? <b>7 その他</b> : <b>{f.itemCode}</b>} {f.itemCode ? `${itemName(f.itemCode)} ― ${ITEM_MASTER.find(m => m.code === f.itemCode)?.label ?? ''}` : ''}</button>
        </div>
        {f.itemCode === null && <div class="field"><span class="lbl">その他の項目名</span><input value={f.customItemName ?? ''} placeholder="例 建具" onInput={(e: any) => upd(x => { x.customItemName = e.currentTarget.value; })} /></div>}
        {recentCodes.length > 1 && <div class="chips">{recentCodes.filter(c => c !== f.itemCode).map(c => <button class="chip" onClick={() => upd(x => { x.itemCode = c; x.customItemName = undefined; })}>{c} {itemName(c)}</button>)}</div>}
        <div class="field"><span class="lbl">部位</span>
          <div class="chips">{PARTS.map(x => <button class={'chip' + (f.part === x ? ' on' : '')} onClick={() => upd(y => { y.part = x; })}>{x}</button>)}
            <input value={f.part} style={{ width: '7em' }} onInput={(e: any) => upd(y => { y.part = e.currentTarget.value; })} /></div></div>
        <div class="field"><span class="lbl">場所</span>
          <input list="loc-list" value={f.location} placeholder="例 広報室" onInput={(e: any) => upd(x => { x.location = e.currentTarget.value; })} />
          <datalist id="loc-list">{locations.map(l => <option value={l} />)}</datalist></div>
        <div class="field col"><span class="lbl">指摘内容</span>
          <textarea rows={3} value={f.situation} placeholder="例 天井 漏水跡" onInput={(e: any) => upd(x => { x.situation = e.currentTarget.value; })} />
          {suggestions.length > 0 && <div class="chips">{suggestions.map(s => <button class="chip" onClick={() => upd(x => { x.situation = x.situation ? `${x.situation}、${s}` : s; })}>{s}</button>)}</div>}
        </div>
        <div class="field"><span class="lbl">対策等</span>
          <div class="chips">{['補修・改善等を要する', '精密調査を要する', '軽微な対応を要する'].map(s => <button class={'chip' + (f.measure === s ? ' on' : '')} onClick={() => upd(x => { x.measure = s; })}>{s}</button>)}</div>
          <input value={f.measure} onInput={(e: any) => upd(x => { x.measure = e.currentTarget.value; })} /></div>
        <div class="field"><span class="lbl">改善予定年月</span>
          <input value={f.planYM} placeholder="空欄可" style={{ width: '10em' }} onInput={(e: any) => upd(x => { x.planYM = e.currentTarget.value; })} />
          <button class={'chip' + (f.planYM === 'なし' ? ' on' : '')} onClick={() => upd(x => { x.planYM = x.planYM === 'なし' ? '' : 'なし'; })}>なし</button></div>
        <div class="field"><span class="lbl">既存不適格</span><label class="chk"><input type="checkbox" checked={f.kizonFutekikaku} onChange={(e: any) => upd(x => { x.kizonFutekikaku = e.currentTarget.checked; })} />該当する</label></div>
        <div class="field"><span class="lbl">図面の位置</span>
          {fl?.plan ? <>{f.pin ? <span>設定済み</span> : <span class="warn">未設定</span>}<button class="sec small" onClick={() => openFloorForMove(f)}>図面で位置を指定</button></> : <span class="sub">この階には図面がありません</span>}</div>
      </section>
      {prevRec && <section class="card prevref">
        <h4>前回({prev?.year})の指摘から作成</h4>
        <div class="row">{prevRec.photos[0] && <Img path={prevFile(prevRec.photos[0])} class="prev-thumb" />}
          <div><span class="tag">{prevRec.photoLabel}</span> <Badge j={prevRec.judgment} /> {prevRec.location}<div class="sub">{prevRec.text}</div></div></div>
      </section>}
      <div class="row end">
        <button class="danger" onClick={() => { if (confirm('この記録を削除しますか?(写真も外れます)')) { const back = () => go('floor', f.buildingId, f.floorId ?? ''); mutate(pr => { pr.findings = pr.findings.filter(x => x.id !== f.id); pr.photos = pr.photos.filter(x => x.findingId !== f.id); }); back(); } }}>記録を削除</button>
        <button onClick={() => go('floor', f.buildingId, f.floorId ?? '')}>完了</button>
      </div>
    </main>
    {picker && <ItemPicker current={f.itemCode} onPick={(c) => { upd(x => { x.itemCode = c; if (c !== null) x.customItemName = undefined; }); setPicker(false); }} onClose={() => setPicker(false)} />}
    {big && <Modal title="写真" onClose={() => setBig(null)} wide><Img path={big} class="big-photo" /></Modal>}
  </div>;
}

export function ItemPicker({ current, onPick, onClose }: { current: string | null; onPick: (c: string | null) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const norm = (s: string) => s.normalize('NFKC').toLowerCase();
  const list = ITEM_MASTER.filter(m => !q || norm(`${m.code} ${m.middle} ${m.sub ?? ''} ${m.label}`).includes(norm(q)));
  const majors = [...new Set(list.map(m => m.major))];
  return <Modal title="項目を選ぶ" onClose={onClose} wide>
    <input class="search" autoFocus placeholder="さがす(例 天井、外壁、4-(24))" value={q} onInput={(e: any) => setQ(e.currentTarget.value)} />
    <button class={'item-row' + (current === null ? ' on' : '')} onClick={() => onPick(null)}><b>7</b> その他(上記以外の点検項目・項目コードなし)</button>
    {majors.map(mj => <div>
      <h4>{mj} {MAJOR_TITLES[mj]}</h4>
      {list.filter(m => m.major === mj).map(m => <button class={'item-row' + (m.code === current ? ' on' : '')} onClick={() => onPick(m.code)}>
        <b>{m.code}</b> <span class="tag">{m.middle.replace(/（[^）]*）/g, '')}{m.sub ? '/' + m.sub : ''}</span> {m.label}
      </button>)}
    </div>)}
  </Modal>;
}
