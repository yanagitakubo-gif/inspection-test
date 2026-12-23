import { useMemo, useState } from 'preact/hooks';
import { Header, go, Seg, Badge } from './common';
import { mutate, useStore, useVersion } from '../store/state';
import { ITEM_MASTER, MAJOR_TITLES } from '../../../src/master';
import { findingsFor12, worstJudgment } from '../../../src/report12';
import type { CheckState } from '../../../src/model';

const OPTS: { v: CheckState; label: string }[] = [{ v: '問題なし', label: '問題なし' }, { v: '対象外', label: '対象外' }, { v: '未調査', label: '未調査' }];

export function Checklist({ buildingId }: { buildingId?: string }) {
  const p = useStore()!;
  const v = useVersion();
  const blds = p.buildings.filter(b => !b.isExterior);
  const b = blds.find(x => x.id === buildingId) ?? blds[0];
  const [onlyOpen, setOnlyOpen] = useState(false);
  const fs = useMemo(() => b ? findingsFor12(p, b) : [], [v, b?.id]);
  if (!b) return <div class="page"><Header title="項目チェックリスト" back={() => go('')} /><main class="narrow"><p class="hint">建物を登録してください。</p></main></div>;
  const cl = p.checklist[b.id] ?? {};
  const rows = ITEM_MASTER.map(m => {
    const own = fs.filter(f => f.itemCode === m.code);
    return { m, n: own.length, worst: worstJudgment(own.map(f => f.judgment)), state: (cl[m.code] ?? '未調査') as CheckState };
  });
  const open = rows.filter(r => !r.n && r.state === '未調査').length;
  const set = (code: string, s: CheckState) => mutate(pr => { (pr.checklist[b.id] ??= {})[code] = s; });
  const majors = [...new Set(ITEM_MASTER.map(m => m.major))];
  return <div class="page">
    <Header title="項目チェックリスト" back={() => go('')} />
    <main class="narrow">
      <div class="row tabs">{blds.map(x => <button class={x.id === b.id ? 'on' : 'ghost'} onClick={() => go('check', x.id)}>{x.name}</button>)}</div>
      <div class="row">
        <span>未調査 <b>{open}</b> / {rows.length}項目{p.buildings.some(x => x.isExterior) && b.id === blds[0]?.id ? '(外構の記録を含む)' : ''}</span>
        <label class="chk"><input type="checkbox" checked={onlyOpen} onChange={(e: any) => setOnlyOpen(e.currentTarget.checked)} />未調査だけ表示</label>
        <button class="sec small" disabled={!open} onClick={() => { if (confirm(`未調査の${open}項目をすべて「問題なし」にしますか?`)) mutate(pr => { const c = (pr.checklist[b.id] ??= {}); for (const r of rows) if (!r.n && r.state === '未調査') c[r.m.code] = '問題なし'; }); }}>未調査を全部「問題なし」に</button>
      </div>
      {majors.map(mj => {
        const list = rows.filter(r => r.m.major === mj && (!onlyOpen || (!r.n && r.state === '未調査')));
        if (!list.length) return null;
        return <section class="card">
          <h3>{mj} {MAJOR_TITLES[mj]}</h3>
          {list.map(r => <div class={'check-row' + (r.state === '対象外' && !r.n ? ' excluded' : '')}>
            <span class="code">{r.m.code}</span>
            <span class="lbl">{r.m.middle.replace(/（[^）]*）/g, '')}{r.m.sub ? `/${r.m.sub}` : ''}<span class="sub"> {r.m.label}</span></span>
            {r.n ? <span class="has">指摘 {r.n}件 <Badge j={r.worst} />{r.state === '対象外' && <span class="warn"> 対象外なのに指摘あり</span>}</span>
              : <Seg small value={r.state} options={OPTS} onChange={s => set(r.m.code, s)} />}
          </div>)}
        </section>;
      })}
    </main>
  </div>;
}
