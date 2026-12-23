import { useEffect, useMemo, useState } from 'preact/hooks';
import { Header, go, Img, Modal, JUDGE_INFO, MEASURE_BY_JUDGE, PARTS, Progress, Badge, toast, friendlyError } from './common';
import { getPrevious, mutate, useStore, useVersion } from '../store/state';
import { assignDisplayNumbers, assignPhotoNumbers } from '../../../src/numbering';
import { ITEM_MASTER, MAJOR_TITLES, type ItemMasterEx } from '../../../src/master';
import type { Judgment } from '../../../src/model';
import type { AppFinding } from '../types';
import { addPhotos, removePhoto } from '../lib/photos';
import { deleteFinding, dropIfEmptyDraft, keepOnce, newFinding } from '../lib/findings';
import { openFloorForMove } from './Survey';
import { prevFile } from '../lib/previous';

// 部位から、合いそうな項目をさがすための言葉
const PART_KEYS: Record<string, string[]> = {
  床: ['床'], 壁: ['壁の室内'], 天井: ['天井'], 外壁: ['外壁', '外装', 'サッシ', '窓'], 軒天: ['軒裏', '外壁'],
  屋根: ['屋根', '屋上'], 建具: ['防火設備', '防火扉', '出入口', '扉'], 設備: ['照明', '排煙', '非常用', '機器'],
  手すり: ['手すり', 'バルコニー', '屋上回り', '階段'], その他: [],
};
export function itemsForPart(part: string): ItemMasterEx[] {
  const keys = PART_KEYS[part] ?? (part ? [part] : []);
  if (!keys.length) return [];
  return ITEM_MASTER.filter(m => keys.some(k => m.middle.includes(k) || (m.sub ?? '').includes(k) || m.label.includes(k))).slice(0, 10);
}
const shortLabel = (m: ItemMasterEx) => `${m.middle.replace(/（[^）]*）/g, '')}${m.sub ? '・' + m.sub : ''}`;
/** 候補ボタンの文字: 同じ部位の項目どうしを見分けられるように、点検項目の言葉まで出す */
const chipLabel = (code: string) => { const m = ITEM_MASTER.find(x => x.code === code); return m ? `${m.code} ${m.middle.replace(/（[^）]*）/g, '')} ${m.label}` : code; };

export function Editor({ findingId }: { findingId: string }) {
  const p = useStore()!;
  const v = useVersion();
  const f = p.findings.find(x => x.id === findingId);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState<{ i: number; n: number } | null>(null);
  const [big, setBig] = useState<string | null>(null);
  const disp = useMemo(() => assignDisplayNumbers(p.findings), [v]);
  const labels = useMemo(() => new Map(assignPhotoNumbers(p.buildings, p.findings, p.photos).map(x => [x.photoId, x.label])), [v]);
  const prev = getPrevious();
  // 入力候補: 同じ項目の、今回と前回の指摘内容
  const suggestions = useMemo(() => {
    if (!f) return [];
    const own = p.findings.filter(x => x.itemCode === f.itemCode && x.id !== f.id).map(x => x.situation);
    const pv = prev ? prev.photos14.filter(x => x.code === f.itemCode).map(x => x.text.split('\n').pop() ?? '') : [];
    const cnt = new Map<string, number>();
    for (const s of [...own, ...pv]) { const t = s.trim(); if (t && t.length <= 40) cnt.set(t, (cnt.get(t) ?? 0) + 1); }
    return [...cnt.entries()].sort((a, c) => c[1] - a[1]).slice(0, 10).map(x => x[0]);
  }, [f?.itemCode, v]);
  const locations = useMemo(() => f ? [...new Set(p.findings.filter(x => x.floorId === f.floorId).map(x => x.location).filter(Boolean))].slice(0, 30) : [], [v]);
  const recentCodes = useMemo(() => [...new Set([...p.findings].sort((a, c) => c.updatedAt.localeCompare(a.updatedAt)).map(x => x.itemCode).filter((c): c is string => !!c))].slice(0, 6), [v]);
  // 閉じるとき、作ったばかりで何も入れていない記録は残さない
  useEffect(() => () => { if (dropIfEmptyDraft(findingId)) toast('何も入力しなかったので、記録は残していません'); }, [findingId]);

  if (!f) return <div class="page"><Header title="記録が見つかりません" back={() => history.back()} /></div>;
  const b = p.buildings.find(x => x.id === f.buildingId)!;
  const fl = b.floors.find(x => x.id === f.floorId);
  const toFloor = () => go('floor', f.buildingId, f.floorId ?? '');
  const upd = (fn: (x: AppFinding) => void) => mutate(pr => { const x = pr.findings.find(y => y.id === f.id); if (x) { fn(x); x.updatedAt = new Date().toISOString(); } });
  const photos = p.photos.filter(x => x.findingId === f.id).sort((a, c) => a.seq - c.seq);
  const prevRec = f.prevId ? prev?.photos14.find(x => x.id === f.prevId) : undefined;
  const partItems = itemsForPart(f.part).filter(m => m.code !== f.itemCode);
  const curItem = f.itemCode ? ITEM_MASTER.find(m => m.code === f.itemCode) : undefined;
  const warns: string[] = [];
  if (!photos.length) warns.push('写真がまだありません');
  if (f.judgment !== 'A' && !f.situation.trim()) warns.push('指摘内容が空です');
  if (fl?.plan && !f.pin) warns.push('図面の位置が未設定です');

  const onPhotos = async (files: File[]) => {
    if (!files.length) return;
    setBusy({ i: 0, n: files.length });
    const r = await addPhotos(f.id, files, (i, n) => setBusy({ i, n }));
    setBusy(null);
    if (r.added.length) toast(`写真を${r.added.length}枚保存しました`);
    if (r.duplicates.length) toast(`同じ写真がすでにあるため${r.duplicates.length}枚は入れていません`, 'warn');
    if (r.failed.length) toast(`取り込めなかった写真が${r.failed.length}枚あります: ${friendlyError(r.error)}`, 'warn');
  };
  const setJudge = (j: Judgment) => upd(x => {
    const wasDefault = !x.measure || Object.values(MEASURE_BY_JUDGE).includes(x.measure);
    x.judgment = j; if (wasDefault) x.measure = MEASURE_BY_JUDGE[j];
  });
  const next = () => {
    // 同じ階に、項目・部位・場所・判定を引き継いだ次の記録を作る
    const id = newFinding(f.buildingId, f.floorId ?? '', { itemCode: f.itemCode, customItemName: f.customItemName, part: f.part, location: f.location, judgment: f.judgment, measure: f.measure });
    go('edit', id);
  };
  return <div class="page">
    <Header title={<span>{b.isExterior ? '外構' : `${b.name} ${fl?.name ?? ''}`} の記録 <b>{disp.get(f.id)}</b></span>} back={toFloor} />
    <main class="editor">
      {warns.length > 0 && <div class="notice">{warns.join(' / ')}</div>}
      <section class="card">
        <h3>写真</h3>
        <div class="row">
          <label class="btn big">📷 撮影する<input type="file" accept="image/*" capture="environment" multiple onChange={(e: any) => { const xs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; void onPhotos(xs); }} /></label>
          <label class="btn sec">写真を選ぶ<input type="file" accept="image/*" multiple onChange={(e: any) => { const xs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; void onPhotos(xs); }} /></label>
        </div>
        {busy && <Progress text="写真を保存しています" i={busy.i} n={busy.n} />}
        <div class="photo-grid">
          {photos.map(ph => <div class="ph"><button class="ghost bare" onClick={() => setBig(ph.files.xl)}><Img path={ph.files.thumb} /></button>
            <span class="ph-label">写真 {labels.get(ph.id) ?? ''}</span>
            <button class="x" aria-label="写真を外す" onClick={() => { if (confirm('この写真を外しますか?')) { removePhoto(ph.id); toast('写真を外しました'); } }}>×</button></div>)}
        </div>
      </section>
      <section class="card">
        <h3>判定</h3>
        <div class="judge-btns">{JUDGE_INFO.map(j => <button class={'judge j' + j.v + (f.judgment === j.v ? ' on' : '')} onClick={() => setJudge(j.v)}><b>{j.label}</b><span>{j.desc}</span></button>)}</div>
      </section>
      <section class="card">
        <h3>部位と項目</h3>
        <div class="field"><span class="lbl">部位</span>
          <div class="chips">{PARTS.map(x => <button class={'chip' + (f.part === x ? ' on' : '')} onClick={() => upd(y => { y.part = x; })}>{x}</button>)}
            <input value={PARTS.includes(f.part) ? '' : f.part} placeholder="ほかの部位" style={{ width: '8em' }} onInput={(e: any) => upd(y => { y.part = e.currentTarget.value; })} /></div></div>
        <div class="field"><span class="lbl">項目</span>
          <button class="item-btn" onClick={() => setPicker(true)}>
            {f.itemCode === null ? <span><b>7 その他</b>(項目コードなし)</span> : <span><b>{f.itemCode}</b> {curItem ? shortLabel(curItem) : ''}<br /><span class="sub">{curItem?.label}</span></span>}
            <span class="chev">変更 ›</span>
          </button>
        </div>
        {partItems.length > 0 && <div class="suggest"><span class="sub">部位「{f.part}」に合う項目:</span>
          <div class="chips">{partItems.map(m => <button class="chip" onClick={() => upd(x => { x.itemCode = m.code; x.customItemName = undefined; })}>{chipLabel(m.code)}</button>)}</div></div>}
        {recentCodes.filter(c => c !== f.itemCode).length > 0 && <div class="suggest"><span class="sub">最近使った項目:</span>
          <div class="chips">{recentCodes.filter(c => c !== f.itemCode).map(c => <button class="chip" onClick={() => upd(x => { x.itemCode = c; x.customItemName = undefined; })}>{chipLabel(c)}</button>)}</div></div>}
        {f.itemCode === null && <div class="field"><span class="lbl">その他の項目名</span><input value={f.customItemName ?? ''} placeholder="例 建具" onInput={(e: any) => upd(x => { x.customItemName = e.currentTarget.value; })} /></div>}
      </section>
      <section class="card">
        <h3>場所と指摘内容</h3>
        <div class="field"><span class="lbl">場所</span>
          <input list="loc-list" value={f.location} placeholder="例 広報室、北側廊下" onInput={(e: any) => upd(x => { x.location = e.currentTarget.value; })} />
          <datalist id="loc-list">{locations.map(l => <option value={l} />)}</datalist></div>
        <div class="field col"><span class="lbl">指摘内容</span>
          <textarea rows={3} value={f.situation} placeholder="例 天井 漏水跡" onInput={(e: any) => upd(x => { x.situation = e.currentTarget.value; })} />
          {suggestions.length > 0 && <div class="suggest"><span class="sub">よく使う言い方(押すと入ります):</span>
            <div class="chips">{suggestions.map(s => <button class="chip" onClick={() => upd(x => { x.situation = x.situation ? `${x.situation}、${s}` : s; })}>{s}</button>)}</div></div>}
        </div>
      </section>
      <section class="card">
        <h3>対策など</h3>
        <div class="field"><span class="lbl">対策等</span>
          <div class="chips">{['補修・改善等を要する', '精密調査を要する', '軽微な対応を要する'].map(s => <button class={'chip' + (f.measure === s ? ' on' : '')} onClick={() => upd(x => { x.measure = s; })}>{s}</button>)}</div>
          <input value={f.measure} placeholder="判定を選ぶと自動で入ります" onInput={(e: any) => upd(x => { x.measure = e.currentTarget.value; })} /></div>
        <div class="field"><span class="lbl">改善予定年月</span>
          <input value={f.planYM} placeholder="分からなければ空欄" style={{ maxWidth: '12em' }} onInput={(e: any) => upd(x => { x.planYM = e.currentTarget.value; })} />
          <button class={'chip' + (f.planYM === 'なし' ? ' on' : '')} onClick={() => upd(x => { x.planYM = x.planYM === 'なし' ? '' : 'なし'; })}>なし</button></div>
        <div class="field"><span class="lbl">既存不適格</span><label class="chk"><input type="checkbox" checked={f.kizonFutekikaku} onChange={(e: any) => upd(x => { x.kizonFutekikaku = e.currentTarget.checked; })} />該当する</label></div>
        <div class="field"><span class="lbl">図面の位置</span>
          {fl?.plan ? <>{f.pin ? <span class="ok">設定済み</span> : <span class="warn">未設定</span>}<button class="sec small" onClick={() => { keepOnce.add(f.id); openFloorForMove(f); }}>{f.pin ? '位置を変える' : '図面で位置を指定'}</button></>
            : <span class="sub">この階には図面がありません</span>}</div>
      </section>
      {prevRec && <section class="card prevref">
        <h4>前回({prev?.year})の指摘から作った記録</h4>
        <div class="row">{prevRec.photos[0] && <Img path={prevFile(prevRec.photos[0])} class="prev-thumb" />}
          <div><span class="tag">{prevRec.photoLabel}</span> <Badge j={prevRec.judgment} /> {prevRec.location}<div class="sub">{prevRec.text}</div></div></div>
      </section>}
      <div class="bottom-bar">
        <button class="danger" onClick={() => { if (confirm('この記録を削除しますか?(写真も外れます)')) { deleteFinding(f.id); toast('記録を削除しました'); toFloor(); } }}>削除</button>
        <span style={{ flex: 1 }} />
        <button class="sec" onClick={next}>＋ 続けて次の記録</button>
        <button onClick={toFloor}>完了</button>
      </div>
    </main>
    {picker && <ItemPicker current={f.itemCode} part={f.part} onPick={(c) => { upd(x => { x.itemCode = c; if (c !== null) x.customItemName = undefined; }); setPicker(false); }} onClose={() => setPicker(false)} />}
    {big && <Modal title="写真" onClose={() => setBig(null)} wide><Img path={big} class="big-photo" /></Modal>}
  </div>;
}

export function ItemPicker({ current, part, onPick, onClose }: { current: string | null; part?: string; onPick: (c: string | null) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/^建/, '');
  const list = ITEM_MASTER.filter(m => !q || norm(`${m.code} ${m.middle} ${m.sub ?? ''} ${m.label}`).includes(norm(q)));
  const majors = [...new Set(list.map(m => m.major))];
  const sug = !q && part ? itemsForPart(part) : [];
  return <Modal title="項目を選ぶ" onClose={onClose} wide>
    <input class="search" placeholder="さがす(例 天井、外壁、4-(24))" value={q} onInput={(e: any) => setQ(e.currentTarget.value)} />
    {sug.length > 0 && <div><h4>部位「{part}」に合う項目</h4>{sug.map(m => <button class={'item-row' + (m.code === current ? ' on' : '')} onClick={() => onPick(m.code)}><b>{m.code}</b> <span class="tag">{shortLabel(m)}</span> {m.label}</button>)}</div>}
    <button class={'item-row' + (current === null ? ' on' : '')} onClick={() => onPick(null)}><b>7</b> その他(上記以外の点検項目・項目コードなし)</button>
    {majors.map(mj => <div>
      <h4>{mj} {MAJOR_TITLES[mj]}</h4>
      {list.filter(m => m.major === mj).map(m => <button class={'item-row' + (m.code === current ? ' on' : '')} onClick={() => onPick(m.code)}>
        <b>{m.code}</b> <span class="tag">{shortLabel(m)}</span> {m.label}
      </button>)}
    </div>)}
    {!list.length && <p class="hint">見つかりません。言葉を短くしてみてください。</p>}
  </Modal>;
}
