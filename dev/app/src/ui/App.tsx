import { useEffect, useState } from 'preact/hooks';
import { useRoute, go, Header, useAsync, fmtMB } from './common';
import { createProject, deleteProject, getPrevious, listProjects, openLast, openProject, useStore } from '../store/state';
import { persist, storageKind, usage } from '../store/files';
import { Settings } from './Settings';
import { Survey, FloorView } from './Survey';
import { Editor } from './Editor';
import { Checklist } from './Checklist';
import { DataPage } from './DataPage';
import { OutputPage } from './OutputPage';

export const APP_VERSION = '1.0.0';

export function App() {
  const p = useStore();
  const route = useRoute();
  const [ready, setReady] = useState(false);
  useEffect(() => { openLast().finally(() => setReady(true)); void persist(); }, []);
  if (!ready) return <div class="center">読み込み中…</div>;
  const [screen, ...args] = route;
  // PCの報告書作成は調査データを開かなくても使える
  if (screen === 'output') return <OutputPage />;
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

function Home() {
  const p = useStore()!;
  const prev = getPrevious();
  const u = useAsync(usage, []);
  const kind = useAsync(storageKind, []);
  const photos = p.photos.length, finds = p.findings.length;
  return <div class="page">
    <Header title={<span>{p.year} {p.name}</span>} right={<button class="ghost" onClick={() => go('projects')}>切替</button>} />
    <main class="home">
      <div class="tiles">
        <button class="tile primary" onClick={() => go('survey')}><b>調査する</b><span>建物・階を選んで記録</span></button>
        <button class="tile" onClick={() => go('check', p.buildings.find(b => !b.isExterior)?.id ?? '')}><b>項目チェックリスト</b><span>問題なし・対象外・未調査</span></button>
        <button class="tile" onClick={() => go('settings')}><b>設定</b><span>建物・階・図面・調査員</span></button>
        <button class="tile" onClick={() => go('data')}><b>書き出し・取り込み</b><span>PCへ渡す・前回データ</span></button>
        <button class="tile" onClick={() => go('output')}><b>報告書を作る</b><span>PC(Edge)で使います</span></button>
      </div>
      <section class="card">
        <h3>状況</h3>
        <table class="kv">
          <tr><td>建物</td><td>{p.buildings.filter(b => !b.isExterior).length}棟{p.buildings.some(b => b.isExterior) ? '+外構' : ''}</td></tr>
          <tr><td>記録</td><td>{finds}件 / 写真 {photos}枚</td></tr>
          <tr><td>前回データ</td><td>{prev ? `${prev.year} 写真記録${prev.photos14.length}件` : '未取り込み'}</td></tr>
          <tr><td>保存容量</td><td>{u ? `${fmtMB(u.usage)} / ${fmtMB(u.quota)}` : '-'}({kind ?? ''})</td></tr>
        </table>
        {!p.buildings.length && <p class="hint">はじめに「設定」で建物と階を登録してください。</p>}
      </section>
      <p class="ver">調査アプリ v{APP_VERSION}</p>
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
    <Header title="調査データ" back={p ? () => go('') : undefined} />
    <main class="narrow">
      <section class="card">
        <h3>新しく始める</h3>
        <div class="row"><input placeholder="調査名(例 ○○庁舎 定期点検)" value={name} onInput={(e: any) => setName(e.currentTarget.value)} style={{ flex: 1 }} />
          <input value={year} onInput={(e: any) => setYear(e.currentTarget.value)} style={{ width: '5em' }} />
          <button disabled={!name.trim()} onClick={async () => { await createProject(name.trim(), year.trim()); go('settings'); }}>作成</button></div>
      </section>
      <section class="card">
        <h3>保存されている調査</h3>
        {!list.length && <p class="hint">まだありません。</p>}
        {list.map(x => <div class="row item">
          <div style={{ flex: 1 }}><b>{x.year} {x.name}</b><div class="sub">更新 {new Date(x.updatedAt).toLocaleString('ja-JP')}</div></div>
          <button onClick={async () => { await openProject(x.id); go(''); }}>開く</button>
          <button class="danger" onClick={async () => { if (confirm(`「${x.name}」を削除します。写真も消えます。よろしいですか?`)) { await deleteProject(x.id); void reload(); } }}>削除</button>
        </div>)}
      </section>
      <p class="hint">PCで報告書を作るときは <a href="#/output">報告書を作る</a> を開いてください(調査データの作成は不要です)。</p>
    </main>
  </div>;
}
