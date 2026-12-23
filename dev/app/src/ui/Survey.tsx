import { useMemo, useRef, useState } from 'preact/hooks';
import { Header, go, goQ, Img, Badge, Seg, useQuery, Modal, MEASURE_BY_JUDGE } from './common';
import { getPrevious, mutate, useStore, useVersion, uid } from '../store/state';
import { assignDisplayNumbers } from '../../../src/numbering';
import { ITEM_MASTER } from '../../../src/master';
import type { AppFinding, PrevPhoto, PrevStatus } from '../types';
import { prevFile, prevFor } from '../lib/previous';
import type { Judgment } from '../../../src/model';

export const itemName = (code: string | null, custom?: string) => code === null ? `その他 ${custom ?? ''}` : (ITEM_MASTER.find(m => m.code === code)?.noteTitle ?? '');

export function Survey() {
  const p = useStore()!;
  useVersion();
  const prev = getPrevious();
  return <div class="page">
    <Header title="調査する" back={() => go('')} />
    <main class="narrow">
      {!p.buildings.length && <p class="hint">「設定」で建物と階を登録してください。</p>}
      {p.buildings.map(b => <section class="card">
        <h3>{b.isExterior ? '外構' : b.name}</h3>
        <div class="floor-grid">
          {[...b.floors].sort((x, y) => x.order - y.order).map(f => {
            const n = p.findings.filter(x => x.buildingId === b.id && (b.isExterior || x.floorId === f.id)).length;
            const pv = prev ? prevFor(b.isExterior ? (p.buildings.find(x => !x.isExterior)?.name ?? '') : b.name, b.isExterior ? '外構' : f.name) : [];
            const done = pv.filter(x => p.prevStatus[x.id] && p.prevStatus[x.id] !== '未確認').length;
            return <button class="floor-btn" onClick={() => go('floor', b.id, f.id)}>
              <b>{f.name}</b><span>記録 {n}</span>{pv.length ? <span class="sub">前回 {done}/{pv.length}</span> : null}
            </button>;
          })}
        </div>
      </section>)}
    </main>
  </div>;
}

const STATUS_OPTS: { v: PrevStatus; label: string }[] = [{ v: '未確認', label: '未確認' }, { v: '残っている', label: '残っている' }, { v: '直っている', label: '直っている' }];

export function FloorView({ buildingId, floorId }: { buildingId: string; floorId: string }) {
  const p = useStore()!;
  const v = useVersion();
  const q = useQuery();
  const moveId = q.get('move');
  const b = p.buildings.find(x => x.id === buildingId);
  const f = b?.floors.find(x => x.id === floorId);
  const [zoom, setZoom] = useState(1);
  const [adding, setAdding] = useState(false);
  const [showPrev, setShowPrev] = useState(false);
  const [prevOnlyOpen, setPrevOnlyOpen] = useState(true);
  const [bigPrev, setBigPrev] = useState<PrevPhoto | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const disp = useMemo(() => assignDisplayNumbers(p.findings), [v]);
  if (!b || !f) return <div class="page"><Header title="見つかりません" back={() => go('survey')} /></div>;
  const findings = p.findings.filter(x => x.buildingId === b.id && (b.isExterior || x.floorId === f.id)).sort((x, y) => (disp.get(x.id) ?? 0) - (disp.get(y.id) ?? 0));
  const prevBuilding = b.isExterior ? (p.buildings.find(x => !x.isExterior)?.name ?? '') : b.name;
  const prevList = getPrevious() ? prevFor(prevBuilding, b.isExterior ? '外構' : f.name) : [];
  const shownPrev = prevOnlyOpen ? prevList.filter(x => (p.prevStatus[x.id] ?? '未確認') === '未確認') : prevList;
  const moving = moveId ? p.findings.find(x => x.id === moveId) : null;

  const newFinding = (init: Partial<AppFinding> = {}): string => {
    const id = uid(); const t = new Date().toISOString();
    mutate(pr => {
      const seq = Math.max(0, ...pr.findings.filter(x => x.buildingId === b.id && x.floorId === f.id).map(x => x.seq)) + 1;
      // 項目の初期値は直前に作った記録と同じにする(同じ項目を続けて記録することが多いため)
      const lastF = [...pr.findings].sort((a, c) => a.createdAt.localeCompare(c.createdAt)).pop();
      const code = lastF ? lastF.itemCode : '建4-(24)';
      pr.findings.push({ id, buildingId: b.id, floorId: f.id, itemCode: code, customItemName: code === null ? lastF?.customItemName : undefined, part: lastF?.part ?? '', judgment: 'B', situation: '', measure: MEASURE_BY_JUDGE.B, planYM: '', kizonFutekikaku: false, photoIds: [], seq, location: '', createdAt: t, updatedAt: t, ...init });
    });
    return id;
  };
  const onPlanTap = (e: MouseEvent) => {
    if (!adding && !moving) return;
    const r = wrapRef.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    if (moving) { mutate(pr => { const fd = pr.findings.find(z => z.id === moving.id); if (fd) fd.pin = { x, y }; }); go('edit', moving.id); return; }
    setAdding(false);
    go('edit', newFinding({ pin: { x, y } }));
  };
  const fromPrev = (r: PrevPhoto) => {
    const j = (['A', 'B', 'C', 'D'].includes(r.judgment ?? '') ? r.judgment : 'B') as Judgment;
    const [part] = (r.text || '').split(/[\u3000 ]/);
    mutate(pr => { pr.prevStatus[r.id] = '残っている'; });
    go('edit', newFinding({ itemCode: r.code, customItemName: r.code ? undefined : (r.itemLabel ?? 'その他'), judgment: j, measure: MEASURE_BY_JUDGE[j], location: r.location, situation: r.text, part: part && part.length <= 4 ? part : '', prevId: r.id }));
  };
  const title = b.isExterior ? '外構' : `${b.name} ${f.name}`;
  return <div class="page floor-page">
    <Header title={title} back={() => go('survey')} right={<>
      {prevList.length > 0 && <button class={'ghost' + (showPrev ? ' on' : '')} onClick={() => setShowPrev(!showPrev)}>前回 {getPrevious()?.year} ({prevList.length - prevList.filter(x => (p.prevStatus[x.id] ?? '未確認') !== '未確認').length})</button>}
    </>} />
    <div class={'floor-body' + (showPrev ? ' with-prev' : '')}>
      <div class="floor-main">
        {moving && <div class="banner">図面をタップして「{disp.get(moving.id)}」の位置を決めてください <button class="ghost" onClick={() => go('edit', moving.id)}>やめる</button></div>}
        <div class="toolbar">
          {f.plan && <button class={adding ? 'on' : ''} onClick={() => setAdding(!adding)}>{adding ? '図面をタップ…(やめる)' : '＋ 図面に記録を追加'}</button>}
          <button class="sec" onClick={() => go('edit', newFinding())}>＋ 位置なしで追加</button>
          {f.plan && <span class="zoom"><button class="ghost" onClick={() => setZoom(Math.max(1, zoom - 0.5))}>−</button>{Math.round(zoom * 100)}%<button class="ghost" onClick={() => setZoom(Math.min(4, zoom + 0.5))}>＋</button></span>}
        </div>
        {f.plan ? <div class="plan-scroll">
          <div class={'plan-wrap' + (adding || moving ? ' crosshair' : '')} ref={wrapRef} style={{ width: `${zoom * 100}%` }} onClick={onPlanTap as any}>
            <Img path={f.plan.file} class="plan-img" />
            {findings.filter(x => x.pin).map(x => <button class={'pin j' + x.judgment + (moving?.id === x.id ? ' moving' : '')} style={{ left: `${x.pin!.x * 100}%`, top: `${x.pin!.y * 100}%` }} onClick={(e: any) => { if (adding || moving) return; e.stopPropagation(); go('edit', x.id); }}>{disp.get(x.id)}</button>)}
          </div>
        </div> : <p class="hint">この階には図面がありません(「設定」で登録できます)。位置なしで記録できます。</p>}
        <div class="list">
          {findings.map(x => {
            const ph = p.photos.find(y => y.id === x.photoIds[0]);
            return <button class="list-row" onClick={() => go('edit', x.id)}>
              <span class="no">{disp.get(x.id)}</span>
              {ph ? <Img path={ph.files.thumb} class="thumb" /> : <span class="thumb none">写真なし</span>}
              <span class="body"><span><Badge j={x.judgment} /> <b>{x.itemCode ?? '7'}</b> {itemName(x.itemCode, x.customItemName)} {x.part && <span class="tag">{x.part}</span>} {!x.pin && f.plan && <span class="tag warn">位置未設定</span>}</span>
                <span class="sub">{x.location} {x.situation}</span></span>
            </button>;
          })}
          {!findings.length && <p class="hint">まだ記録がありません。</p>}
        </div>
      </div>
      {showPrev && <aside class="prev-panel">
        <div class="prev-head"><b>前回の指摘({getPrevious()?.year})</b>
          <label class="chk"><input type="checkbox" checked={prevOnlyOpen} onChange={(e: any) => setPrevOnlyOpen(e.currentTarget.checked)} />未確認だけ</label>
          <button class="ghost" onClick={() => setShowPrev(false)}>閉じる</button></div>
        <p class="sub">前回の記録は報告書に出ません。「今回の記録にする」で内容を写した新しい記録を作れます(写真は撮り直し)。</p>
        {shownPrev.map(r => <div class="prev-item">
          <div class="row">
            {r.photos[0] ? <button class="ghost bare" onClick={() => setBigPrev(r)}><Img path={prevFile(r.photos[0])} class="prev-thumb" /></button> : <span class="prev-thumb none" />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div><span class="tag">{r.photoLabel}</span> <Badge j={r.judgment} /> {r.code ?? 'その他'} {r.itemLabel ?? ''}</div>
              <div><b>{r.location}</b></div>
              <div class="sub">{r.text}</div>
            </div>
          </div>
          <div class="row">
            <Seg small value={p.prevStatus[r.id] ?? '未確認'} options={STATUS_OPTS} onChange={s => mutate(pr => { pr.prevStatus[r.id] = s; })} />
            <button class="small" onClick={() => fromPrev(r)}>今回の記録にする</button>
          </div>
        </div>)}
        {!shownPrev.length && <p class="hint">表示する前回の指摘はありません。</p>}
      </aside>}
    </div>
    {bigPrev && <Modal title={`前回 ${bigPrev.photoLabel ?? ''} ${bigPrev.location}`} onClose={() => setBigPrev(null)} wide>
      <Img path={prevFile(bigPrev.photos[0])} class="big-photo" />
      <p><Badge j={bigPrev.judgment} /> {bigPrev.code ?? 'その他'} {bigPrev.itemLabel ?? ''}<br />{bigPrev.text}</p>
    </Modal>}
  </div>;
}

export function openFloorForMove(f: AppFinding) { goQ(['floor', f.buildingId, f.floorId ?? ''], { move: f.id }); }
