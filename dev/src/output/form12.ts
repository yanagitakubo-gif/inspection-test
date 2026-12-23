// 点検様式1-2(点検記録表)の出力
// 様式(前年度の提出ファイルでもよい)を直接書き換える。行の位置は見出しの文字から探す。

import type { Building, Project } from '../model';
import { ITEM_MASTER, shortCode, type ItemMasterEx } from '../master';
import { buildItemList, buildNoteGroups, findingsFor12, inspectorsForHeader, OTHER_GROUP_TITLE, type NoteGroup } from '../report12';
import { inspectionPeriod } from '../wareki';
import { Workbook, type Sheet } from '../xlsx/workbook';
import { colToNum, numToCol } from '../xlsx/ref';

export const SHEET_PREFIX_12 = '1-2特殊建築物等';
export const PAGE_HEIGHT_PT = 1000; // 1ページの高さの基準(確定事項)
const RED = 'FFFF0000', BLACK = 'FF000000';

export interface Layout12 {
  facilityCell: string | null;
  periodCell: string | null;
  inspectorRow: number | null;   // 「点検者」の行(この下に代表・その他2人)
  cols: { name: number; affiliation: number; qualification: number; excluded: number; status: number; judge: number; kizon: number; measure: number };
  itemRows: Map<string, number>; // 建1-(1) → 行
  itemFirstRow: number;
  sec7Header: number | null;     // 「7 上記以外の点検項目」の行
  sec7Rows: number[];            // その下の行(建7)
  noteHeader: number;            // 特記事項表の見出し行(番号/点検項目/指摘…)
  caution: number;               // 「（注意）」の行
  lastRow: number;
}

const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v)).replace(/[\u3000 ]/g, '');

/** シートを読んで行・列の位置を決める */
export function detectLayout12(s: Sheet): Layout12 {
  const maxRow = s.maxRow();
  const val = (r: number, c: number) => s.getValue(numToCol(c) + r);
  let facilityCell: string | null = null, periodCell: string | null = null, inspectorRow: number | null = null;
  const cols = { name: 5, affiliation: 6, qualification: 9, excluded: 8, status: 9, judge: 10, kizon: 11, measure: 12 };
  for (let r = 1; r <= Math.min(20, maxRow); r++) {
    for (let c = 1; c <= 16; c++) {
      const raw = val(r, c); if (raw === null) continue;
      const v = String(raw), k = clean(raw);
      if (!facilityCell && v.startsWith('施設名称')) facilityCell = numToCol(c) + r;
      if (!periodCell && v.startsWith('点検の実施日')) periodCell = numToCol(c) + r;
      if (k === '点検者' && !inspectorRow) inspectorRow = r;
      if (inspectorRow && r === inspectorRow) {
        if (k === '氏名') cols.name = c; else if (k === '所属又は勤務先') cols.affiliation = c; else if (k === '資格') cols.qualification = c;
      }
      if (k === '対象外項目') cols.excluded = c; else if (k === '状況') cols.status = c; else if (k === '判定') cols.judge = c;
      else if (k === '既存不適格') cols.kizon = c; else if (k === '対策等') cols.measure = c;
    }
  }
  const itemRows = new Map<string, number>();
  let major: number | null = null, sec7Header: number | null = null, noteHeader = 0, caution = 0, itemFirstRow = 0;
  const sec7Rows: number[] = [];
  for (let r = 1; r <= maxRow; r++) {
    const b = clean(val(r, 2));
    if (!noteHeader && b === '番号' && String(val(r, 5) ?? '').includes('指摘')) { noteHeader = r; continue; }
    if (noteHeader && b.startsWith('（注意）')) { caution = r; break; }
    if (noteHeader || !b) continue;
    if (/^\d+$/.test(b) && val(r, 6) === null && val(r, 4) === null) {
      major = +b;
      if (major === 7) {
        if (String(val(r, 3) ?? '').includes('上記以外')) sec7Header = r; else if (sec7Header) sec7Rows.push(r);
      }
      continue;
    }
    const m = /^\((\d+)\)$/.exec(b);
    if (m && major !== null) {
      if (major === 7) { sec7Rows.push(r); continue; }
      if (!itemFirstRow) itemFirstRow = r;
      itemRows.set(`建${major}-(${m[1]})`, r);
    }
  }
  if (!noteHeader) throw new Error(`${s.name}: 特記事項表の見出し(番号/指摘の具体的内容等)が見つかりません`);
  if (!caution) throw new Error(`${s.name}: 「（注意）」の行が見つかりません`);
  let lastRow = caution;
  for (let r = caution; r <= maxRow; r++) if (val(r, 2) !== null || val(r, 3) !== null) lastRow = r;
  return { facilityCell, periodCell, inspectorRow, cols, itemRows, itemFirstRow, sec7Header, sec7Rows, noteHeader, caution, lastRow };
}

// ---------- 文字幅から行の高さを見積もる ----------
function textUnits(s: string): number {
  let u = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    u += (c >= 0xff61 && c <= 0xff9f) || c < 0x2000 ? 1 : 2; // 半角カナ・ASCIIは1、それ以外は2
  }
  return u;
}
/** 幅 widthChars(Excelの列幅)、文字サイズ sz に文字列を折り返したときの行数 */
export function wrappedLines(text: string, widthChars: number, sz: number): number {
  if (!text) return 0;
  const cap = Math.max(1, widthChars * (11 / sz) * 0.92 - 1);
  return text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(textUnits(line) / cap)), 0);
}
const lineHeight = (sz: number) => Math.ceil(sz * 1.32 * 2) / 2;

function mergedWidth(s: Sheet, ref: string): number {
  const m = s.mergeAt(ref);
  const [a, b] = (m ?? ref).split(':');
  const c1 = colToNum(a.replace(/\d+/g, '')), c2 = colToNum((b ?? a).replace(/\d+/g, ''));
  let w = 0; for (let c = c1; c <= c2; c++) w += s.colWidth(c);
  return w;
}

// ---------- 書式のつけ外し(変更が必要なときだけ) ----------
function ensureFont(s: Sheet, ref: string, opt: { strike?: boolean; color?: string }) {
  const f = s.wb.fontOf(s.getStyle(ref));
  const need: { strike?: boolean; color?: string } = {};
  if (opt.strike !== undefined && f.strike !== opt.strike) need.strike = opt.strike;
  if (opt.color !== undefined) {
    const isRed = (f.color ?? '').toUpperCase() === RED;
    const wantRed = opt.color === RED;
    if (isRed !== wantRed) need.color = opt.color;
  }
  if (Object.keys(need).length) s.styleCell(ref, need);
}
function ensureWrap(s: Sheet, ref: string) { s.styleCell(ref, { wrap: true }); }

export interface Form12Warning { sheet: string; message: string; }

/**
 * 1-2を書き込む。template: 様式のブック(前年度の提出ファイル可)
 * 返り値: 警告(標準外の図形など)
 */
export function fillForm12(wb: Workbook, project: Project, master: ItemMasterEx[] = ITEM_MASTER): Form12Warning[] {
  const warnings: Form12Warning[] = [];
  const buildings = project.buildings.filter(b => !b.isExterior);
  const tplSheets = wb.sheetNames().filter(n => n.startsWith('1-2'));
  if (!tplSheets.length) throw new Error('様式に1-2のシートがありません');
  const used: string[] = [];
  for (const b of buildings) {
    const want = `${SHEET_PREFIX_12} (${b.name})`;
    let name = tplSheets.find(n => n === want);
    if (!name) {
      // 同じ建物のシートがなければ、先頭の1-2シートを複製
      wb.cloneSheet(tplSheets[0], want, used[used.length - 1] ?? tplSheets[0]);
      name = want;
      warnings.push({ sheet: want, message: '様式に同じ建物のシートがないため、先頭の1-2シートを複製しました(建物固有の図形は確認してください)' });
    }
    used.push(name);
    fillSheet12(wb.sheet(name), project, b, master, warnings);
  }
  for (const n of tplSheets) if (!used.includes(n)) wb.deleteSheet(n);
  return warnings;
}

function fillSheet12(s: Sheet, project: Project, b: Building, master: ItemMasterEx[], warnings: Form12Warning[]) {
  let L = detectLayout12(s);
  const C = L.cols;
  const ref = (c: number, r: number) => numToCol(c) + r;

  // ---- ヘッダー ----
  if (L.facilityCell) s.setValue(L.facilityCell, `施設名称：${b.name}`);
  if (L.periodCell) s.setValue(L.periodCell, `点検の実施日\u3000\u3000\u3000\u3000\u3000${inspectionPeriod(b.inspectionStart, b.inspectionEnd)}`);
  if (L.inspectorRow) {
    const list = inspectorsForHeader(project.inspectors);
    for (let i = 0; i < 3; i++) {
      const p = list[i]; const r = L.inspectorRow + 1 + i;
      s.setValue(ref(C.name, r), p?.name ?? ''); s.setValue(ref(C.affiliation, r), p?.affiliation ?? ''); s.setValue(ref(C.qualification, r), p?.qualification ?? '');
    }
  }

  // ---- 建7: 「7 / その他特記事項 / 特記事項参照」の1行にそろえる ----
  if (L.sec7Header) {
    const extra = L.sec7Rows.slice(1);
    const first = L.sec7Rows[0] ?? null;
    for (const r of [...extra].reverse()) s.shiftRows(r, -1);
    if (extra.length) L = detectLayout12(s);
    const hdr = L.sec7Header ?? 0;
    const r7 = first ?? hdr + 1;
    if (!first) s.shiftRows(r7, 1, hdr);
    s.unmergeWithin(`C${r7}:H${r7}`);
    s.setValue(`B${r7}`, '7'); s.setValue(`C${r7}`, 'その他特記事項');
    for (const c of [4, 5, 6, 7]) s.setValue(ref(c, r7), null);
    s.merge(`C${r7}:E${r7}`);
    L = detectLayout12(s);
  }

  // ---- 項目一覧 ----
  const findings = findingsFor12(project, b);
  const rows = buildItemList(master, findings, project.checklist[b.id] ?? {});
  const excludedRows = new Set<number>();
  const missing = master.filter(m => !L.itemRows.has(m.code)).map(m => m.code);
  if (missing.length) warnings.push({ sheet: s.name, message: `様式に見つからない項目: ${missing.join('、')}` });
  const statusW = mergedWidth(s, ref(C.status, L.itemFirstRow)), measureW = mergedWidth(s, ref(C.measure, L.itemFirstRow));
  for (const row of rows) {
    const r = L.itemRows.get(row.code); if (!r) continue;
    s.setValue(ref(C.status, r), row.situation || null);
    s.setValue(ref(C.judge, r), row.judgment || null);
    s.setValue(ref(C.kizon, r), row.kizon || null);
    s.setValue(ref(C.measure, r), row.measure || null);
    ensureFont(s, ref(C.judge, r), { color: row.red ? RED : BLACK });
    const strike = row.mark === 'strike';
    if (strike) excludedRows.add(r);
    for (let c = 2; c < C.excluded; c++) if (s.getValue(ref(c, r)) !== null) ensureFont(s, ref(c, r), { strike });
    // 行の高さ: 項目名・状況・対策等のうち一番長いもの
    const sz = s.fontSizeOf(ref(C.status, r));
    const labelRef = s.getValue(ref(6, r)) !== null ? ref(6, r) : ref(4, r);
    const lines = Math.max(1,
      wrappedLines(String(s.getValue(labelRef) ?? ''), mergedWidth(s, labelRef), sz),
      wrappedLines(row.situation, statusW, sz),
      wrappedLines(row.measure, measureW, sz));
    if (row.situation) ensureWrap(s, ref(C.status, r));
    if (row.measure) ensureWrap(s, ref(C.measure, r));
    s.setRowHeight(r, Math.max(s.defaultRowHeight(), lines * lineHeight(sz) + 2));
  }
  // 建7の行
  if (L.sec7Rows[0]) {
    const r7 = L.sec7Rows[0];
    const hasOther = findings.some(f => f.itemCode === null);
    s.setValue(ref(C.status, r7), hasOther ? '特記事項参照' : null);
    for (const c of [C.judge, C.kizon, C.measure]) s.setValue(ref(c, r7), null);
    ensureFont(s, ref(C.judge, r7), { color: BLACK });
  }

  // ---- 対象外の斜線: 標準の線(対象外項目の列〜対策等の列、1行分)を消して引き直す ----
  const anchors = s.anchors();
  const x0 = C.excluded - 1, x1 = C.measure; // 0始まりの格子
  let prototype: Element | undefined;
  for (const a of anchors) {
    const isStd = a.kind === 'cxnSp' && a.to && a.from[0] === x0 && a.to[0] === x1 && a.to[1] - a.from[1] === 1 && a.from[1] + 1 >= L.itemFirstRow && a.from[1] + 1 < L.noteHeader;
    if (isStd) { prototype ??= a.el.cloneNode(true) as Element; s.removeAnchor(a.el); }
    else warnings.push({ sheet: s.name, message: `標準外の図形を残しました: ${a.name || a.kind}(${numToCol(a.from[0] + 1)}${a.from[1] + 1}${a.to ? '〜' + numToCol(a.to[0]) + a.to[1] : ''})` });
  }
  for (const r of [...excludedRows].sort((a, b) => a - b)) s.addLine([x0, r - 1], [x1, r], prototype, '直線コネクタ');

  // ---- 特記事項表 ----
  const groups = buildNoteGroups(master, findings, project.findings);
  writeNotes(s, L, groups, master);

  // ---- 改ページ・印刷範囲 ----
  L = detectLayout12(s);
  paginate(s, L, groups);
  // 図形の位置はExcelがセル位置(anchor)から決めるので、xfrmは触らない(refreshShapePositions は必要時のみ)
}

function writeNotes(s: Sheet, L: Layout12, groups: NoteGroup[], master: ItemMasterEx[]) {
  const h = L.noteHeader;
  const oldBody = L.caution - h - 1;
  const lineCount = groups.reduce((n, g) => n + g.lines.length, 0);
  const newBody = lineCount + 1; // 最後に空行を1行残す(枠)
  // 新しい行を見出しの直後に作り(書式は既存の1行目から)、古い行を消す
  s.shiftRows(h + 1, newBody, h + 1);
  if (oldBody > 0) {
    s.unmergeWithin(`A${h + 1 + newBody}:L${h + newBody + oldBody}`);
    s.shiftRows(h + 1 + newBody, -oldBody);
  }
  s.unmergeWithin(`A${h + 1}:L${h + newBody}`);
  const eW = s.colWidth(5) + s.colWidth(6);
  const gW = [7, 8, 9, 10, 11].reduce((w, c) => w + s.colWidth(c), 0), lW = s.colWidth(12);
  let r = h + 1;
  const titleOf = (code: string | null) => code === null ? OTHER_GROUP_TITLE.replace(/^7\s*/, '') : (master.find(m => m.code === code)?.noteTitle ?? '');
  for (const g of groups) {
    const r0 = r, r1 = r + g.lines.length - 1;
    s.setValue(`B${r0}`, g.code === null ? '7' : shortCode(g.code ?? ''));
    s.setValue(`C${r0}`, titleOf(g.code));
    s.setValue(`G${r0}`, g.measure || null);
    s.setValue(`L${r0}`, g.planYM || null);
    if (r1 > r0) { s.merge(`B${r0}:B${r1}`); s.merge(`L${r0}:L${r1}`); }
    s.merge(`C${r0}:D${r1}`); s.merge(`G${r0}:K${r1}`);
    let total = 0;
    g.lines.forEach((ln, i) => {
      const rr = r0 + i;
      s.setValue(`E${rr}`, ln.text); s.merge(`E${rr}:F${rr}`);
      const sz = s.fontSizeOf(`E${rr}`);
      if (ln.multiline || wrappedLines(ln.text, eW, sz) > 1) ensureWrap(s, `E${rr}`);
      const ht = Math.max(s.defaultRowHeight(), wrappedLines(ln.text, eW, sz) * lineHeight(sz) + 2);
      s.setRowHeight(rr, ht); total += ht;
    });
    if (g.measure && /\n/.test(g.measure)) ensureWrap(s, `G${r0}`);
    if (g.planYM && /\n/.test(g.planYM)) ensureWrap(s, `L${r0}`);
    const sz = s.fontSizeOf(`G${r0}`);
    const needG = Math.max(wrappedLines(g.measure, gW, sz), wrappedLines(g.planYM, lW, sz)) * lineHeight(sz) + 2;
    if (needG > total) s.setRowHeight(r1, (s.rowHeight(r1) ?? s.defaultRowHeight()) + (needG - total));
    r = r1 + 1;
  }
  s.setRowHeight(r, s.defaultRowHeight()); // 空行
}

/** 1ページ1,000ptを基準に改ページを入れ直す。項目一覧の改ページは残し、特記事項表から後ろを計算。注意ブロックは分けない */
function paginate(s: Sheet, L: Layout12, groups: NoteGroup[]) {
  const keep = s.rowBreaks().filter(b => b < L.noteHeader - 1);
  const breaks = [...keep];
  let start = (keep[keep.length - 1] ?? 0) + 1;
  let used = 0; for (let r = start; r < L.noteHeader - 1; r++) used += s.effectiveRowHeight(r);
  // 特記事項の見出し(「特記事項」の行=見出しの1つ上)から
  const groupStarts = new Set<number>(); let rr = L.noteHeader + 1;
  for (const g of groups) { groupStarts.add(rr); rr += g.lines.length; }
  for (let r = L.noteHeader - 1; r < L.caution; r++) {
    const ht = s.effectiveRowHeight(r);
    if (used + ht > PAGE_HEIGHT_PT && r > start) {
      // グループの途中なら、グループの先頭で区切る(グループが1ページより長い場合を除く)
      let cut = r;
      if (!groupStarts.has(r)) { for (let k = r - 1; k > start; k--) if (groupStarts.has(k)) { cut = k; break; } }
      breaks.push(cut - 1); start = cut; used = 0;
      for (let k = cut; k <= r; k++) used += s.effectiveRowHeight(k);
      continue;
    }
    used += ht;
  }
  let caution = 0; for (let r = L.caution; r <= L.lastRow; r++) caution += s.effectiveRowHeight(r);
  if (used + caution > PAGE_HEIGHT_PT) breaks.push(L.caution - 1);
  s.setRowBreaks(breaks);
  s.wb.setPrintArea(s.name, `A1:L${L.lastRow}`);
}
