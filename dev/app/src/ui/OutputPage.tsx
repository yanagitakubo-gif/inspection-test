import { useState } from 'preact/hooks';
import { Header, go, Progress } from './common';
import { getProject } from '../store/state';
import { loadDataZips, saveBlob, type LoadedData } from '../lib/exportData';
import { checkProject, makeForm12, makeForm13, makeForm14 } from '../lib/output';
import type { Issue } from '../../../src/report12';

type Kind = '12' | '13' | '14';
const NAMES: Record<Kind, string> = { '12': '02_点検記録表（点検様式1-2）', '13': '03_調査結果図（点検様式1-3）', '14': '04_1-4関係写真（点検様式1-4）' };

export function OutputPage() {
  const [data, setData] = useState<LoadedData | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [tpl, setTpl] = useState<Partial<Record<Kind, File>>>({});
  const [busy, setBusy] = useState<{ text: string; i?: number; n?: number } | null>(null);
  const [results, setResults] = useState<{ kind: Kind; name: string; blob: Blob; warnings: string[] }[]>([]);
  const [err, setErr] = useState('');
  const [side, setSide] = useState(800);
  const [includeA, setIncludeA] = useState(false);
  const loadZips = async (files: File[]) => {
    setErr(''); setResults([]);
    try { const d = await loadDataZips(files); setData(d); setIssues(checkProject(d.project)); } catch (e: any) { setErr(String(e?.message ?? e)); }
  };
  const make = async (k: Kind) => {
    if (!data || !tpl[k]) return;
    setErr(''); setBusy({ text: '作成中…(数十秒かかることがあります)' });
    await new Promise(r => setTimeout(r, 50));
    try {
      const r = k === '12' ? await makeForm12(data, tpl[k]!) : k === '13' ? await makeForm13(data, tpl[k]!, t => setBusy({ text: t })) : await makeForm14(data, tpl[k]!, { photoSide: side, includeA }, (t, i, n) => setBusy({ text: t, i, n }));
      const name = `${NAMES[k]}_${data.project.year}${data.project.name}.xlsx`.replace(/[\\/:*?"<>|]/g, '_');
      setResults(rs => [...rs.filter(x => x.kind !== k), { kind: k, name, blob: r.blob, warnings: r.warnings }]);
      saveBlob(r.blob, name);
    } catch (e: any) { console.error(e); setErr(`${NAMES[k]} の作成に失敗しました: ${e?.message ?? e}`); }
    setBusy(null);
  };
  const errs = issues.filter(i => i.level === 'error'), warns = issues.filter(i => i.level !== 'error');
  return <div class="page">
    <Header title="報告書を作る(PC)" back={getProject() ? () => go('') : undefined} />
    <main class="narrow">
      <section class="card">
        <h3>1. 調査データのZIPを選ぶ</h3>
        <p class="sub">iPadで書き出したZIPを選びます。分けて書き出したときは全部まとめて選んでください。</p>
        <label class="btn">ZIPを選ぶ<input type="file" accept=".zip,application/zip" multiple onChange={(e: any) => { const fs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; if (fs.length) void loadZips(fs); }} /></label>
        {data && <div>
          <p><b>{data.project.year} {data.project.name}</b>:建物 {data.project.buildings.length}・記録 {data.project.findings.length}件・写真 {data.project.photos.length}枚</p>
          {data.missing.length > 0 && <p class="ng">足りないファイルが {data.missing.length} 個あります(分割したZIPが全部そろっているか確認してください)。</p>}
          {errs.length > 0 && <div class="issues ng"><b>直す必要があること</b><ul>{errs.map(i => <li>{i.message}</li>)}</ul></div>}
          {warns.length > 0 && <details class="issues"><summary>確認すること {warns.length}件</summary><ul>{warns.slice(0, 200).map(i => <li>{i.message}</li>)}</ul></details>}
        </div>}
      </section>
      <section class="card">
        <h3>2. 様式のExcelを選んで作る</h3>
        <p class="sub">様式は前年度に提出したファイルを使えます(中の前年度の内容は消して作り直します)。</p>
        {(['12', '13', '14'] as Kind[]).map(k => <div class="row item">
          <span style={{ flex: 1 }}>{NAMES[k]}<br /><span class="sub">{tpl[k]?.name ?? '様式が未選択'}</span></span>
          <label class="btn sec">様式を選ぶ<input type="file" accept=".xlsx" onChange={(e: any) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) setTpl(t => ({ ...t, [k]: f })); }} /></label>
          <button disabled={!data || !tpl[k] || !!busy} onClick={() => make(k)}>作る</button>
        </div>)}
        <div class="row"><span>1-4の写真の大きさ(長辺)</span>
          <select value={side} onChange={(e: any) => setSide(+e.currentTarget.value)}><option value={680}>680px(前年度と同じ)</option><option value={800}>800px</option><option value={1024}>1024px</option></select>
          <label class="chk"><input type="checkbox" checked={includeA} onChange={(e: any) => setIncludeA(e.currentTarget.checked)} />判定Aの写真も1-4に載せる</label></div>
      </section>
      {busy && <Progress text={busy.text} i={busy.i} n={busy.n} />}
      {err && <p class="ng">{err}</p>}
      {results.map(r => <section class="card">
        <div class="row"><b style={{ flex: 1 }}>{r.name}</b><button onClick={() => saveBlob(r.blob, r.name)}>もう一度ダウンロード</button></div>
        {r.warnings.length > 0 && <details><summary>注意 {r.warnings.length}件</summary><ul>{r.warnings.map(w => <li>{w}</li>)}</ul></details>}
      </section>)}
    </main>
  </div>;
}
