import { useState } from 'preact/hooks';
import { Header, go, Progress, fmtMB, useAsync } from './common';
import { getPrevious, openProject, setPrevious, useStore } from '../store/state';
import { exportData, restoreData, saveBlob, shareBlob } from '../lib/exportData';
import { importPrevious } from '../lib/previous';
import { usage, storageKind } from '../store/files';

export function DataPage() {
  const p = useStore()!;
  const [limit, setLimit] = useState(1000);
  const [busy, setBusy] = useState<{ text: string; i?: number; n?: number } | null>(null);
  const [parts, setParts] = useState<{ name: string; blob: Blob }[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const u = useAsync(usage, [parts.length]);
  const kind = useAsync(storageKind, []);
  const prev = getPrevious();
  const run = async (fn: () => Promise<void>) => { setErr(''); setMsg(''); try { await fn(); } catch (e: any) { setErr(String(e?.message ?? e)); } setBusy(null); };
  const est = p.photos.reduce((a, x) => a + (x.zipSize || 0), 0);
  return <div class="page">
    <Header title="書き出し・取り込み" back={() => go('')} />
    <main class="narrow">
      <section class="card">
        <h3>PCへ書き出す(報告書を作るため)</h3>
        <p class="sub">記録と写真(報告書用に縮小したもの)と図面をZIPにまとめます。写真 {p.photos.length}枚・約{fmtMB(est)}。</p>
        <div class="row">
          <span>1本の上限</span>
          <select value={limit} onChange={(e: any) => setLimit(+e.currentTarget.value)}><option value={500}>500MB</option><option value={1000}>1GB</option><option value={1500}>1.5GB</option></select>
          <button disabled={!!busy} onClick={() => run(async () => { setParts([]); setBusy({ text: 'ZIPを作っています' }); const r = await exportData(limit, (t, i, n) => setBusy({ text: t, i, n })); setParts(r); setMsg(`${r.length}本のZIPができました。`); })}>書き出す</button>
        </div>
        {parts.map(x => <div class="row item">
          <span style={{ flex: 1 }}>{x.name}({fmtMB(x.blob.size)})</span>
          <button onClick={async () => { const r = await shareBlob(x.blob, x.name); if (r === 'unsupported') saveBlob(x.blob, x.name); }}>共有シートで保存</button>
          <button class="sec" onClick={() => saveBlob(x.blob, x.name)}>ダウンロード</button>
        </div>)}
        {parts.length > 0 && <p class="hint">「共有シートで保存」→「"ファイル"に保存」で外付けSSDやiCloud Driveに保存できます。PCでは「報告書を作る」で全部のZIPを選んでください。</p>}
      </section>
      <section class="card">
        <h3>前回データ(前回の指摘)の取り込み</h3>
        <p class="sub">{prev ? `取り込み済み: ${prev.year} 写真記録 ${prev.photos14.length}件・図面 ${prev.drawings13.length}枚` : 'まだ取り込んでいません。'} 前回の指摘は調査画面の「前回」ボタンで見られます(報告書には出ません)。</p>
        <div class="row">
          <label class="btn">前回データのZIPを選ぶ<input type="file" accept=".zip,application/zip" onChange={(e: any) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void run(async () => { setBusy({ text: '取り込んでいます' }); const d = await importPrevious(f, (i, n) => setBusy({ text: '取り込んでいます', i, n })); setMsg(`前回データ(${d.year})を取り込みました: 写真記録 ${d.photos14.length}件`); }); }} /></label>
          {prev && <button class="danger" onClick={() => { if (confirm('前回データを外しますか?')) void setPrevious(null); }}>前回データを外す</button>}
        </div>
      </section>
      <section class="card">
        <h3>書き出したデータを読み込む(別のiPadへ移す・戻す)</h3>
        <p class="sub">書き出したZIP(分割したときは全部)を選ぶと、新しい調査データとして読み込みます。元の写真は入っていないため、報告書用の写真で代わりにします。</p>
        <label class="btn sec">ZIPを選ぶ<input type="file" accept=".zip,application/zip" multiple onChange={(e: any) => { const fs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; if (fs.length) void run(async () => { setBusy({ text: '読み込んでいます' }); const np = await restoreData(fs, (i, n) => setBusy({ text: '読み込んでいます', i, n })); await openProject(np.id); setMsg(`「${np.name}」として読み込みました。`); }); }} /></label>
      </section>
      {busy && <Progress text={busy.text} i={busy.i} n={busy.n} />}
      {msg && <p class="ok">{msg}</p>}
      {err && <p class="ng">{err}</p>}
      <section class="card"><h3>端末の保存領域</h3><p>{u ? `${fmtMB(u.usage)} / ${fmtMB(u.quota)}` : '-'}({kind ?? ''})</p></section>
    </main>
  </div>;
}
