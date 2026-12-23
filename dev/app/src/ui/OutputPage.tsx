import { useEffect, useState } from 'preact/hooks';
import { Header, go, Progress, friendlyError } from './common';
import { getProject } from '../store/state';
import { kvGet, kvSet } from '../store/db';
import { loadDataZips, saveBlob, type LoadedData } from '../lib/exportData';
import { buildingGroups14, checkProject, makeForm12, makeForm13, makeForm14, normalizeForOutput } from '../lib/output';
import type { Issue } from '../../../src/report12';

type Kind = '12' | '13' | '14';
const NAMES: Record<Kind, string> = { '12': '02_点検記録表（点検様式1-2）', '13': '03_調査結果図（点検様式1-3）', '14': '04_1-4関係写真（点検様式1-4）' };
const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_');

export function OutputPage() {
  const [data, setData] = useState<LoadedData | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [tpl, setTpl] = useState<Partial<Record<Kind, File>>>({});
  const [busy, setBusy] = useState<{ text: string; i?: number; n?: number } | null>(null);
  const [results, setResults] = useState<{ kind: Kind; name: string; blob: Blob; warnings: string[] }[]>([]);
  const [err, setErr] = useState('');
  const [side, setSide] = useState(800);
  const [includeA, setIncludeA] = useState(false);
  const [split14, setSplit14] = useState(false);
  // 前に選んだ様式を覚えておく(PCで毎回選ばなくてよいように)
  useEffect(() => {
    void (async () => {
      const t: Partial<Record<Kind, File>> = {};
      for (const k of ['12', '13', '14'] as Kind[]) {
        try { const v = await kvGet<{ name: string; blob: Blob }>('tpl:' + k); if (v?.blob) t[k] = new File([v.blob], v.name); } catch { /* */ }
      }
      setTpl(x => ({ ...t, ...x }));
    })();
  }, []);
  const pickTpl = (k: Kind, f: File) => { setTpl(t => ({ ...t, [k]: f })); void kvSet('tpl:' + k, { name: f.name, blob: f }).catch(() => { /* 覚えられなくても作れる */ }); };
  const loadZips = async (files: File[]) => {
    setErr(''); setResults([]);
    try { const d = await loadDataZips(files); d.project = normalizeForOutput(d.project); setData(d); setIssues(checkProject(d.project)); }
    catch (e: any) { setErr(`ZIPを読めませんでした: ${e?.message ?? e}(iPadの「PCへ渡す」で作ったZIPを選んでください)`); }
  };
  const errs = issues.filter(i => i.level === 'error'), warns = issues.filter(i => i.level !== 'error');
  const make = async (k: Kind) => {
    if (!data || !tpl[k]) return;
    if (errs.length && !confirm(`直す必要があることが${errs.length}件あります。このまま作りますか?`)) return;
    setErr(''); setBusy({ text: '作成中…(数十秒かかることがあります)' });
    await new Promise(r => setTimeout(r, 50));
    const base = `${NAMES[k]}_${data.project.year}${data.project.name}`;
    try {
      const outs: { name: string; blob: Blob; warnings: string[] }[] = [];
      if (k === '12') { const r = await makeForm12(data, tpl[k]!); outs.push({ name: base, ...r }); }
      else if (k === '13') { const r = await makeForm13(data, tpl[k]!, t => setBusy({ text: t })); outs.push({ name: base, ...r }); }
      else if (!split14) { const r = await makeForm14(data, tpl[k]!, { photoSide: side, includeA }, (t, i, n) => setBusy({ text: t, i, n })); outs.push({ name: base, ...r }); }
      else {
        for (const g of buildingGroups14(data.project)) {
          try { const r = await makeForm14(data, tpl[k]!, { photoSide: side, includeA, buildingIds: g.ids }, (t, i, n) => setBusy({ text: `${g.name}: ${t}`, i, n })); outs.push({ name: `${base}_${g.name}`, ...r }); }
          catch (e: any) { if (!/写真がありません/.test(String(e?.message))) throw e; }
        }
        if (!outs.length) throw new Error('1-4に載せる写真がありません');
      }
      for (const o of outs) {
        const name = safe(o.name) + '.xlsx';
        setResults(rs => [...rs.filter(x => x.name !== name), { kind: k, name, blob: o.blob, warnings: o.warnings }]);
        saveBlob(o.blob, name);
      }
    } catch (e: any) {
      console.error(e);
      const m = friendlyError(e);
      setErr(`${NAMES[k]} を作れませんでした: ${m}${/見つかりません|様式|シート/.test(m) ? '。様式のファイルが違うかもしれません。前年度に提出した同じ様式のExcelを選んでください。' : ''}`);
    }
    setBusy(null);
  };
  return <div class="page">
    <Header title="報告書を作る(PC)" back={getProject() ? () => go('') : undefined} />
    <main class="narrow">
      <section class="card">
        <h3>1. iPadから渡されたZIPを選ぶ</h3>
        <p class="sub">iPadの「PCへ渡す」で作ったZIPを選びます。2本以上あるときは、全部まとめて選んでください。</p>
        <label class="btn">ZIPを選ぶ<input type="file" accept=".zip,application/zip" multiple onChange={(e: any) => { const fs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; if (fs.length) void loadZips(fs); }} /></label>
        {data && <div>
          <p><b>{data.project.year} {data.project.name}</b>:建物 {data.project.buildings.length}・記録 {data.project.findings.length}件・写真 {data.project.photos.length}枚</p>
          {data.missing.length > 0 && <p class="ng">足りないファイルが {data.missing.length} 個あります。分けて書き出したZIPが全部そろっているか確かめてください。</p>}
          {errs.length > 0 && <div class="issues ng"><b>直す必要があること(iPadで直して、書き出し直してください)</b><ul>{errs.map(i => <li>{i.message}</li>)}</ul></div>}
          {warns.length > 0 && <details class="issues"><summary>確かめること {warns.length}件</summary><ul>{warns.slice(0, 200).map(i => <li>{i.message}</li>)}</ul></details>}
          {!errs.length && !warns.length && <p class="ok">問題は見つかりませんでした。</p>}
        </div>}
      </section>
      <section class="card">
        <h3>2. 様式のExcelを選んで作る</h3>
        <p class="sub">様式は前年度に提出したファイルを使えます(中の前年度の内容は消して作り直します)。一度選んだ様式は、このPCで覚えておきます。</p>
        {(['12', '13', '14'] as Kind[]).map(k => <div class="row item">
          <span style={{ flex: 1 }}>{NAMES[k]}<br /><span class="sub">{tpl[k]?.name ?? '様式がまだ選ばれていません'}</span></span>
          <label class="btn sec">{tpl[k] ? '様式を変える' : '様式を選ぶ'}<input type="file" accept=".xlsx" onChange={(e: any) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) pickTpl(k, f); }} /></label>
          <button disabled={!data || !tpl[k] || !!busy} onClick={() => make(k)}>作る</button>
        </div>)}
        <details><summary>1-4(関係写真)の設定</summary>
          <div class="row"><span>写真の大きさ(長辺)</span>
            <select value={side} onChange={(e: any) => setSide(+e.currentTarget.value)}><option value={680}>680px(ファイルが小さい)</option><option value={800}>800px(標準)</option><option value={1024}>1024px(きれい・大きい)</option></select></div>
          <label class="chk"><input type="checkbox" checked={includeA} onChange={(e: any) => setIncludeA(e.currentTarget.checked)} />判定Aの写真も1-4に載せる</label>
          <label class="chk"><input type="checkbox" checked={split14} onChange={(e: any) => setSplit14(e.currentTarget.checked)} />建物ごとに別のファイルにする(外構は最初の建物と同じファイル)</label>
        </details>
        {!data && <p class="hint">先に「1.」でZIPを選ぶと「作る」が押せます。</p>}
      </section>
      {busy && <Progress text={busy.text} i={busy.i} n={busy.n} />}
      {err && <p class="ng">{err}</p>}
      {results.length > 0 && <section class="card">
        <h3>3. できたファイル</h3>
        <p class="sub">ダウンロードフォルダに保存しました。</p>
        {results.map(r => <div class="item">
          <div class="row"><b style={{ flex: 1 }}>{r.name}</b><button class="sec" onClick={() => saveBlob(r.blob, r.name)}>もう一度保存</button></div>
          {r.warnings.length > 0 && <details><summary>注意 {r.warnings.length}件</summary><ul>{r.warnings.map(w => <li>{w}</li>)}</ul></details>}
        </div>)}
      </section>}
    </main>
  </div>;
}
