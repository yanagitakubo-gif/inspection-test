import { useState } from 'preact/hooks';
import { Header, go, Progress, fmtMB, useAsync, timeAgo, toast } from './common';
import { getPrevious, openProject, setPrevious, useStore } from '../store/state';
import { cleanupUnused, exportData, restoreData, saveBlob, shareBlob } from '../lib/exportData';
import { importPrevious } from '../lib/previous';
import { usage, storageKind } from '../store/files';

export function DataPage() {
  const p = useStore()!;
  const [limit, setLimit] = useState(1000);
  const [busy, setBusy] = useState<{ text: string; i?: number; n?: number } | null>(null);
  const [parts, setParts] = useState<{ name: string; blob: Blob }[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [unused, setUnused] = useState<{ count: number; bytes: number } | null>(null);
  const u = useAsync(usage, [parts.length, unused?.count]);
  const kind = useAsync(storageKind, []);
  const persisted = useAsync(async () => { try { return await navigator.storage.persisted(); } catch { return false; } }, []);
  const prev = getPrevious();
  const run = async (fn: () => Promise<void>) => { setErr(''); setMsg(''); try { await fn(); } catch (e: any) { console.error(e); setErr(String(e?.message ?? e)); } setBusy(null); };
  const est = p.photos.reduce((a, x) => a + (x.zipSize || 0), 0);
  const changed = !p.lastExportAt || p.updatedAt > p.lastExportAt;
  const share = async (x: { name: string; blob: Blob }) => {
    const r = await shareBlob(x.blob, x.name);
    if (r === 'unsupported') saveBlob(x.blob, x.name);
  };
  return <div class="page">
    <Header title="PCへ渡す・取り込み" back={() => go('')} />
    <main class="narrow">
      <section class="card">
        <h3>PCへ渡す(報告書を作るため)</h3>
        <p>記録・写真・図面を ZIPファイルにまとめます。できたら「共有」→「"ファイル"に保存」で保存し、PCへ移してください。</p>
        <table class="kv">
          <tr><td>入るもの</td><td>記録 {p.findings.length}件・写真 {p.photos.length}枚(約{fmtMB(est)})</td></tr>
          <tr><td>前回書き出し</td><td>{p.lastExportAt ? <>{new Date(p.lastExportAt).toLocaleString('ja-JP')}({timeAgo(p.lastExportAt)}){changed ? <span class="warn"> その後に変更あり</span> : <span class="ok"> その後の変更なし</span>}</> : <span class="warn">まだ書き出していません</span>}</td></tr>
        </table>
        <div class="row">
          <button class="big" disabled={!!busy} onClick={() => run(async () => {
            setParts([]); setSkipped([]); setBusy({ text: 'ZIPを作っています' });
            const r = await exportData(limit, (t, i, n) => setBusy({ text: 'ZIPを作っています', i, n }));
            setParts(r.parts); setSkipped(r.skipped);
            setMsg(r.parts.length > 1 ? `ZIPが${r.parts.length}本できました。全部をPCへ移してください。` : 'ZIPができました。下の「共有」から保存してください。');
          })}>ZIPを作る</button>
          <details class="inline"><summary>詳しい設定</summary>
            <span>1本の上限 </span><select value={limit} onChange={(e: any) => setLimit(+e.currentTarget.value)}><option value={500}>500MB</option><option value={1000}>1GB</option><option value={1500}>1.5GB</option></select>
          </details>
        </div>
        {parts.map(x => <div class="row item">
          <span style={{ flex: 1 }}>{x.name}<br /><span class="sub">{fmtMB(x.blob.size)}</span></span>
          <button onClick={() => void share(x)}>共有(ファイルに保存)</button>
          <button class="sec" onClick={() => saveBlob(x.blob, x.name)}>ダウンロード</button>
        </div>)}
        {skipped.length > 0 && <p class="ng">見つからないファイルが {skipped.length} 個あり、ZIPに入っていません(写真の保存に失敗した可能性があります): {skipped.slice(0, 5).join('、')}{skipped.length > 5 ? ' ほか' : ''}</p>}
        {parts.length > 0 && <p class="hint">PCでは、このアプリの「報告書を作る」を開き、ZIPを全部選びます。</p>}
      </section>
      <section class="card">
        <h3>前回の指摘(前回データ)</h3>
        <p class="sub">前回の報告書から作った「前回データのZIP」を取り込むと、調査中に前回の指摘を見られます。報告書には出ません。</p>
        <p>{prev ? <span class="ok">取り込み済み: {prev.year} 写真記録 {prev.photos14.length}件・図面 {prev.drawings13.length}枚</span> : 'まだ取り込んでいません。'}</p>
        <div class="row">
          <label class="btn">{prev ? '別の前回データを取り込む' : '前回データのZIPを選ぶ'}<input type="file" accept=".zip,application/zip" onChange={(e: any) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void run(async () => { setBusy({ text: '取り込んでいます' }); const d = await importPrevious(f, (i, n) => setBusy({ text: '取り込んでいます', i, n })); setMsg(`前回データ(${d.year})を取り込みました: 写真記録 ${d.photos14.length}件`); }); }} /></label>
          {prev && <button class="danger" onClick={() => { if (confirm('前回データを外しますか?(今回の記録は消えません)')) { void setPrevious(null); toast('前回データを外しました'); } }}>前回データを外す</button>}
        </div>
      </section>
      <section class="card">
        <h3>別のiPadへ移す・バックアップから戻す</h3>
        <p class="sub">書き出したZIP(2本以上なら全部)を選ぶと、別の調査データとして読み込みます。今の調査データはそのまま残ります。元の大きな写真は入っていないため、報告書用の写真で代わりにします。前回データは入っていないので、必要なら取り込み直してください。</p>
        <label class="btn sec">ZIPを選ぶ<input type="file" accept=".zip,application/zip" multiple onChange={(e: any) => { const fs = [...(e.currentTarget.files ?? [])] as File[]; e.currentTarget.value = ''; if (fs.length) void run(async () => { setBusy({ text: '読み込んでいます' }); const np = await restoreData(fs, (i, n) => setBusy({ text: '読み込んでいます', i, n })); await openProject(np.id); setMsg(`「${np.name}」として読み込み、開きました。`); }); }} /></label>
      </section>
      {busy && <Progress text={busy.text} i={busy.i} n={busy.n} />}
      {msg && <p class="ok">{msg}</p>}
      {err && <p class="ng">うまくいきませんでした: {err}</p>}
      <section class="card">
        <h3>iPadの保存領域</h3>
        <p>{u ? `${fmtMB(u.usage)} 使用 / 空き約 ${fmtMB(Math.max(0, u.quota - u.usage))}` : '-'}({kind ?? ''}){persisted === false && <span class="warn"> 自動で消されない設定になっていません。ホーム画面に追加したアプリから開いてください。</span>}</p>
        <div class="row">
          <button class="sec" disabled={!!busy} onClick={() => run(async () => { setUnused(await cleanupUnused(true)); })}>使っていないファイルを探す</button>
          {unused && (unused.count
            ? <><span>{unused.count}個・{fmtMB(unused.bytes)}</span><button class="danger" onClick={() => run(async () => { const r = await cleanupUnused(false); setUnused(null); toast(`${r.count}個のファイルを消しました(${fmtMB(r.bytes)})`); })}>消す</button></>
            : <span class="ok">ありません</span>)}
        </div>
        <p class="hint">外した写真や、差し替えた図面の古いファイルが対象です。記録に使っている写真は消えません。</p>
      </section>
    </main>
  </div>;
}
