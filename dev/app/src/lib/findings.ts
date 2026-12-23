// 記録の作成と、何も入力しなかった新しい記録の片付け
import type { AppFinding } from '../types';
import { getProject, mutate, uid } from '../store/state';
import { MEASURE_BY_JUDGE } from '../ui/common';

/** この画面で作ったばかりで、まだ何も入れていない記録(閉じたときに消す候補) */
export const draftIds = new Set<string>();
/** 図面で位置を選びに行くときなど、一時的に入力画面を離れても消さない記録 */
export const keepOnce = new Set<string>();

export function newFinding(buildingId: string, floorId: string, init: Partial<AppFinding> = {}): string {
  const id = uid(); const t = new Date().toISOString();
  mutate(pr => {
    const seq = Math.max(0, ...pr.findings.filter(x => x.buildingId === buildingId && x.floorId === floorId).map(x => x.seq)) + 1;
    // 項目・部位の初期値は直前に作った記録と同じ(同じ項目を続けて記録することが多いため)
    const lastF = [...pr.findings].sort((a, c) => a.createdAt.localeCompare(c.createdAt)).pop();
    const code = lastF ? lastF.itemCode : '建4-(24)';
    pr.findings.push({
      id, buildingId, floorId, itemCode: code, customItemName: code === null ? lastF?.customItemName : undefined, part: lastF?.part ?? '',
      judgment: 'B', situation: '', measure: MEASURE_BY_JUDGE.B, planYM: '', kizonFutekikaku: false, photoIds: [], seq, location: '',
      createdAt: t, updatedAt: t, ...init,
    });
  });
  draftIds.add(id);
  return id;
}

export const isEmptyFinding = (f: AppFinding) => !f.photoIds.length && !f.situation.trim() && !f.location.trim() && !f.prevId;

/** 入力画面を閉じたとき: 作ったばかりで空のままなら消す。消したら true */
export function dropIfEmptyDraft(id: string): boolean {
  if (keepOnce.has(id)) { keepOnce.delete(id); return false; }
  if (!draftIds.has(id)) return false;
  const f = getProject()?.findings.find(x => x.id === id);
  if (!f) { draftIds.delete(id); return false; }
  if (!isEmptyFinding(f)) { draftIds.delete(id); return false; }
  mutate(pr => { pr.findings = pr.findings.filter(x => x.id !== id); });
  draftIds.delete(id);
  return true;
}

export function deleteFinding(id: string) {
  mutate(pr => { pr.findings = pr.findings.filter(x => x.id !== id); pr.photos = pr.photos.filter(x => x.findingId !== id); });
  draftIds.delete(id);
}
