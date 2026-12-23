// 点検記録表(1-2)の集計
// 項目一覧・特記事項表・出力前チェック。セル位置には依存しない(様式への書き込みは別モジュール)。

import { JUDGMENT_RANK, MAX_BUILDINGS, MAX_INSPECTORS } from './model';
import type { Building, CheckState, Finding, Inspector, ItemMaster, Judgment, Project } from './model';
import { assignDisplayNumbers } from './numbering';
import { isPeriodReversed } from './wareki';

/** 重複を除いて順番を保ったまま連結(空文字は除く) */
export function dedupeJoin(values: string[], sep = '\n'): string {
  const seen = new Set<string>(); const out: string[] = [];
  for (const v of values) { const t = (v ?? '').trim(); if (t && !seen.has(t)) { seen.add(t); out.push(t); } }
  return out.join(sep);
}

export function worstJudgment(js: Judgment[]): Judgment | null {
  let w: Judgment | null = null;
  for (const j of js) if (!w || JUDGMENT_RANK[j] > JUDGMENT_RANK[w]) w = j;
  return w;
}

/** 1-2は本庁舎(先頭の非外構建物)に外構を含める。対象建物の記録を返す */
export function findingsFor12(project: Project, building: Building): Finding[] {
  const main = project.buildings.find(b => !b.isExterior);
  const ids = new Set([building.id]);
  if (main && main.id === building.id) for (const b of project.buildings) if (b.isExterior) ids.add(b.id);
  return project.findings.filter(f => ids.has(f.buildingId));
}

export type ItemMark = 'none' | 'strike'; // strike = 対象外(斜線+打ち消し線)
export interface ItemRow {
  code: string;
  label: string;
  /** 判定欄に出す文字。未調査は空欄 */
  judgment: '' | Judgment;
  /** I列「状況」: 重複除去して「、」で連結 */
  situation: string;
  /** L列「対策等」: 重複除去して「、」で連結 */
  measure: string;
  kizon: '' | '〇';
  mark: ItemMark;
  red: boolean; // 判定Dのみ赤字
  state: CheckState | '指摘あり';
}

/** 項目一覧(130項目)。判定=同一コード内の最重、状況・対策等=重複除去して連結、既存不適格=1件でも該当なら〇 */
export function buildItemList(master: ItemMaster[], findings: Finding[], checklist: Record<string, CheckState> = {}, sep = '、'): ItemRow[] {
  return master.map(m => {
    const fs = findings.filter(f => f.itemCode === m.code).sort((a, b) => a.seq - b.seq);
    const state = checklist[m.code] ?? '未調査';
    if (fs.length) {
      const j = worstJudgment(fs.map(f => f.judgment))!;
      return {
        code: m.code, label: m.label, judgment: j,
        situation: dedupeJoin(fs.map(f => f.situation.replace(/\s*\n\s*/g, ' ')), sep),
        measure: dedupeJoin(fs.map(f => f.measure), sep),
        kizon: fs.some(f => f.kizonFutekikaku) ? '〇' : '', mark: 'none', red: j === 'D', state: '指摘あり',
      };
    }
    if (state === '問題なし') return { code: m.code, label: m.label, judgment: 'A', situation: '', measure: '', kizon: '', mark: 'none', red: false, state };
    if (state === '対象外') return { code: m.code, label: m.label, judgment: '', situation: '', measure: '', kizon: '', mark: 'strike', red: false, state };
    return { code: m.code, label: m.label, judgment: '', situation: '', measure: '', kizon: '', mark: 'none', red: false, state: '未調査' };
  });
}

export interface NoteLine { findingId: string; displayNo: number; text: string; multiline: boolean; }
export interface NoteGroup {
  /** "建1-(1)" など。建7は null */
  code: string | null;
  /** C列: 項目名(建7は「7 その他の指摘事項」) */
  title: string;
  /** E〜F: 指摘は1行ずつ */
  lines: NoteLine[];
  /** G〜K: 改善策(重複除去して改行連結、案A) */
  measure: string;
  /** L: 改善予定年月(重複除去して改行連結) */
  planYM: string;
}

export const OTHER_GROUP_TITLE = '7 その他の指摘事項';

/**
 * 特記事項表。項目コードごとに結合グループを作る(マスター順、建7は最後)。
 * 対象: 判定B/C/D の記録と、建7(その他)の全記録。
 */
export function buildNoteGroups(master: ItemMaster[], findings: Finding[], allFindingsForNumbers: Finding[] = findings): NoteGroup[] {
  const disp = assignDisplayNumbers(allFindingsForNumbers);
  const target = findings.filter(f => f.itemCode === null || f.judgment !== 'A');
  const groups: NoteGroup[] = [];
  const mk = (code: string | null, title: string, fs: Finding[]): NoteGroup => {
    fs.sort((a, b) => a.seq - b.seq);
    return {
      code, title,
      lines: fs.map(f => {
        const text = code === null && f.customItemName ? `${f.customItemName}:${f.situation.trim()}` : f.situation.trim();
        return { findingId: f.id, displayNo: disp.get(f.id) ?? 0, text, multiline: /\n/.test(text) };
      }),
      measure: dedupeJoin(fs.map(f => f.measure)),
      planYM: dedupeJoin(fs.map(f => f.planYM)),
    };
  };
  for (const m of master) {
    const fs = target.filter(f => f.itemCode === m.code);
    if (fs.length) groups.push(mk(m.code, m.label, fs));
  }
  const others = target.filter(f => f.itemCode === null);
  if (others.length) groups.push(mk(null, OTHER_GROUP_TITLE, others));
  const unknown = target.filter(f => f.itemCode !== null && !master.some(m => m.code === f.itemCode));
  if (unknown.length) groups.push(mk('?', '項目コード不明', unknown));
  return groups;
}

// ===== 出力前チェック =====
export type Level = 'error' | 'warn' | 'info';
export interface Issue { level: Level; code: string; message: string; buildingId?: string; itemCode?: string; findingId?: string; }

export function preOutputCheck(project: Project, master: ItemMaster[]): Issue[] {
  const issues: Issue[] = [];
  const realBuildings = project.buildings.filter(b => !b.isExterior);
  if (realBuildings.length > MAX_BUILDINGS) issues.push({ level: 'error', code: 'too-many-buildings', message: `建物は${MAX_BUILDINGS}棟までです(外構を除き${realBuildings.length}棟)` });
  if (project.buildings.filter(b => b.isExterior).length > 1) issues.push({ level: 'error', code: 'multi-exterior', message: '外構は1つだけ登録できます' });

  const reps = project.inspectors.filter(i => i.role === '代表');
  if (project.inspectors.length > MAX_INSPECTORS) issues.push({ level: 'error', code: 'too-many-inspectors', message: `調査員は代表1人+その他2人の計${MAX_INSPECTORS}人までです(${project.inspectors.length}人)` });
  if (reps.length !== 1) issues.push({ level: 'error', code: 'representative', message: `代表の調査員は1人にしてください(現在${reps.length}人)` });
  project.inspectors.forEach((i, n) => {
    if (!i.name.trim()) issues.push({ level: 'warn', code: 'inspector-name', message: `調査員${n + 1}の氏名が空欄です` });
    if (!i.affiliation.trim() || !i.qualification.trim()) issues.push({ level: 'info', code: 'inspector-detail', message: `${i.name || `調査員${n + 1}`}の所属または資格が空欄です` });
  });

  const masterCodes = new Set(master.map(m => m.code));
  for (const b of realBuildings) {
    if (!b.inspectionStart || !b.inspectionEnd) issues.push({ level: 'info', code: 'period-missing', buildingId: b.id, message: `${b.name}: 点検実施日が未入力です(空欄で出力されます)` });
    if (isPeriodReversed(b.inspectionStart, b.inspectionEnd)) issues.push({ level: 'error', code: 'period-reversed', buildingId: b.id, message: `${b.name}: 点検実施日の開始日が終了日より後です` });

    const fs = findingsFor12(project, b);
    const cl = project.checklist[b.id] ?? {};
    const notSurveyed: string[] = [];
    for (const m of master) {
      const has = fs.some(f => f.itemCode === m.code);
      const st = cl[m.code] ?? '未調査';
      if (st === '対象外' && has) issues.push({ level: 'warn', code: 'excluded-with-finding', buildingId: b.id, itemCode: m.code, message: `${b.name} ${m.code}: 「対象外」なのに指摘があります` });
      if (!has && st === '未調査') notSurveyed.push(m.code);
    }
    if (notSurveyed.length) issues.push({ level: 'warn', code: 'not-surveyed', buildingId: b.id, message: `${b.name}: 未調査の項目が${notSurveyed.length}件あります(${notSurveyed.slice(0, 8).join('、')}${notSurveyed.length > 8 ? ' ほか' : ''})` });
  }

  for (const f of project.findings) {
    const b = project.buildings.find(x => x.id === f.buildingId);
    const where = b ? b.name : '(建物不明)';
    if (!b) issues.push({ level: 'error', code: 'orphan-finding', findingId: f.id, message: `建物が見つからない記録があります` });
    if (f.itemCode !== null && !masterCodes.has(f.itemCode)) issues.push({ level: 'error', code: 'unknown-item', findingId: f.id, message: `${where}: 項目コード「${f.itemCode}」はマスターにありません` });
    if (f.itemCode === null && !(f.customItemName ?? '').trim()) issues.push({ level: 'warn', code: 'other-no-name', findingId: f.id, message: `${where}: その他(建7)の記録に項目名がありません` });
    if (f.judgment !== 'A' && !f.situation.trim()) issues.push({ level: 'warn', code: 'no-situation', findingId: f.id, message: `${where}: 判定${f.judgment}なのに指摘内容が空欄です` });
    if (b && !b.isExterior && !b.floors.some(fl => fl.id === f.floorId)) issues.push({ level: 'error', code: 'no-floor', findingId: f.id, message: `${where}: 階が設定されていない記録があります` });
    if (!f.photoIds.length) issues.push({ level: 'info', code: 'no-photo', findingId: f.id, message: `${where}: 写真のない記録があります` });
  }
  const order: Record<Level, number> = { error: 0, warn: 1, info: 2 };
  return issues.sort((a, b) => order[a.level] - order[b.level]);
}

export function inspectorsForHeader(list: Inspector[]): Inspector[] {
  const rep = list.filter(i => i.role === '代表');
  const others = list.filter(i => i.role !== '代表');
  return [...rep, ...others].slice(0, MAX_INSPECTORS);
}
