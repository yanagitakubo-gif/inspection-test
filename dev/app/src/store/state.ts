// 開いている調査データの状態。変更すると少し待って自動保存する(閉じる・裏に回るときはすぐ保存)
import { useEffect, useState } from 'preact/hooks';
import type { AppProject, PrevData, ProjectSummary } from '../types';
import { kvGet, kvSet, kvDel } from './db';
import { delDir } from './files';

let project: AppProject | null = null;
let previous: PrevData | null = null;
let version = 0;
const subs = new Set<() => void>();
let saveTimer: number | null = null;
let saving: Promise<void> | null = null;
export let lastSavedAt = '';
let lastBackupAt = 0;
export let saveError = '';

const now = () => new Date().toISOString();
export const uid = () => (crypto as any).randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2);

function notify() { version++; subs.forEach(f => f()); }
export function useStore(): AppProject | null {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set(v => v + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return project;
}
export function useVersion() { useStore(); return version; }
export const getProject = () => project;
export const getPrevious = () => previous;

export async function listProjects(): Promise<ProjectSummary[]> { return (await kvGet<ProjectSummary[]>('projects')) ?? []; }
async function saveIndex() {
  if (!project) return;
  const list = await listProjects();
  const i = list.findIndex(x => x.id === project!.id);
  const s: ProjectSummary = { id: project.id, name: project.name, year: project.year, updatedAt: project.updatedAt };
  if (i >= 0) list[i] = s; else list.push(s);
  await kvSet('projects', list);
}

export async function createProject(name: string, year: string): Promise<AppProject> {
  const p: AppProject = { version: 1, id: uid(), name, year, buildings: [], inspectors: [{ name: '', affiliation: '', qualification: '', role: '代表' }], findings: [], photos: [], checklist: {}, prevStatus: {}, createdAt: now(), updatedAt: now() };
  project = p; previous = null;
  await kvSet('project:' + p.id, p); await saveIndex(); await kvSet('lastProject', p.id);
  notify(); return p;
}
export async function openProject(id: string): Promise<AppProject | null> {
  const p = await kvGet<AppProject>('project:' + id);
  if (!p) return null;
  project = p; previous = (await kvGet<PrevData>('previous:' + id)) ?? null;
  await kvSet('lastProject', id);
  notify(); return p;
}
export async function openLast(): Promise<AppProject | null> {
  const id = await kvGet<string>('lastProject');
  return id ? openProject(id) : null;
}
export async function deleteProject(id: string) {
  await kvDel('project:' + id); await kvDel('project:' + id + ':prev'); await kvDel('previous:' + id);
  await delDir('p/' + id);
  await kvSet('projects', (await listProjects()).filter(x => x.id !== id));
  if (project?.id === id) { project = null; previous = null; notify(); }
}

/** データを変える。fn の中で project を直接書き換える */
export function mutate(fn: (p: AppProject) => void, opts: { touch?: boolean } = {}) {
  if (!project) return;
  fn(project);
  if (opts.touch !== false) project.updatedAt = now();
  notify();
  scheduleSave();
}
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void saveNow(); }, 600) as unknown as number;
}
export async function saveNow(): Promise<void> {
  if (!project) return;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const p = project;
  const run = async () => {
    try {
      // ひとつ前の版も残す(万一の書き損じに備えて)。重いので5分に1回だけ
      if (Date.now() - lastBackupAt > 5 * 60 * 1000) {
        const old = await kvGet<AppProject>('project:' + p.id);
        if (old) await kvSet('project:' + p.id + ':prev', old);
        lastBackupAt = Date.now();
      }
      await kvSet('project:' + p.id, p);
      await saveIndex();
      lastSavedAt = now(); saveError = '';
    } catch (e: any) { saveError = String(e?.message ?? e); }
    notify();
  };
  saving = (saving ?? Promise.resolve()).then(run);
  return saving;
}
export async function setPrevious(data: PrevData | null) {
  if (!project) return;
  previous = data;
  if (data) await kvSet('previous:' + project.id, data); else await kvDel('previous:' + project.id);
  notify();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void saveNow(); });
addEventListener('pagehide', () => { void saveNow(); });

/** ファイルの置き場所(調査データごと) */
export const projDir = () => 'p/' + (project?.id ?? 'none');
