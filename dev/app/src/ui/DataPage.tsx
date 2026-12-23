import { useState } from 'preact/hooks';
import { Header, go, Progress, fmtMB, useAsync, timeAgo, toast, friendlyError } from './common';
import { getPrevious, mutate, openProject, setPrevious, useStore } from '../store/state';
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
  const run = async (fn: () => Promise<void>) => { setErr(''); setMsg(''); try { await fn(); } catch (e: any) { console.error(e); setErr(friendlyError(e)); } setBusy(null); };
  const est = p.photos.reduce((a, x) => a + (x.zipSize || 0), 0);
  const changed = !p.lastBackupAt || p.updatedAt > p.lastBackupAt;
  const markSaved = () => mutate(pr => { pr.lastBackupAt = new Date().toISOString(); }, { touch: false });
  const share = async (x: { name: string; blob: Blob }) => {
    const r = await shareBlob(x.blob, x.name);
    if (r === 'shared') { markSaved(); toast('保存しました'); }
    else if (r === 'unsupported') { saveBlob(x.blob, x.name); markSaved(); }
  };
  return <div class="page">
    <Header title="バックアップ・PCへ渡す" back={() => go('')} />
    <main class="narrow">
      <section class="card">
        <h3>記録と写真の保存場所</h3>
        <p>記録と写真は、このiPadの中の、このアプリ専用の場所に保存されています(写真アプリや「ファイル」アプリには出ません)。アプリのアイコンを削除したり、iPadを初期化したりすると消えます。</p>
        <p>そのため、<b>毎日の終わりに、下の「ZIPを作る」→「共有(ファイルに保存)」で「ファイル」アプリに保存</b>してください。保存したZIPを「ファイル」アプリで開くと、写真が建物・階ごとのフォルダに写真番号の名前で入っていて、記録の一覧(記録一覧.csv)も見られます。このZIPは、PCで報告書を作るときや、別のiPadに戻すときにも使います。</p>
      </section>
      <section class="card">
        <h3>バックアップ・PCへ渡す</h3>
        <table class="kv">
          <tr><td>入るもの</td><td>記録 {p.findings.length}件・写真 {p.photos.length}枚(約{fmtMB(est)})・図面・記録一覧</td></tr>
          <tr><td>最後に保存</td><td>{p.lastBackupAt ? <>{new Date(p.lastBackupAt).toLocaleString('ja-JP')}({timeAgo(p.lastBackupAt)}){changed ? <span class="warn"> その後に変更あり</span> : <span class="ok"> その後の変更なし</span>}</> : <span class="warn">まだ保存していません</span>}</td></tr>
        </table>
        <div class="row">
          <button class="big" disabled={!!busy} onClick={() => run(async () => {
            setParts([]); setSkipped([]); setBusy({ text: 'ZIPを作っています' });
            const r = await exportData(limit, (t, i, n) => setBusy({ text: 'ZIPを作っています', i, n }));
            setParts(r.parts); setSkipped(r.skipped);
            setMsg(r.parts.length > 1 ? `ZIPが${r.parts.length}本できました。1本ずつ「共有(ファイルに保存)」で保存してください(全部で1組です)。` : 'ZIPができました。下の「共有(ファイルに保存)」を押し、「"ファイル"に保存」を選んでください。');
          })}>ZIPを作る</button>
          <details class="inline"><summary>詳しい設定</summary>
            <span>1本の上限 </span><select value={limit} onChange={(e: any) => setLimit(+e.currentTarget.value)}><option value={500}>500MB</option><option value={1000}>1GB</option><option value={1500}>1.5GB</option></select>
          </details>
        </div>
        {parts.map(x => <div class="row item">
          <span style={{ flex: 1 }}>{x.name}<br /><span class="sub">{fmtMB(x.blob.size)}</span></span>
          <button onClick={() => void share(x)}>共有(ファイルに保存)</button>
          <button class="sec" onClick={() => { saveBlob(x.blob, x.name); markSaved(); }}>ダウンロード</button>
        </div>)}
        {skipped.length > 0 && <p class="ng">見つからないファイルが {skipped.length} 個あり、ZIPに入っていません(写真の保存に失敗した可能性があります): {skipped.slice(0, 5).join('、')}{skipped.length > 5 ? ' ほか' : ''}</p>}
        {parts.length > 0 && <p class="hint">保存先は「このiPad内」「iCloud Drive」、つないだ外付けSSDなどから選べます。PCでは、このアプリの「報告書を作る」を開き、ZIPを全部選びます。</p>}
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
