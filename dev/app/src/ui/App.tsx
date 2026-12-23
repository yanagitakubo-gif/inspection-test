import { useEffect, useMemo, useState } from 'preact/hooks';
import { useRoute, go, Header, useAsync, fmtMB, Toasts, isIOS, isStandalone, timeAgo } from './common';
import { createProject, deleteProject, getPrevious, listProjects, openLast, openProject, useStore, useVersion } from '../store/state';
import { persist, storageHealth, storageKind, usage } from '../store/files';
import { clearOut } from '../lib/zip';
import { ITEM_MASTER } from '../../../src/master';
import { findingsFor12 } from '../../../src/report12';
import type { AppProject } from '../types';
import { Settings } from './Settings';
import { Survey, FloorView } from './Survey';
import { Editor } from './Editor';
import { Checklist } from './Checklist';
import { DataPage } from './DataPage';
import { OutputPage } from './OutputPage';
import { SelfTest } from './SelfTest';
import { APP_VERSION } from '../version';
export { APP_VERSION };

export function App() {
  const route = useRoute();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    openLast().finally(() => setReady(true));
    void persist();
    void clearOut(); // 前回の書き出しで残ったZIPを消す(再読み込み後は使えないため)
  }, []);
  if (!ready) return <div class="center">読み込み中…</div>;
  return <>
    <Screen route={route} />
    <Toasts />
  </>;
}

function Screen({ route }: { route: string[] }) {
  const p = useStore();
  const [screen, ...args] = route;
  // PCの報告書作成と動作チェックは、調査データを開かなくても使える
  if (screen === 'output') return <OutputPage />;
  if (screen === 'selftest') return <SelfTest />;
  if (!p || screen === 'projects') return <Projects />;
  switch (screen) {
    case 'settings': return <Settings />;
    case 'survey': return <Survey />;
    case 'floor': return <FloorView buildingId={args[0]} floorId={args[1]} />;
    case 'edit': return <Editor findingId={args[0]} />;
    case 'check': return <Checklist buildingId={args[0]} />;
    case 'data': return <DataPage />;
    default: return <Home />;
  }
}

/** 写真を保存できない状態(プライベートブラウズ・容量不足など)を知らせる */
function StorageAlarm() {
  const ok = useAsync(storageHealth, []);
  if (ok !== false) return null;
  return <div class="notice ng"><b>この画面では写真や記録を保存できません。</b> プライベートブラウズを使っていないか、iPadの空き容量が足りているかを確かめてください。ホーム画面に追加したアプリから開くと直ることがあります。</div>;
}

/** その日の記録を、まだ「ファイル」に保存していないときに知らせる */
function BackupReminder({ p }: { p: AppProject }) {
  const changed = !p.lastBackupAt || p.updatedAt > p.lastBackupAt;
  const today = !!p.lastBackupAt && new Date(p.lastBackupAt).toDateString() === new Date().toDateString();
  if (!p.findings.length || !changed || today) return null;
  return <div class="notice backup">
    <span><b>{p.lastBackupAt ? '今日の記録' : '記録'}が、まだ「ファイル」に保存されていません。</b> 調査が終わったら、バックアップして「ファイル」アプリに保存してください。</span>
    <button class="small" onClick={() => go('data')}>バックアップする</button>
  </div>;
}

/** Safari のまま使っていると、しばらく開かないとデータが消されることがある */
function InstallBanner() {
  const [hide, setHide] = useState(() => { try { return sessionStorage.getItem('hide-install') === '1'; } catch { return false; } });
  if (hide || !isIOS() || isStandalone()) return null;
  return <div class="notice install">
    <b>ホーム画面に追加して使ってください。</b> Safariのまま使うと、しばらく開かなかったときに写真や記録が消されることがあります。共有ボタン(□に↑)→「ホーム画面に追加」を押し、ホーム画面のアイコンから開きます。
    <button class="ghost small" onClick={() => { setHide(true); try { sessionStorage.setItem('hide-install', '1'); } catch { /* */ } }}>閉じる</button>
  </div>;
}

function openChecks(p: AppProject): number {
  let n = 0;
  for (const b of p.buildings.filter(x => !x.isExterior)) {
    const fs = findingsFor12(p, b); const cl = p.checklist[b.id] ?? {};
    const has = new Set(fs.map(f => f.itemCode));
    for (const m of ITEM_MASTER) if (!has.has(m.code) && (cl[m.code] ?? '未調査') === '未調査') n++;
  }
  return n;
}

function Step({ n, title, status, done, optional, onClick }: { n: number; title: string; status: any; done: boolean; optional?: boolean; onClick: () => void }) {
  return <button class={'step' + (done ? ' done' : '')} onClick={onClick}>
    <span class="num">{done ? '✓' : n}</span>
    <span class="body"><b>{title}{optional && <span class="opt">(必要なら)</span>}</b><span class="sub st">{status}</span></span>
    <span class="chev">›</span>
  </button>;
}

function Home() {
  const p = useStore()!;
  const v = useVersion();
  const prev = getPrevious();
  const u = useAsync(usage, []);
  const kind = useAsync(storageKind, []);
  const blds = p.buildings.filter(b => !b.isExterior);
  const floors = p.buildings.flatMap(b => b.floors);
  const plans = floors.filter(f => f.plan).length;
  const inspOk = !!p.inspectors[0]?.name.trim();
  const setupOk = blds.length > 0 && floors.length > 0 && inspOk;
  const open = useMemo(() => openChecks(p), [v]);
  const changed = !p.lastBackupAt || p.updatedAt > p.lastBackupAt;
  return <div class="page">
    <Header title={<span>{p.year} {p.name}</span>} right={<button class="ghost" onClick={() => go('projects')}>調査を切り替え</button>} />
    <main class="home narrow">
      <StorageAlarm />
      <InstallBanner />
      <BackupReminder p={p} />
      <button class="tile primary wide" disabled={!floors.length} onClick={() => go('survey')}><b>調査する</b><span>{floors.length ? `記録 ${p.findings.length}件・写真 ${p.photos.length}枚` : '先に「設定」で建物と階を登録します'}</span></button>
      <section class="card steps">
        <h3>すすめ方</h3>
        <Step n={1} title="設定(建物・階・調査員)" done={setupOk} onClick={() => go('settings')}
          status={setupOk ? `${blds.length}棟${p.buildings.some(b => b.isExterior) ? '+外構' : ''}・${floors.length}階・調査員 ${p.inspectors.filter(x => x.name.trim()).length}人` : !blds.length ? '建物を登録してください' : !floors.length ? '階を登録してください' : '代表の調査員の氏名を入れてください'} />
        <Step n={2} title="図面を入れる" optional done={floors.length > 0 && plans === floors.length} onClick={() => go('settings')}
          status={floors.length ? `${plans} / ${floors.length}階に設定済み` : '-'} />
        <Step n={3} title="前回の指摘を取り込む" optional done={!!prev} onClick={() => go('data')}
          status={prev ? `${prev.year} 写真記録 ${prev.photos14.length}件` : 'まだです'} />
        <Step n={4} title="調査して記録する" done={p.findings.length > 0} onClick={() => go('survey')}
          status={`記録 ${p.findings.length}件・写真 ${p.photos.length}枚`} />
        <Step n={5} title="項目チェックリスト" done={blds.length > 0 && open === 0} onClick={() => go('check', blds[0]?.id ?? '')}
          status={blds.length ? (open ? `未調査 ${open}項目(指摘がない項目は「問題なし」か「対象外」に)` : 'すべて済み') : '-'} />
        <Step n={6} title="バックアップ・PCへ渡す(ZIPを「ファイル」に保存)" done={!!p.lastBackupAt && !changed} onClick={() => go('data')}
          status={p.lastBackupAt ? `${timeAgo(p.lastBackupAt)}に保存${changed ? '・その後に変更あり' : ''}` : 'まだ保存していません(毎日の終わりに保存)'} />
        <Step n={7} title="報告書を作る(PCのEdgeで)" done={false} onClick={() => go('output')}
          status="ZIPと様式のExcelを選ぶと作れます" />
      </section>
      <p class="ver">調査アプリ v{APP_VERSION}・保存 {u ? `${fmtMB(u.usage)}` : '-'}({kind ?? ''})・<a href="#/selftest">動作チェック</a></p>
    </main>
  </div>;
}

function Projects() {
  const p = useStore();
  const [list, setList] = useState<{ id: string; name: string; year: string; updatedAt: string }[]>([]);
  const [name, setName] = useState('');
  const [year, setYear] = useState('R8');
  const reload = () => listProjects().then(setList);
  useEffect(() => { void reload(); }, []);
  return <div class="page">
    <Header title="調査の一覧" back={p ? () => go('') : undefined} />
    <main class="narrow">
      <StorageAlarm />
      <InstallBanner />
      <section class="card">
        <h3>新しい調査を始める</h3>
        <p class="sub">建物群ごと・年度ごとに1つ作ります。</p>
        <div class="row"><input placeholder="調査名(例 ○○庁舎 定期点検)" value={name} onInput={(e: any) => setName(e.currentTarget.value)} style={{ flex: 1 }} />
          <label class="inline">年度 <input value={year} onInput={(e: any) => setYear(e.currentTarget.value)} style={{ width: '5em' }} /></label>
          <button disabled={!name.trim()} onClick={async () => { await createProject(name.trim(), year.trim()); go('settings'); }}>作成</button></div>
      </section>
      <section class="card">
        <h3>保存されている調査</h3>
        {!list.length && <p class="hint">まだありません。</p>}
        {list.map(x => <div class="row item">
          <div style={{ flex: 1 }}><b>{x.year} {x.name}</b>{p?.id === x.id && <span class="tag">開いています</span>}<div class="sub">更新 {new Date(x.updatedAt).toLocaleString('ja-JP')}</div></div>
          <button onClick={async () => { await openProject(x.id); go(''); }}>開く</button>
          <button class="danger" onClick={async () => { if (confirm(`「${x.name}」を削除します。写真も消え、元に戻せません。よろしいですか?`)) { await deleteProject(x.id); void reload(); } }}>削除</button>
        </div>)}
      </section>
      <p class="hint">PCで報告書を作るときは <a href="#/output">報告書を作る</a> を開きます(調査を作る必要はありません)。iPadでの動きを確かめるときは <a href="#/selftest">動作チェック</a>。</p>
    </main>
  </div>;
}
