// 点検様式1-3(調査結果図)の出力
// 1ページ=1つの階(または立面・外構)。左に凡例(番号・部位・内容)、中央に図面の画像と番号ピン(Excel上で動かせる)。
// 凡例が1ページに入りきらないときは、同じ階の続きのページを作る(図面とピンも載せる)。

import type { Sheet, Workbook } from '../xlsx/workbook';
import { colToNum, numToCol } from '../xlsx/ref';
import { safeSheetName } from './sheetname';

export interface Pin13 {
  /** 表示番号(建物・階ごとに1から) */
  no: number;
  part: string;
  text: string;
  /** 図面画像上の位置(0〜1)。未設定なら図の上端に仮置き */
  x?: number;
  y?: number;
}
export interface Page13 {
  /** 凡例の上の見出し(例 ＊ 本庁舎　１階) */
  title: string;
  /** 右上の階表示(例 （1F）) */
  floorLabel: string;
  plan?: { bytes: Uint8Array; ext: 'jpeg' | 'png'; width: number; height: number };
  pins: Pin13[];
}
export interface Section13 { name: string; facility: string; pages: Page13[]; }
export interface Form13Warning { sheet: string; message: string; }

export interface Layout13 {
  pageH: number; lastCol: number;
  facilityCell: string | null; floorCell: string | null; titleCell: string | null;
  legendFirst: number; legendLast: number; colNo: number; colPart: number; colText: number;
  box: { c1: number; c2: number; r1: number; r2: number }; // 0始まり、c2/r2 は終わりの格子
}

export function detectLayout13(s: Sheet, wb: Workbook): Layout13 {
  const max = s.maxRow();
  const val = (r: number, c: number) => s.getValue(numToCol(c) + r);
  const forms: number[] = [];
  for (let r = 1; r <= max && forms.length < 2; r++) if (String(val(r, 2) ?? '').startsWith('点検様式')) forms.push(r);
  let pageH = forms.length === 2 ? forms[1] - forms[0] : 0;
  const pa = wb.printArea(s.name);
  const m = pa ? /\$?([A-Z]+)\$?(\d+)\s*$/.exec(pa) : null;
  if (!pageH) pageH = m ? +m[2] : 68;
  const lastCol = m ? m[1] : 'AC';
  let facilityCell: string | null = null, floorCell: string | null = null, titleCell: string | null = null;
  let legendHead = 0, colNo = 3, colPart = 4, colText = 5;
  for (let r = 1; r <= Math.min(pageH, 12); r++) for (let c = 1; c <= 30; c++) {
    const v = String(val(r, c) ?? ''); if (!v) continue;
    if (v.startsWith('施設名称')) facilityCell = numToCol(c) + r;
    else if (/^（.*）$/.test(v) && c > 10 && !floorCell) floorCell = numToCol(c) + r;
    else if (v.startsWith('＊') && !titleCell) titleCell = numToCol(c) + r;
    else if (v.replace(/\s|\u3000/g, '') === '番号' && c < 10 && !legendHead) { legendHead = r; colNo = c; }
    else if (legendHead === r && v.replace(/\s|\u3000/g, '') === '内容') colText = c;
  }
  if (!legendHead) legendHead = 7;
  colPart = colNo + 1;
  return {
    pageH, lastCol: colToNum(lastCol || 'AC'),
    facilityCell, floorCell, titleCell, legendFirst: legendHead + 1, legendLast: pageH - 2, colNo, colPart, colText,
    // 図面の枠: 凡例の右(L列)から右端の対照表の手前(Z列)まで、凡例の見出しの行から下端の少し上まで
    box: { c1: 11, c2: 26, r1: legendHead - 1, r2: pageH - 4 },
  };
}

export function fillForm13(wb: Workbook, sections: Section13[], opts: { protoSheet?: string; pinDiameterPx?: number } = {}): Form13Warning[] {
  const warnings: Form13Warning[] = [];
  if (!sections.some(s => s.pages.length)) throw new Error('1-3に載せる階(図面か記録のある階)がありません');
  const tpl = wb.sheetNames().filter(n => n.startsWith('1-3'));
  if (!tpl.length) throw new Error('様式に1-3のシートがありません');
  const srcProto = opts.protoSheet ?? tpl[0];
  const L = detectLayout13(wb.sheet(srcProto), wb);
  for (const n of tpl) if (n !== srcProto) wb.deleteSheet(n);
  // ひな形は仮の名前にしておく(今回作るシートと同じ名前だと複製できないため)
  const protoName = safeSheetName('ひな形1-3', wb.sheetNames());
  wb.renameSheet(srcProto, protoName);
  const proto = wb.sheet(protoName);
  // ひな形を1ページだけにして中身を消す
  proto.removeAnchorsWhere(() => true);
  const max = proto.maxRow(); if (max > L.pageH) proto.shiftRows(L.pageH + 1, -(max - L.pageH));
  for (let r = L.legendFirst; r <= L.legendLast; r++) for (let c = L.colNo; c <= L.box.c1; c++) proto.setValue(numToCol(c) + r, null);
  if (L.floorCell) proto.setValue(L.floorCell, null);
  if (L.titleCell) proto.setValue(L.titleCell, null);
  proto.setRowBreaks([]);
  const cap = L.legendLast - L.legendFirst + 1;
  const pinD = Math.round((opts.pinDiameterPx ?? 20) * 9525);

  let last = protoName;
  for (const sec of sections) {
    const pages = sec.pages.flatMap(p => {
      const sorted = [...p.pins].sort((a, b) => a.no - b.no);
      const chunks: Pin13[][] = [];
      for (let i = 0; i < Math.max(1, sorted.length); i += cap) chunks.push(sorted.slice(i, i + cap));
      return chunks.map((pins, k) => ({ ...p, title: k ? `${p.title}(続き)` : p.title, legend: pins, allPins: p.pins, first: k === 0 }));
    });
    if (!pages.length) continue;
    const want = `1-3調査結果図 (${sec.name})`;
    const sheetName = safeSheetName(want, wb.sheetNames());
    if (sheetName !== want) warnings.push({ sheet: sheetName, message: `シート名を「${want}」から変えました(使えない文字・長さ・重複のため)` });
    const s = wb.cloneSheet(protoName, sheetName, last); last = sheetName;
    if (L.facilityCell) s.setValue(L.facilityCell, `施設名称：${sec.facility}`);
    for (let i = 1; i < pages.length; i++) s.copyRows(1, L.pageH, i * L.pageH + 1);
    const geo = s.geometry();
    pages.forEach((pg, i) => {
      const off = i * L.pageH;
      if (L.titleCell) s.setValue(L.titleCell.replace(/\d+$/, n => String(+n + off)), pg.title);
      if (L.floorCell) s.setValue(L.floorCell.replace(/\d+$/, n => String(+n + off)), pg.floorLabel);
      pg.legend.forEach((p, k) => {
        const r = L.legendFirst + off + k;
        s.setValue(numToCol(L.colNo) + r, p.no); s.setValue(numToCol(L.colPart) + r, p.part || null); s.setValue(numToCol(L.colText) + r, p.text.split('\n')[0]);
      });
      // 図面と、この階のすべてのピン(続きのページにも同じ図を載せる)
      const bx = geo.colX(L.box.c1), by = geo.rowY(L.box.r1 + off);
      const bw = geo.colX(L.box.c2) - bx, bh = geo.rowY(L.box.r2 + off) - by;
      let ix = bx, iy = by, iw = bw, ih = bh;
      if (pg.plan) {
        const sc = Math.min(bw / pg.plan.width, bh / pg.plan.height);
        iw = Math.round(pg.plan.width * sc); ih = Math.round(pg.plan.height * sc);
        ix = bx + Math.round((bw - iw) / 2); iy = by + Math.round((bh - ih) / 2);
        s.addImageAbs(pg.plan.bytes, pg.plan.ext, ix, iy, iw, ih, '図面', geo);
      } else warnings.push({ sheet: sheetName, message: `${pg.title}: 図面の画像がありません` });
      let parked = 0;
      for (const p of [...pg.allPins].sort((a, b) => a.no - b.no)) {
        let cx: number, cy: number;
        if (p.x === undefined || p.y === undefined) { cx = ix + pinD * (0.7 + 1.1 * (parked % 20)); cy = iy + pinD * (0.7 + 1.1 * Math.floor(parked / 20)); parked++; }
        else { cx = ix + p.x * iw; cy = iy + p.y * ih; }
        s.addPin(cx, cy, pinD, String(p.no), 'FF0000', geo);
      }
      if (parked && pg.first) warnings.push({ sheet: sheetName, message: `${pg.title}: 位置が未設定のピン${parked}個を図の左上に並べました(Excelで動かしてください)` });
    });
    s.setRowBreaks(Array.from({ length: pages.length }, (_, i) => (i + 1) * L.pageH));
    wb.setPrintArea(sheetName, `A1:${numToCol(L.lastCol)}${pages.length * L.pageH}`);
  }
  wb.deleteSheet(protoName);
  wb.removeOrphanParts();
  return warnings;
}
