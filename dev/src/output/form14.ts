// 点検様式1-4(関係写真)の出力
// 様式の1-4シート(前年度の提出ファイル可)の1ページ目を「ひな形ページ」にして、
// 区画(建物・階)ごとにシートを作り、ページを必要な数だけ写して、写真1枚につき1ブロックを埋める。
// チェックボックスは4か所(シート・描画・VML・ctrlProp)とも作り直す。

import type { Judgment } from '../model';
import type { Sheet, Workbook } from '../xlsx/workbook';
import { controlTemplates, readControls, writeControls, type ControlInfo, type ControlSpec } from '../xlsx/controls';
import { numToCol, parseRange } from '../xlsx/ref';
import { safeSheetName } from './sheetname';

export interface Record14 {
  /** 写真番号(例 F1-1) */
  label: string;
  /** 項目コード。null は建7(その他) */
  itemCode: string | null;
  /** 建7のときの項目名 */
  itemName?: string;
  judgment: Judgment | null;
  building: string;
  floor: string;
  location: string;
  text: string;
  image?: { bytes: Uint8Array; ext: 'jpeg' | 'png'; width: number; height: number };
}
export interface Section14 {
  /** シート名のかっこ内(例 本庁舎1F、外構) */
  name: string;
  /** 右上の「施設名称：」の後ろ(例 本庁舎　1F) */
  facility: string;
  records: Record14[];
}
export interface Form14Warning { sheet: string; message: string; }

interface Block14 {
  head: number;           // 「部位」の行(ページ内の行番号)
  codeCol: number; labelCol: number;
  textCol: number; textFirst: number; textLast: number;
  frame: { c1: number; r1: number; c2: number; r2: number };
  controls: ControlInfo[]; // D, C, B, その他 の順
}
export interface Layout14 { pageH: number; facilityCell: string | null; blocks: Block14[]; }

const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v)).replace(/[\u3000 ]/g, '');
export const SHEET_PREFIX_14 = '1-4関係写真';

export function detectLayout14(s: Sheet, controls: ControlInfo[]): Layout14 {
  const max = s.maxRow();
  const val = (r: number, c: number) => s.getValue(numToCol(c) + r);
  const formRows: number[] = [];
  for (let r = 1; r <= max && formRows.length < 2; r++) if (String(val(r, 2) ?? '').startsWith('点検様式')) formRows.push(r);
  const pageH = formRows.length === 2 ? formRows[1] - formRows[0] : 56;
  let facilityCell: string | null = null;
  for (let r = 1; r <= 3 && !facilityCell; r++) for (let c = 1; c <= 16; c++) if (String(val(r, c) ?? '').startsWith('施設名称')) { facilityCell = numToCol(c) + r; break; }
  const blocks: Block14[] = [];
  for (let h = 1; h <= pageH; h++) {
    if (clean(val(h, 2)) !== '部位') continue;
    let codeCol = 4, labelCol = 6;
    for (let c = 3; c <= 12; c++) { const k = clean(val(h, c)); if (k === '番号') codeCol = c; else if (k === '点検項目') labelCol = c; }
    // 写真枠: B列の、見出しの3行下から始まる結合
    const fm = s.merges().map(parseRange).find(m => m.s.col === 2 && m.s.row > h && m.s.row <= h + 4 && m.e.row - m.s.row >= 5);
    if (!fm) throw new Error(`${s.name}: ${h}行目のブロックの写真枠が見つかりません`);
    const textCol = fm.e.col + 1;
    const ctr = controls.filter(c => c.from.row + 1 >= h - 1 && c.from.row + 1 <= h + 3)
      .sort((a, b) => a.from.row - b.from.row || (a.from.col * 1e7 + a.from.colOff) - (b.from.col * 1e7 + b.from.colOff));
    blocks.push({ head: h, codeCol, labelCol, textCol, textFirst: fm.s.row + 1, textLast: fm.e.row, frame: { c1: fm.s.col, r1: fm.s.row, c2: fm.e.col, r2: fm.e.row }, controls: ctr.slice(0, 4) });
  }
  if (!blocks.length) throw new Error(`${s.name}: 1ページ目に記録ブロック(「部位」の見出し)がありません`);
  return { pageH, facilityCell, blocks };
}

function units(ch: string) { const c = ch.codePointAt(0)!; return (c >= 0xff61 && c <= 0xff9f) || c < 0x2000 ? 1 : 2; }
/** 列幅に収まるように文字列を行に分ける */
export function splitToWidth(text: string, widthChars: number, sz: number): string[] {
  const cap = Math.max(4, Math.floor(widthChars * (11 / sz) * 0.95 - 1));
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '', u = 0;
    for (const ch of para) { const w = units(ch); if (u + w > cap && line) { out.push(line); line = ''; u = 0; } line += ch; u += w; }
    out.push(line);
  }
  return out.filter((l, i, a) => l !== '' || (i > 0 && i < a.length - 1));
}

export function fillForm14(wb: Workbook, sections: Section14[], opts: { protoSheet?: string } = {}): Form14Warning[] {
  const warnings: Form14Warning[] = [];
  if (!sections.some(s => s.records.length)) throw new Error('1-4に載せる写真がありません');
  const tplSheets = wb.sheetNames().filter(n => n.startsWith('1-4'));
  if (!tplSheets.length) throw new Error('様式に1-4のシートがありません');
  const srcProto = opts.protoSheet ?? tplSheets[0];
  // ほかの1-4シートは先に消す(古い写真ごと)
  for (const n of tplSheets) if (n !== srcProto) wb.deleteSheet(n);
  // ひな形は仮の名前にしておく(今回作るシートと同じ名前だと複製できないため)
  const protoName = safeSheetName('ひな形1-4', wb.sheetNames());
  wb.renameSheet(srcProto, protoName);
  const proto = wb.sheet(protoName);
  const ctrls = readControls(proto);
  const layout = detectLayout14(proto, ctrls);
  const tpl = controlTemplates(proto);
  const P = layout.pageH;
  for (const b of layout.blocks) if (b.controls.length !== 4) warnings.push({ sheet: protoName, message: `${b.head}行目のブロックのチェックボックスが${b.controls.length}個です(4個を想定)` });

  // 項目名(項目シートの表)
  const labels = new Map<string, string>();
  if (wb.sheetNames().includes('項目')) {
    const it = wb.sheet('項目');
    for (let r = 2; r <= it.maxRow(); r++) { const a = it.getValue('A' + r), bb = it.getValue('B' + r); if (a !== null && bb !== null) labels.set(String(a).trim(), String(bb).trim()); }
  }

  // ---- ひな形ページだけのきれいなシートにする ----
  writeControls(proto, [], tpl);
  proto.removeAnchorsWhere(() => true);
  const max = proto.maxRow();
  if (max > P) proto.shiftRows(P + 1, -(max - P));
  for (const b of layout.blocks) {
    proto.setValue(numToCol(b.codeCol) + (b.head + 1), null);
    for (let r = b.textFirst; r <= b.textLast; r++) proto.setValue(numToCol(b.textCol) + r, null);
  }
  proto.setRowBreaks([]);

  // ---- 区画ごと ----
  let last = protoName;
  for (const sec of sections) {
    if (!sec.records.length) continue;
    const want = `${SHEET_PREFIX_14} (${sec.name})`;
    const sheetName = safeSheetName(want, wb.sheetNames());
    if (sheetName !== want) warnings.push({ sheet: sheetName, message: `シート名を「${want}」から変えました(使えない文字・長さ・重複のため)` });
    const s = wb.cloneSheet(protoName, sheetName, last);
    last = sheetName;
    if (layout.facilityCell) s.setValue(layout.facilityCell, `施設名称：${sec.facility}`);
    const perPage = layout.blocks.length;
    const pages = Math.max(1, Math.ceil(sec.records.length / perPage));
    for (let p = 1; p < pages; p++) s.copyRows(1, P, p * P + 1);
    const specs: ControlSpec[] = [];
    const geo = s.geometry();
    const textW = (b: Block14) => { let w = 0; const m = s.mergeAt(numToCol(b.textCol) + b.textFirst); const [a, z] = (m ?? numToCol(b.textCol) + b.textFirst).split(':'); for (let c = parseRange(a).s.col; c <= parseRange(z ?? a).s.col; c++) w += s.colWidth(c); return w; };
    for (let p = 0; p < pages; p++) {
      layout.blocks.forEach((b, bi) => {
        const rec = sec.records[p * perPage + bi];
        const off = p * P;
        const checked = [false, false, false, false];
        if (rec) {
          if (rec.judgment === 'D') checked[0] = true; else if (rec.judgment === 'C') checked[1] = true; else if (rec.judgment === 'B') checked[2] = true;
          if (rec.itemCode === null) checked[3] = true;
        }
        b.controls.forEach((c, k) => specs.push({ from: { ...c.from, row: c.from.row + off }, to: { ...c.to, row: c.to.row + off }, checked: checked[k] }));
        if (!rec) return;
        const h = b.head + off;
        const codeRef = numToCol(b.codeCol) + (h + 1), labelRef = numToCol(b.labelCol) + (h + 1);
        if (rec.itemCode) {
          s.setValue(codeRef, rec.itemCode);
          const lb = labels.get(rec.itemCode) ?? '';
          if (s.hasFormula(labelRef)) s.setFormulaResult(labelRef, lb); else s.setValue(labelRef, lb);
        } else {
          s.setValue(codeRef, null);
          s.setValue(labelRef, rec.itemName ?? 'その他');
        }
        // 特記事項欄: 建物 / 階 / 場所 / 指摘 / 写真番号
        const sz = s.fontSizeOf(numToCol(b.textCol) + (h + b.textFirst - b.head));
        const lines = [rec.building, rec.floor, ...(rec.location ? splitToWidth(rec.location, textW(b), sz) : []), ...splitToWidth(rec.text, textW(b), sz), `写真：${rec.label}`].filter(x => x !== undefined && x !== null && x !== '');
        const first = b.textFirst + off, lastRow = b.textLast + off;
        const room = lastRow - first + 1;
        let start = Math.min(first + 4, lastRow - lines.length + 1); // 前年度と同じく見出しから5行目あたりから
        start = Math.max(first, start);
        if (lines.length > room) warnings.push({ sheet: sheetName, message: `写真${rec.label}: 特記事項欄に入りきらない行を省きました` });
        lines.slice(0, room).forEach((t, i) => s.setValue(numToCol(b.textCol) + (start + i), t));
        // 写真: 枠に収めて中央へ
        if (rec.image) {
          const x0 = geo.colX(b.frame.c1 - 1), y0 = geo.rowY(b.frame.r1 - 1 + off);
          const fw = geo.colX(b.frame.c2) - x0, fh = geo.rowY(b.frame.r2 + off) - y0;
          const sc = Math.min(fw / rec.image.width, fh / rec.image.height);
          const cx = Math.round(rec.image.width * sc), cy = Math.round(rec.image.height * sc);
          s.addImageAbs(rec.image.bytes, rec.image.ext, x0 + Math.round((fw - cx) / 2), y0 + Math.round((fh - cy) / 2), cx, cy, `写真 ${rec.label}`, geo);
        } else warnings.push({ sheet: sheetName, message: `写真${rec.label}: 画像がありません` });
      });
    }
    writeControls(s, specs, tpl);
    s.setRowBreaks(Array.from({ length: pages }, (_, i) => (i + 1) * P));
    wb.setPrintArea(sheetName, `A1:L${pages * P}`);
  }
  wb.deleteSheet(protoName);
  wb.setFullCalcOnLoad();
  wb.removeOrphanParts();
  return warnings;
}
