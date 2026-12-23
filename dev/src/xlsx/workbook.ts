// 様式Excelを「壊さずに」書き換えるエンジン
// - ZIP内のファイルは、変更したものだけを書き直し、それ以外はバイト単位でそのまま残す
//   (チェックボックス・斜線の図形・入力規則の拡張・印刷設定などを失わないため)
// - openpyxl等で開いて保存し直す方式は使わない(確定事項)

import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { colToNum, numToCol, parseRef, parseRange, quoteSheet, shiftFormula, shiftRange, shiftRow, shiftSqref, toRange, toRef } from './ref';

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const REL_SHEET = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';
const REL_DRAWING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';
const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const CT_SHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const CT_DRAWING = 'application/vnd.openxmlformats-officedocument.drawing+xml';
const EMU_PER_PX = 9525;

type El = Element;

// ---------- DOM ヘルパー ----------
const parser = new DOMParser();
const serializer = new XMLSerializer();
function kids(el: Node, local: string): El[] {
  const out: El[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && (n as El).localName === local) out.push(n as El);
  return out;
}
function kid(el: Node, local: string): El | null { return kids(el, local)[0] ?? null; }
function desc(el: Node, local: string): El[] {
  const all = (el as El).getElementsByTagName('*'); const out: El[] = [];
  for (let i = 0; i < all.length; i++) if ((all[i] as El).localName === local) out.push(all[i] as El);
  return out;
}
function elementChildren(el: Node): El[] { const o: El[] = []; for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) o.push(n as El); return o; }

/** CT_Worksheet の子要素の順番(新しく要素を足すときに位置を合わせる) */
const SHEET_ORDER = ['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetCalcPr', 'sheetProtection', 'protectedRanges', 'scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'drawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];
function orderIndex(el: El): number {
  let name = el.localName;
  if (name === 'AlternateContent') { // mc:AlternateContent は中身で判断(controls / oleObjects)
    name = desc(el, 'controls').length ? 'controls' : desc(el, 'oleObjects').length ? 'oleObjects' : 'controls';
  }
  const i = SHEET_ORDER.indexOf(name);
  return i < 0 ? SHEET_ORDER.length : i;
}
function insertOrdered(parent: El, child: El) {
  const idx = orderIndex(child);
  for (const c of elementChildren(parent)) if (orderIndex(c) > idx) { parent.insertBefore(child, c); return; }
  parent.appendChild(child);
}

// ---------- パス ----------
function dirOf(p: string) { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
function baseOf(p: string) { return p.slice(p.lastIndexOf('/') + 1); }
function relsPath(part: string) { return `${dirOf(part) ? dirOf(part) + '/' : ''}_rels/${baseOf(part)}.rels`; }
function resolve(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const stack = dirOf(fromPart).split('/').filter(Boolean);
  for (const seg of target.split('/')) { if (seg === '..') stack.pop(); else if (seg !== '.') stack.push(seg); }
  return stack.join('/');
}
function relative(fromPart: string, toPart: string): string {
  const a = dirOf(fromPart).split('/').filter(Boolean), b = toPart.split('/');
  let i = 0; while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}

export interface Rel { id: string; type: string; target: string; mode?: string; }

export class Workbook {
  private files: Map<string, Uint8Array>;
  private order: string[];
  private docs = new Map<string, Document>();
  private dirty = new Set<string>();
  readonly wbPath: string;
  private styleCache = new Map<string, number>();
  private sst: string[] | null = null;
  readonly warnings: string[] = [];

  private constructor(files: Record<string, Uint8Array>) {
    this.files = new Map(Object.entries(files));
    this.order = Object.keys(files);
    const root = this.rels('');
    const off = root.find(r => r.type.endsWith('/officeDocument'));
    if (!off) throw new Error('Excelファイルではありません(officeDocumentがない)');
    this.wbPath = resolve('', off.target);
  }

  static load(bytes: Uint8Array): Workbook { return new Workbook(unzipSync(bytes)); }

  save(): Uint8Array {
    for (const p of this.dirty) this.files.set(p, strToU8(this.serialize(this.docs.get(p)!)));
    const out: Record<string, Uint8Array> = {};
    // [Content_Types].xml を先頭に、元の順番を保つ
    const names = this.order.filter(n => this.files.has(n));
    for (const n of this.files.keys()) if (!names.includes(n)) names.push(n);
    names.sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0));
    for (const n of names) out[n] = this.files.get(n)!;
    return zipSync(out, { level: 6 });
  }

  private serialize(doc: Document): string {
    let s = serializer.serializeToString(doc as any);
    if (!s.startsWith('<?xml')) s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + s;
    return s;
  }

  // ---------- パーツ操作 ----------
  has(path: string) { return this.files.has(path); }
  listParts(): string[] { return [...this.files.keys()]; }
  text(path: string): string { const b = this.files.get(path); if (!b) throw new Error(`パーツがありません: ${path}`); return strFromU8(b); }
  setText(path: string, s: string) { this.docs.delete(path); this.dirty.delete(path); this.files.set(path, strToU8(s)); if (!this.order.includes(path)) this.order.push(path); }
  setBinary(path: string, b: Uint8Array) { this.docs.delete(path); this.dirty.delete(path); this.files.set(path, b); if (!this.order.includes(path)) this.order.push(path); }
  binary(path: string) { return this.files.get(path); }
  doc(path: string): Document {
    let d = this.docs.get(path);
    if (!d) { d = parser.parseFromString(this.text(path), 'text/xml') as unknown as Document; this.docs.set(path, d); }
    return d;
  }
  touch(path: string) { this.dirty.add(path); if (!this.order.includes(path)) this.order.push(path); }
  private newDoc(path: string, xml: string): Document {
    this.files.set(path, strToU8(xml)); if (!this.order.includes(path)) this.order.push(path);
    this.docs.delete(path); const d = this.doc(path); this.touch(path); return d;
  }

  rels(part: string): Rel[] {
    const p = part === '' ? '_rels/.rels' : relsPath(part);
    if (!this.files.has(p)) return [];
    return kids(this.doc(p).documentElement, 'Relationship').map(r => ({ id: r.getAttribute('Id')!, type: r.getAttribute('Type')!, target: r.getAttribute('Target')!, mode: r.getAttribute('TargetMode') || undefined }));
  }
  addRel(part: string, type: string, targetPart: string): string {
    const p = relsPath(part);
    const d = this.files.has(p) ? this.doc(p) : this.newDoc(p, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="${NS_PKG_REL}"></Relationships>`);
    const used = new Set(kids(d.documentElement, 'Relationship').map(r => r.getAttribute('Id')));
    let n = 1; while (used.has(`rId${n}`)) n++;
    const el = d.createElementNS(NS_PKG_REL, 'Relationship');
    el.setAttribute('Id', `rId${n}`); el.setAttribute('Type', type); el.setAttribute('Target', relative(part, targetPart));
    d.documentElement.appendChild(el); this.touch(p);
    return `rId${n}`;
  }
  private addContentType(partName: string, ct: string) {
    const d = this.doc('[Content_Types].xml');
    if (kids(d.documentElement, 'Override').some(o => o.getAttribute('PartName') === '/' + partName)) return;
    const el = d.createElementNS('http://schemas.openxmlformats.org/package/2006/content-types', 'Override');
    el.setAttribute('PartName', '/' + partName); el.setAttribute('ContentType', ct);
    d.documentElement.appendChild(el); this.touch('[Content_Types].xml');
  }
  private ensureDefaultType(ext: string, ct: string) {
    const d = this.doc('[Content_Types].xml');
    if (kids(d.documentElement, 'Default').some(o => (o.getAttribute('Extension') || '').toLowerCase() === ext)) return;
    const el = d.createElementNS('http://schemas.openxmlformats.org/package/2006/content-types', 'Default');
    el.setAttribute('Extension', ext); el.setAttribute('ContentType', ct);
    d.documentElement.insertBefore(el, d.documentElement.firstChild); this.touch('[Content_Types].xml');
  }
  private contentTypeOf(part: string): string | null {
    const d = this.doc('[Content_Types].xml');
    const o = kids(d.documentElement, 'Override').find(x => x.getAttribute('PartName') === '/' + part);
    if (o) return o.getAttribute('ContentType');
    const ext = part.slice(part.lastIndexOf('.') + 1).toLowerCase();
    const df = kids(d.documentElement, 'Default').find(x => (x.getAttribute('Extension') || '').toLowerCase() === ext);
    return df ? df.getAttribute('ContentType') : null;
  }
  private uniquePart(pattern: (n: number) => string): string { let n = 1; while (this.files.has(pattern(n))) n++; return pattern(n); }

  // ---------- シート ----------
  private sheetEls(): El[] { return kids(kid(this.doc(this.wbPath).documentElement, 'sheets')!, 'sheet'); }
  sheetNames(): string[] { return this.sheetEls().map(s => s.getAttribute('name')!); }
  sheetPath(name: string): string {
    const s = this.sheetEls().find(x => x.getAttribute('name') === name);
    if (!s) throw new Error(`シートがありません: ${name}`);
    const rid = s.getAttributeNS(NS_R, 'id') || s.getAttribute('r:id');
    const rel = this.rels(this.wbPath).find(r => r.id === rid)!;
    return resolve(this.wbPath, rel.target);
  }
  sheet(name: string): Sheet { return new Sheet(this, name, this.sheetPath(name)); }

  sharedStrings(): string[] {
    if (this.sst) return this.sst;
    const rel = this.rels(this.wbPath).find(r => r.type.endsWith('/sharedStrings'));
    if (!rel) return (this.sst = []);
    const d = this.doc(resolve(this.wbPath, rel.target));
    this.sst = kids(d.documentElement, 'si').map(si => desc(si, 't').filter(t => !hasAncestor(t, 'rPh')).map(t => t.textContent ?? '').join(''));
    return this.sst;
  }

  // ---------- 定義名(印刷範囲など) ----------
  private definedNamesEl(create: boolean): El | null {
    const d = this.doc(this.wbPath); const wb = d.documentElement;
    let dn = kid(wb, 'definedNames');
    if (!dn && create) {
      dn = d.createElementNS(NS_MAIN, 'definedNames');
      const after = kid(wb, 'sheets')!;
      wb.insertBefore(dn, after.nextSibling);
      this.touch(this.wbPath);
    }
    return dn;
  }
  definedNames(): { name: string; localSheetId: number | null; value: string }[] {
    const dn = this.definedNamesEl(false); if (!dn) return [];
    return kids(dn, 'definedName').map(e => ({ name: e.getAttribute('name')!, localSheetId: e.hasAttribute('localSheetId') ? +e.getAttribute('localSheetId')! : null, value: e.textContent ?? '' }));
  }
  setDefinedName(name: string, sheetName: string | null, value: string) {
    const dn = this.definedNamesEl(true)!;
    const idx = sheetName === null ? null : this.sheetNames().indexOf(sheetName);
    let el = kids(dn, 'definedName').find(e => e.getAttribute('name') === name && (idx === null ? !e.hasAttribute('localSheetId') : e.getAttribute('localSheetId') === String(idx)));
    if (!el) {
      el = dn.ownerDocument!.createElementNS(NS_MAIN, 'definedName');
      el.setAttribute('name', name); if (idx !== null) el.setAttribute('localSheetId', String(idx));
      dn.appendChild(el);
    }
    el.textContent = value; this.touch(this.wbPath);
  }
  setPrintArea(sheetName: string, range: string) {
    const abs = toRange((() => { const r = parseRange(range); return { s: { ...r.s, colAbs: true, rowAbs: true }, e: { ...r.e, colAbs: true, rowAbs: true } }; })());
    this.setDefinedName('_xlnm.Print_Area', sheetName, `${quoteSheet(sheetName)}!${abs}`);
  }
  printArea(sheetName: string): string | null {
    const idx = this.sheetNames().indexOf(sheetName);
    return this.definedNames().find(d => d.name === '_xlnm.Print_Area' && d.localSheetId === idx)?.value ?? null;
  }
  /** 行挿入時: 全シートの数式・定義名のうち、このシートを指す番地をずらす */
  shiftExternalRefs(sheetName: string, at: number, count: number, exceptPath: string) {
    const dn = this.definedNamesEl(false);
    if (dn) { for (const e of kids(dn, 'definedName')) { const v = e.textContent ?? ''; const nv = shiftFormula(v, at, count, sheetName, false); if (nv !== v) { e.textContent = nv; this.touch(this.wbPath); } } }
    for (const nm of this.sheetNames()) {
      const p = this.sheetPath(nm); if (p === exceptPath) continue;
      const text = this.text(p); if (!text.includes('<f')) continue;
      const d = this.doc(p); let changed = false;
      for (const f of desc(d.documentElement, 'f')) { const v = f.textContent ?? ''; const nv = shiftFormula(v, at, count, sheetName, false); if (nv !== v) { f.textContent = nv; changed = true; } }
      if (changed) this.touch(p);
    }
  }

  /**
   * シートを複製する(1-4の階別シート用)。図形・画像・チェックボックス(VML)も複製。
   * after: このシートの後ろに入れる(省略時は複製元の直後)
   */
  cloneSheet(srcName: string, newName: string, after?: string): Sheet {
    if (this.sheetNames().includes(newName)) throw new Error(`同名のシートがあります: ${newName}`);
    if (newName.length > 31 || /[\\/?*[\]:]/.test(newName)) throw new Error(`シート名に使えない: ${newName}`);
    const srcPath = this.sheetPath(srcName);
    const newPath = this.uniquePart(n => `${dirOf(srcPath)}/sheet${n}.xml`);
    const map = new Map<string, string>([[srcPath, newPath]]);
    this.copyPartTree(srcPath, newPath, map);
    // 複製したシートは選択状態にしない
    const nd = this.doc(newPath);
    for (const sv of desc(nd.documentElement, 'sheetView')) sv.removeAttribute('tabSelected');
    this.touch(newPath);

    // workbook.xml へ登録
    const wbd = this.doc(this.wbPath);
    const sheetsEl = kid(wbd.documentElement, 'sheets')!;
    const rid = this.addRel(this.wbPath, REL_SHEET, newPath);
    const maxId = Math.max(0, ...this.sheetEls().map(s => +(s.getAttribute('sheetId') || 0)));
    const el = wbd.createElementNS(NS_MAIN, 'sheet');
    el.setAttribute('name', newName); el.setAttribute('sheetId', String(maxId + 1));
    el.setAttributeNS(NS_R, 'r:id', rid);
    const names = this.sheetNames();
    const afterIdx = names.indexOf(after ?? srcName);
    const els = this.sheetEls();
    const insertPos = afterIdx + 1;
    if (insertPos < els.length) sheetsEl.insertBefore(el, els[insertPos]); else sheetsEl.appendChild(el);
    // localSheetId の付け直し(挿入位置以降は+1)
    const dn = this.definedNamesEl(false);
    if (dn) {
      for (const e of kids(dn, 'definedName')) if (e.hasAttribute('localSheetId')) { const v = +e.getAttribute('localSheetId')!; if (v >= insertPos) e.setAttribute('localSheetId', String(v + 1)); }
      // 複製元のシート固有の定義名(印刷範囲・印刷タイトル)を複製
      const srcIdx = names.indexOf(srcName) >= insertPos ? names.indexOf(srcName) + 1 : names.indexOf(srcName);
      for (const e of kids(dn, 'definedName')) {
        if (e.getAttribute('localSheetId') !== String(srcIdx)) continue;
        const c = e.cloneNode(true) as El;
        c.setAttribute('localSheetId', String(insertPos));
        c.textContent = (e.textContent ?? '').split(quoteSheet(srcName) + '!').join(quoteSheet(newName) + '!');
        dn.appendChild(c);
      }
    }
    // bookViews の activeTab がずれないように
    const wv = desc(wbd.documentElement, 'workbookView')[0];
    if (wv && wv.hasAttribute('activeTab')) { const a = +wv.getAttribute('activeTab')!; if (a >= insertPos) wv.setAttribute('activeTab', String(a + 1)); }
    this.touch(this.wbPath);
    return new Sheet(this, newName, newPath);
  }

  /** パーツとその参照先(図形・VML・コントロール設定・コメント)を再帰的に複製。画像などは共有 */
  private copyPartTree(src: string, dst: string, map: Map<string, string>) {
    this.files.set(dst, this.files.get(src)!.slice()); this.order.push(dst);
    const ct = this.contentTypeOf(src); if (ct && !this.isDefaultType(src)) this.addContentType(dst, ct);
    const srcRels = relsPath(src);
    if (!this.files.has(srcRels)) return;
    const d = parser.parseFromString(this.text(srcRels), 'text/xml') as unknown as Document;
    for (const r of kids(d.documentElement, 'Relationship')) {
      if (r.getAttribute('TargetMode') === 'External') continue;
      const type = r.getAttribute('Type') || '';
      const target = resolve(src, r.getAttribute('Target')!);
      const shared = /\/(image|printerSettings|oleObject|package|hyperlink|activeXControlBinary)$/.test(type);
      if (shared || type === REL_SHEET) continue;
      let nt = map.get(target);
      if (!nt) {
        const m = /^(.*?)(\d*)(\.[^./]+)$/.exec(target)!;
        nt = this.uniquePart(n => `${m[1]}${n}${m[3]}`);
        map.set(target, nt);
        this.copyPartTree(target, nt, map);
      }
      r.setAttribute('Target', relative(dst, nt));
    }
    this.setText(relsPath(dst), serializer.serializeToString(d as any));
  }
  private isDefaultType(part: string): boolean {
    const d = this.doc('[Content_Types].xml');
    return !kids(d.documentElement, 'Override').some(x => x.getAttribute('PartName') === '/' + part);
  }

  // ---------- スタイル ----------
  private stylesPath(): string {
    const rel = this.rels(this.wbPath).find(r => r.type.endsWith('/styles'));
    if (!rel) throw new Error('styles.xml がありません');
    return resolve(this.wbPath, rel.target);
  }
  /**
   * 既存の書式(s番号)を元に、折り返し・文字色・打ち消し線だけ変えた書式を作る(同じ組み合わせは使い回す)
   */
  derivedStyle(s: number, opt: { wrap?: boolean; color?: string; strike?: boolean; diagonal?: boolean }): number {
    const key = `${s}|${opt.wrap ?? ''}|${opt.color ?? ''}|${opt.strike ?? ''}|${opt.diagonal ?? ''}`;
    const hit = this.styleCache.get(key); if (hit !== undefined) return hit;
    const sp = this.stylesPath(); const d = this.doc(sp); const root = d.documentElement;
    const cellXfs = kid(root, 'cellXfs')!;
    const xfs = kids(cellXfs, 'xf');
    const base = (xfs[s] ?? xfs[0]).cloneNode(true) as El;
    if (opt.wrap !== undefined) {
      let al = kid(base, 'alignment');
      if (!al) { al = d.createElementNS(NS_MAIN, 'alignment'); base.insertBefore(al, base.firstChild); }
      al.setAttribute('wrapText', opt.wrap ? '1' : '0'); base.setAttribute('applyAlignment', '1');
    }
    if (opt.color !== undefined || opt.strike !== undefined) {
      const fonts = kid(root, 'fonts')!; const fl = kids(fonts, 'font');
      const f = (fl[+(base.getAttribute('fontId') || 0)] ?? fl[0]).cloneNode(true) as El;
      if (opt.strike !== undefined) {
        for (const x of kids(f, 'strike')) f.removeChild(x);
        if (opt.strike) f.insertBefore(d.createElementNS(NS_MAIN, 'strike'), f.firstChild);
      }
      if (opt.color !== undefined) {
        for (const x of kids(f, 'color')) f.removeChild(x);
        const c = d.createElementNS(NS_MAIN, 'color'); c.setAttribute('rgb', opt.color);
        const sz = kid(f, 'sz'); f.insertBefore(c, sz ? sz.nextSibling : f.firstChild);
      }
      fonts.appendChild(f); fonts.setAttribute('count', String(kids(fonts, 'font').length));
      base.setAttribute('fontId', String(kids(fonts, 'font').length - 1)); base.setAttribute('applyFont', '1');
    }
    if (opt.diagonal !== undefined) {
      const borders = kid(root, 'borders')!; const bl = kids(borders, 'border');
      const b = (bl[+(base.getAttribute('borderId') || 0)] ?? bl[0]).cloneNode(true) as El;
      if (opt.diagonal) {
        b.setAttribute('diagonalUp', '1'); b.removeAttribute('diagonalDown');
        let dg = kid(b, 'diagonal');
        if (!dg) { dg = d.createElementNS(NS_MAIN, 'diagonal'); b.appendChild(dg); }
        dg.setAttribute('style', 'thin');
        if (!kid(dg, 'color')) { const c = d.createElementNS(NS_MAIN, 'color'); c.setAttribute('indexed', '64'); dg.appendChild(c); }
      } else { b.removeAttribute('diagonalUp'); b.removeAttribute('diagonalDown'); }
      borders.appendChild(b); borders.setAttribute('count', String(kids(borders, 'border').length));
      base.setAttribute('borderId', String(kids(borders, 'border').length - 1)); base.setAttribute('applyBorder', '1');
    }
    cellXfs.appendChild(base);
    const n = kids(cellXfs, 'xf').length; cellXfs.setAttribute('count', String(n));
    this.touch(sp); this.styleCache.set(key, n - 1);
    return n - 1;
  }


  /** 書式(s番号)の文字の打ち消し線・色 */
  fontOf(s: number): { strike: boolean; color: string | null } {
    const root = this.doc(this.stylesPath()).documentElement;
    const xf = kids(kid(root, 'cellXfs')!, 'xf')[s] ?? kids(kid(root, 'cellXfs')!, 'xf')[0];
    const f = kids(kid(root, 'fonts')!, 'font')[+(xf.getAttribute('fontId') || 0)];
    const st = f ? kid(f, 'strike') : null;
    const c = f ? kid(f, 'color') : null;
    return { strike: !!st && st.getAttribute('val') !== '0' && st.getAttribute('val') !== 'false', color: c ? c.getAttribute('rgb') : null };
  }


  fontSize(s: number): number {
    const root = this.doc(this.stylesPath()).documentElement;
    const xf = kids(kid(root, 'cellXfs')!, 'xf')[s] ?? kids(kid(root, 'cellXfs')!, 'xf')[0];
    const f = kids(kid(root, 'fonts')!, 'font')[+(xf.getAttribute('fontId') || 0)];
    const sz = f ? kid(f, 'sz') : null;
    return sz ? +(sz.getAttribute('val') || 11) : 11;
  }

  /** シートを削除(使わない建物のシート) */
  deleteSheet(name: string) {
    const names = this.sheetNames(); const idx = names.indexOf(name);
    if (idx < 0) throw new Error(`シートがありません: ${name}`);
    if (names.length === 1) throw new Error('最後のシートは削除できません');
    const path = this.sheetPath(name);
    const wbd = this.doc(this.wbPath);
    const el = this.sheetEls()[idx];
    const rid = el.getAttributeNS(NS_R, 'id') || el.getAttribute('r:id');
    el.parentNode!.removeChild(el);
    const rp = relsPath(this.wbPath); const rd = this.doc(rp);
    for (const r of kids(rd.documentElement, 'Relationship')) if (r.getAttribute('Id') === rid) rd.documentElement.removeChild(r);
    this.touch(rp);
    const dn = this.definedNamesEl(false);
    if (dn) for (const e of kids(dn, 'definedName')) {
      if (!e.hasAttribute('localSheetId')) { if ((e.textContent ?? '').includes(quoteSheet(name) + '!')) e.textContent = '#REF!'; continue; }
      const v = +e.getAttribute('localSheetId')!;
      if (v === idx) dn.removeChild(e); else if (v > idx) e.setAttribute('localSheetId', String(v - 1));
    }
    const wv = desc(wbd.documentElement, 'workbookView')[0];
    if (wv) for (const a of ['activeTab', 'firstSheet']) if (wv.hasAttribute(a)) { const v = +wv.getAttribute(a)!; if (v >= idx && v > 0) wv.setAttribute(a, String(v - 1)); }
    this.touch(this.wbPath);
    // パーツの削除(このシートだけが使うもの)
    const drop = (p: string) => {
      for (const r of this.rels(p)) {
        if (r.mode === 'External') continue;
        const t = resolve(p, r.target);
        if (/\/(image|printerSettings)$/.test(r.type)) continue;
        if (this.files.has(t)) drop(t);
      }
      this.files.delete(p); this.docs.delete(p); this.dirty.delete(p);
      const rr = relsPath(p); this.files.delete(rr); this.docs.delete(rr); this.dirty.delete(rr);
      const ct = this.doc('[Content_Types].xml');
      for (const o of kids(ct.documentElement, 'Override')) if (o.getAttribute('PartName') === '/' + p) ct.documentElement.removeChild(o);
      this.touch('[Content_Types].xml');
    };
    drop(path);
    // calcChain は削除したシートを指すことがあるので消す(Excelが再作成する)
    const cc = this.rels(this.wbPath).find(r => r.type.endsWith('/calcChain'));
    if (cc) {
      const ccp = resolve(this.wbPath, cc.target); this.files.delete(ccp);
      for (const r of kids(rd.documentElement, 'Relationship')) if (r.getAttribute('Id') === cc.id) rd.documentElement.removeChild(r);
      const ct = this.doc('[Content_Types].xml');
      for (const o of kids(ct.documentElement, 'Override')) if (o.getAttribute('PartName') === '/' + ccp) ct.documentElement.removeChild(o);
    }
    this.sst = this.sst; // 共有文字列は変えない
  }

  /** シート名の変更(定義名の参照も直す) */
  renameSheet(oldName: string, newName: string) {
    if (oldName === newName) return;
    if (this.sheetNames().includes(newName)) throw new Error(`同名のシートがあります: ${newName}`);
    const el = this.sheetEls().find(e => e.getAttribute('name') === oldName);
    if (!el) throw new Error(`シートがありません: ${oldName}`);
    el.setAttribute('name', newName);
    const dn = this.definedNamesEl(false);
    if (dn) for (const e of kids(dn, 'definedName')) e.textContent = (e.textContent ?? '').split(quoteSheet(oldName) + '!').join(quoteSheet(newName) + '!');
    this.touch(this.wbPath);
  }

  // ---------- 画像 ----------
  addMedia(bytes: Uint8Array, ext: 'jpeg' | 'png'): string {
    const path = this.uniquePart(n => `xl/media/image${n}.${ext}`);
    this.setBinary(path, bytes);
    this.ensureDefaultType(ext, ext === 'png' ? 'image/png' : 'image/jpeg');
    return path;
  }
  /** シートの描画パーツ(なければ作る) */
  drawingFor(sheetPath: string): string {
    const rel = this.rels(sheetPath).find(r => r.type === REL_DRAWING);
    if (rel) return resolve(sheetPath, rel.target);
    const dp = this.uniquePart(n => `xl/drawings/drawing${n}.xml`);
    this.newDoc(dp, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}"></xdr:wsDr>`);
    this.addContentType(dp, CT_DRAWING);
    const rid = this.addRel(sheetPath, REL_DRAWING, dp);
    const sd = this.doc(sheetPath);
    const el = sd.createElementNS(NS_MAIN, 'drawing'); el.setAttributeNS(NS_R, 'r:id', rid);
    insertOrdered(sd.documentElement, el); this.touch(sheetPath);
    return dp;
  }
  relImage(drawingPath: string, mediaPath: string): string { return this.addRel(drawingPath, REL_IMAGE, mediaPath); }

  /** 他のシートの描画で使っている最大の図形ID */
  nextShapeId(drawingPath: string): number {
    const d = this.doc(drawingPath);
    return Math.max(0, ...desc(d.documentElement, 'cNvPr').map(e => +(e.getAttribute('id') || 0))) + 1;
  }
}

function hasAncestor(el: Node, local: string): boolean { for (let p = el.parentNode; p; p = p.parentNode) if ((p as El).localName === local) return true; return false; }

export type CellValue = string | number | null;

export interface ImageAnchor {
  /** 左上セル(例 "B5") */
  from: string;
  /** 右下セル(この番地のセルの右下端まで)。省略時は sizePx を使う */
  to?: string;
  /** from セル内のずれ(px) */
  offsetPx?: [number, number];
  /** 大きさ(px)。to がないとき必須 */
  sizePx?: [number, number];
}

export class Sheet {
  constructor(readonly wb: Workbook, readonly name: string, readonly path: string) { }
  private get d() { return this.wb.doc(this.path); }
  private get root() { return this.d.documentElement; }
  private sheetData(): El { return kid(this.root, 'sheetData')!; }
  private touch() { this.wb.touch(this.path); }

  private rowEl(r: number, create: boolean): El | null {
    const sd = this.sheetData();
    for (const row of kids(sd, 'row')) {
      const n = +row.getAttribute('r')!;
      if (n === r) return row;
      if (n > r) { if (!create) return null; const el = this.d.createElementNS(NS_MAIN, 'row'); el.setAttribute('r', String(r)); sd.insertBefore(el, row); return el; }
    }
    if (!create) return null;
    const el = this.d.createElementNS(NS_MAIN, 'row'); el.setAttribute('r', String(r)); sd.appendChild(el); return el;
  }
  private cellEl(ref: string, create: boolean): El | null {
    const { col, row } = parseRef(ref);
    const rowEl = this.rowEl(row, create); if (!rowEl) return null;
    const want = numToCol(col) + row;
    for (const c of kids(rowEl, 'c')) {
      const cr = c.getAttribute('r'); const cc = cr ? colToNum(cr.replace(/\d+/g, '')) : 0;
      if (cr === want) return c;
      if (cc > col) {
        if (!create) return null;
        const el = this.d.createElementNS(NS_MAIN, 'c'); el.setAttribute('r', want);
        const s = this.defaultStyleFor(rowEl, col); if (s) el.setAttribute('s', s);
        rowEl.insertBefore(el, c); return el;
      }
    }
    if (!create) return null;
    const el = this.d.createElementNS(NS_MAIN, 'c'); el.setAttribute('r', want);
    const s = this.defaultStyleFor(rowEl, col); if (s) el.setAttribute('s', s);
    rowEl.appendChild(el); return el;
  }
  private defaultStyleFor(rowEl: El, col: number): string | null {
    if (rowEl.getAttribute('customFormat') === '1' && rowEl.getAttribute('s')) return rowEl.getAttribute('s');
    const cols = kid(this.root, 'cols');
    if (cols) for (const c of kids(cols, 'col')) if (+c.getAttribute('min')! <= col && col <= +c.getAttribute('max')! && c.getAttribute('style')) return c.getAttribute('style');
    return null;
  }

  getValue(ref: string): CellValue {
    const c = this.cellEl(ref, false); if (!c) return null;
    const t = c.getAttribute('t');
    if (t === 'inlineStr') return desc(c, 't').map(x => x.textContent ?? '').join('');
    const v = kid(c, 'v'); if (!v) return null;
    const txt = v.textContent ?? '';
    if (t === 's') return this.wb.sharedStrings()[+txt] ?? '';
    if (t === 'str' || t === 'e') return txt;
    if (t === 'b') return txt === '1' ? 1 : 0;
    return txt === '' ? null : Number(txt);
  }
  getStyle(ref: string): number { const c = this.cellEl(ref, false); return c ? +(c.getAttribute('s') || 0) : 0; }
  setStyle(ref: string, s: number) { const c = this.cellEl(ref, true)!; c.setAttribute('s', String(s)); this.touch(); }

  /** 値を書く。書式(s)は様式のものを残す。数式は消す */
  setValue(ref: string, value: CellValue) {
    const c = this.cellEl(ref, true)!;
    for (const ch of elementChildren(c)) c.removeChild(ch);
    c.removeAttribute('t');
    if (value === null || value === '') { this.touch(); return; }
    if (typeof value === 'number') {
      const v = this.d.createElementNS(NS_MAIN, 'v'); v.textContent = String(value); c.appendChild(v);
    } else {
      c.setAttribute('t', 'inlineStr');
      const is = this.d.createElementNS(NS_MAIN, 'is'); const t = this.d.createElementNS(NS_MAIN, 't');
      const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
      if (/^\s|\s$|\n/.test(clean)) t.setAttribute('xml:space', 'preserve');
      t.textContent = clean; is.appendChild(t); c.appendChild(is);
    }
    this.touch();
  }
  /** 書式を派生させて設定(折り返し・赤字・打ち消し線・斜線) */
  styleCell(ref: string, opt: { wrap?: boolean; color?: string; strike?: boolean; diagonal?: boolean }) {
    this.setStyle(ref, this.wb.derivedStyle(this.getStyle(ref), opt));
  }

  setRowHeight(row: number, pt: number | null) {
    const r = this.rowEl(row, true)!;
    if (pt === null) { r.removeAttribute('ht'); r.removeAttribute('customHeight'); }
    else { r.setAttribute('ht', String(pt)); r.setAttribute('customHeight', '1'); }
    this.touch();
  }
  rowHeight(row: number): number | null { const r = this.rowEl(row, false); return r && r.getAttribute('ht') ? +r.getAttribute('ht')! : null; }
  defaultRowHeight(): number { const f = kid(this.root, 'sheetFormatPr'); return f && f.getAttribute('defaultRowHeight') ? +f.getAttribute('defaultRowHeight')! : 15; }


  /** 列幅(文字数単位)。指定がなければ既定幅 */
  colWidth(col: number): number {
    const cols = kid(this.root, 'cols');
    if (cols) for (const c of kids(cols, 'col')) {
      if (+c.getAttribute('min')! <= col && col <= +c.getAttribute('max')!) {
        if (c.getAttribute('hidden') === '1') return 0;
        if (c.getAttribute('width')) return +c.getAttribute('width')!;
      }
    }
    const f = kid(this.root, 'sheetFormatPr');
    return f && f.getAttribute('defaultColWidth') ? +f.getAttribute('defaultColWidth')! : 8.43;
  }
  /** データがある最後の行 */
  maxRow(): number { const rs = kids(this.sheetData(), 'row'); return rs.length ? +rs[rs.length - 1].getAttribute('r')! : 0; }
  /** 行が非表示か */
  rowHidden(row: number): boolean { const r = this.rowEl(row, false); return !!r && (r.getAttribute('hidden') === '1' || r.getAttribute('ht') === '0'); }
  /** 印刷上の行の高さ(pt) */
  effectiveRowHeight(row: number): number { if (this.rowHidden(row)) return 0; return this.rowHeight(row) ?? this.defaultRowHeight(); }
  /** このセルを含む結合範囲(なければ null) */
  mergeAt(ref: string): string | null {
    const c = parseRef(ref);
    for (const m of this.merges()) { const r = parseRange(m); if (c.row >= r.s.row && c.row <= r.e.row && c.col >= r.s.col && c.col <= r.e.col) return m; }
    return null;
  }
  fontSizeOf(ref: string): number { return this.wb.fontSize(this.getStyle(ref)); }

  // ----- 結合 -----
  merges(): string[] { const m = kid(this.root, 'mergeCells'); return m ? kids(m, 'mergeCell').map(e => e.getAttribute('ref')!) : []; }
  merge(range: string) {
    let m = kid(this.root, 'mergeCells');
    if (!m) { m = this.d.createElementNS(NS_MAIN, 'mergeCells'); insertOrdered(this.root, m); }
    const r = parseRange(range);
    for (const e of kids(m, 'mergeCell')) {
      const o = parseRange(e.getAttribute('ref')!);
      if (!(o.e.row < r.s.row || o.s.row > r.e.row || o.e.col < r.s.col || o.s.col > r.e.col)) throw new Error(`結合範囲が重なっています: ${range} と ${e.getAttribute('ref')}`);
    }
    const el = this.d.createElementNS(NS_MAIN, 'mergeCell'); el.setAttribute('ref', toRange(r)); m.appendChild(el);
    m.setAttribute('count', String(kids(m, 'mergeCell').length)); this.touch();
  }
  /** 範囲内にかかる結合を解除 */
  unmergeWithin(range: string) {
    const m = kid(this.root, 'mergeCells'); if (!m) return;
    const r = parseRange(range);
    for (const e of kids(m, 'mergeCell')) {
      const o = parseRange(e.getAttribute('ref')!);
      if (o.s.row >= r.s.row && o.e.row <= r.e.row && o.s.col >= r.s.col && o.e.col <= r.e.col) m.removeChild(e);
    }
    m.setAttribute('count', String(kids(m, 'mergeCell').length));
    if (!kids(m, 'mergeCell').length) this.root.removeChild(m);
    this.touch();
  }

  // ----- 改ページ -----
  setRowBreaks(rows: number[]) {
    let rb = kid(this.root, 'rowBreaks');
    if (rb) this.root.removeChild(rb);
    if (!rows.length) { this.touch(); return; }
    rb = this.d.createElementNS(NS_MAIN, 'rowBreaks');
    const uniq = [...new Set(rows)].sort((a, b) => a - b);
    rb.setAttribute('count', String(uniq.length)); rb.setAttribute('manualBreakCount', String(uniq.length));
    for (const r of uniq) { const b = this.d.createElementNS(NS_MAIN, 'brk'); b.setAttribute('id', String(r)); b.setAttribute('max', '16383'); b.setAttribute('man', '1'); rb.appendChild(b); }
    insertOrdered(this.root, rb); this.touch();
  }
  rowBreaks(): number[] { const rb = kid(this.root, 'rowBreaks'); return rb ? kids(rb, 'brk').map(b => +b.getAttribute('id')!) : []; }

  /** 行範囲の内容(値・数式)を消す。書式・結合は残す */
  clearValues(range: string) {
    const r = parseRange(range);
    for (const row of kids(this.sheetData(), 'row')) {
      const n = +row.getAttribute('r')!; if (n < r.s.row || n > r.e.row) continue;
      for (const c of kids(row, 'c')) {
        const col = colToNum(c.getAttribute('r')!.replace(/\d+/g, ''));
        if (col < r.s.col || col > r.e.col) continue;
        for (const ch of elementChildren(c)) c.removeChild(ch);
        c.removeAttribute('t');
      }
    }
    this.touch();
  }

  /**
   * 行の挿入(count>0)・削除(count<0)。row 行目の前に挿入 / row 行目から削除。
   * セル・結合・入力規則・条件付き書式・リンク・改ページ・数式・定義名・図形・VML(チェックボックス)・コントロールの位置をずらす。
   * copyStyleFrom: 挿入した行に書式と行の高さを写す元の行
   */
  shiftRows(at: number, count: number, copyStyleFrom?: number) {
    if (!count) return;
    const sd = this.sheetData();
    // 1. セル
    const template = copyStyleFrom ? this.rowEl(copyStyleFrom, false)?.cloneNode(true) as El | undefined : undefined;
    for (const row of kids(sd, 'row')) {
      const r = +row.getAttribute('r')!;
      const nr = shiftRow(r, at, count);
      if (nr === null) { sd.removeChild(row); continue; }
      if (nr !== r) {
        row.setAttribute('r', String(nr));
        for (const c of kids(row, 'c')) { const ref = parseRef(c.getAttribute('r')!); c.setAttribute('r', toRef({ col: ref.col, row: nr })); }
      }
    }
    for (const f of desc(sd, 'f')) {
      const v = f.textContent ?? ''; const nv = shiftFormula(v, at, count, this.name, true); if (nv !== v) f.textContent = nv;
      if (f.getAttribute('ref')) { const nr = shiftRange(parseRange(f.getAttribute('ref')!), at, count); if (nr) f.setAttribute('ref', toRange(nr)); }
    }
    if (count > 0 && template) {
      const anchor = kids(sd, 'row').find(rw => +rw.getAttribute('r')! >= at + count) ?? null;
      for (let i = 0; i < count; i++) {
        const nr = at + i; const el = template.cloneNode(true) as El; el.setAttribute('r', String(nr));
        el.removeAttribute('spans');
        for (const c of kids(el, 'c')) { const ref = parseRef(c.getAttribute('r')!); c.setAttribute('r', toRef({ col: ref.col, row: nr })); for (const ch of elementChildren(c)) c.removeChild(ch); c.removeAttribute('t'); }
        sd.insertBefore(el, anchor);
      }
    }
    // 2. 結合
    const mc = kid(this.root, 'mergeCells');
    if (mc) {
      for (const e of kids(mc, 'mergeCell')) { const nr = shiftRange(parseRange(e.getAttribute('ref')!), at, count); if (nr && toRange(nr).includes(':')) e.setAttribute('ref', toRange(nr)); else mc.removeChild(e); }
      mc.setAttribute('count', String(kids(mc, 'mergeCell').length));
    }
    // 3. sqref / ref を持つ要素
    for (const local of ['conditionalFormatting', 'dataValidation', 'selection', 'protectedRange', 'ignoredError']) {
      for (const e of desc(this.root, local)) {
        const sq = e.getAttribute('sqref'); if (sq) { const ns = shiftSqref(sq, at, count); if (ns) e.setAttribute('sqref', ns); else e.parentNode!.removeChild(e); }
        if (local === 'selection' && e.getAttribute('activeCell')) { const c = parseRef(e.getAttribute('activeCell')!); const nr = shiftRow(c.row, at, count); if (nr) e.setAttribute('activeCell', toRef({ col: c.col, row: nr })); }
      }
    }
    for (const e of desc(this.root, 'sqref')) { const ns = shiftSqref(e.textContent ?? '', at, count); e.textContent = ns; } // x14 拡張の入力規則
    for (const e of desc(this.root, 'hyperlink')) { const nr = shiftRange(parseRange(e.getAttribute('ref')!), at, count); if (nr) e.setAttribute('ref', toRange(nr)); else e.parentNode!.removeChild(e); }
    const dim = kid(this.root, 'dimension'); if (dim) { const nr = shiftRange(parseRange(dim.getAttribute('ref')!), at, count); if (nr) dim.setAttribute('ref', toRange(nr)); }
    for (const e of desc(this.root, 'formula').concat(desc(this.root, 'formula1'), desc(this.root, 'formula2'))) { const v = e.textContent ?? ''; const nv = shiftFormula(v, at, count, this.name, true); if (nv !== v) e.textContent = nv; }
    for (const e of desc(this.root, 'f')) if (hasAncestor(e, 'extLst')) { const v = e.textContent ?? ''; const nv = shiftFormula(v, at, count, this.name, true); if (nv !== v) e.textContent = nv; }
    // 4. 改ページ
    const rb = kid(this.root, 'rowBreaks');
    if (rb) { for (const b of kids(rb, 'brk')) { const nr = shiftRow(+b.getAttribute('id')!, at, count); if (nr === null) rb.removeChild(b); else b.setAttribute('id', String(nr)); } }
    // 5. コントロール(チェックボックス等)の位置: シート内の anchor from/to
    shiftAnchors(this.root, at, count);
    this.touch();
    // 6. 図形・画像・VML・コントロール設定
    for (const rel of this.wb.rels(this.path)) {
      if (rel.mode === 'External') continue;
      const p = resolve(this.path, rel.target);
      if (!this.wb.has(p)) continue;
      if (rel.type === REL_DRAWING) { const dd = this.wb.doc(p); if (shiftAnchors(dd.documentElement, at, count)) this.wb.touch(p); }
      else if (rel.type.endsWith('/vmlDrawing')) { const t = this.wb.text(p); const nt = shiftVml(t, at, count); if (nt !== t) this.wb.setText(p, nt); }
      else if (rel.type.endsWith('/ctrlProp')) {
        const dd = this.wb.doc(p); const e = dd.documentElement; let ch = false;
        for (const a of ['fmlaLink', 'fmlaRange', 'fmlaTxbx', 'fmlaGroup']) { const v = e.getAttribute(a); if (v) { const nv = shiftFormula(v, at, count, this.name, true); if (nv !== v) { e.setAttribute(a, nv); ch = true; } } }
        if (ch) this.wb.touch(p);
      }
      else if (rel.type.endsWith('/comments')) {
        const dd = this.wb.doc(p); let ch = false;
        for (const c of desc(dd.documentElement, 'comment')) { const nr = shiftRange(parseRange(c.getAttribute('ref')!), at, count); if (nr) { c.setAttribute('ref', toRange(nr)); ch = true; } }
        if (ch) this.wb.touch(p);
      }
    }
    // 7. 定義名・他シートの数式
    this.wb.shiftExternalRefs(this.name, at, count, this.path);
  }

  // ----- 図形の確認(標準外の図形の警告用) -----
  /** このシートの図形の一覧(種類・名前・左上と右下のセル番地、0始まりを1始まりに直したもの) */
  shapes(): { kind: string; name: string; from: string; to: string | null }[] {
    const rel = this.wb.rels(this.path).find(r => r.type === REL_DRAWING); if (!rel) return [];
    const d = this.wb.doc(resolve(this.path, rel.target));
    const out: { kind: string; name: string; from: string; to: string | null }[] = [];
    for (const a of elementChildren(d.documentElement)) {
      const from = kid(a, 'from'), to = kid(a, 'to');
      const obj = elementChildren(a).find(e => ['sp', 'pic', 'cxnSp', 'grpSp', 'graphicFrame'].includes(e.localName));
      const name = obj ? desc(obj, 'cNvPr')[0]?.getAttribute('name') ?? '' : '';
      const cell = (x: El | null) => x ? numToCol(+kid(x, 'col')!.textContent! + 1) + (+kid(x, 'row')!.textContent! + 1) : null;
      out.push({ kind: obj?.localName ?? a.localName, name, from: cell(from) ?? '', to: cell(to) });
    }
    return out;
  }


  /** 描画の anchor 一覧(0始まりの列・行)。種類: cxnSp(線)/sp/pic など */
  anchors(): { el: Element; kind: string; name: string; from: [number, number]; to: [number, number] | null }[] {
    const rel = this.wb.rels(this.path).find(r => r.type === REL_DRAWING); if (!rel) return [];
    const d = this.wb.doc(resolve(this.path, rel.target));
    return elementChildren(d.documentElement).map(a => {
      const f = kid(a, 'from'), t = kid(a, 'to');
      const obj = elementChildren(a).find(e => ['sp', 'pic', 'cxnSp', 'grpSp', 'graphicFrame'].includes(e.localName));
      const pos = (x: El | null): [number, number] | null => x ? [+(kid(x, 'col')!.textContent ?? 0), +(kid(x, 'row')!.textContent ?? 0)] : null;
      return { el: a, kind: obj?.localName ?? a.localName, name: obj ? desc(obj, 'cNvPr')[0]?.getAttribute('name') ?? '' : '', from: pos(f) ?? [0, 0], to: pos(t) };
    });
  }
  removeAnchor(el: Element) {
    const rel = this.wb.rels(this.path).find(r => r.type === REL_DRAWING)!;
    el.parentNode!.removeChild(el); this.wb.touch(resolve(this.path, rel.target));
  }
  /**
   * 直線を引く(0始まりの列・行の格子点から格子点へ)。prototype があればその線の書式を写す
   */
  addLine(from: [number, number], to: [number, number], prototype?: Element, name = '直線コネクタ') {
    const dp = this.wb.drawingFor(this.path); const d = this.wb.doc(dp);
    const id = this.wb.nextShapeId(dp);
    let anc: El;
    if (prototype) {
      anc = prototype.cloneNode(true) as El;
      // 他ブックから来た要素でも使えるように取り込み
      anc = d.importNode(anc, true) as El;
      for (const e of desc(anc, 'creationId')) e.parentNode!.removeChild(e);
      for (const ext of desc(anc, 'extLst')) if (!elementChildren(ext).length) ext.parentNode!.removeChild(ext);
    } else {
      const x = parser.parseFromString(`<xdr:twoCellAnchor xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}"><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:cxnSp macro=""><xdr:nvCxnSpPr><xdr:cNvPr id="0" name=""/><xdr:cNvCxnSpPr/></xdr:nvCxnSpPr><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom></xdr:spPr><xdr:style><a:lnRef idx="1"><a:schemeClr val="dk1"/></a:lnRef><a:fillRef idx="0"><a:schemeClr val="dk1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="dk1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="tx1"/></a:fontRef></xdr:style></xdr:cxnSp><xdr:clientData/></xdr:twoCellAnchor>`, 'text/xml').documentElement as unknown as El;
      anc = d.importNode(x, true) as El;
    }
    const setPos = (tag: string, col: number, row: number) => {
      const p = kid(anc, tag)!;
      kid(p, 'col')!.textContent = String(col); kid(p, 'colOff')!.textContent = '0';
      kid(p, 'row')!.textContent = String(row); kid(p, 'rowOff')!.textContent = '0';
    };
    setPos('from', from[0], from[1]); setPos('to', to[0], to[1]);
    const nv = desc(anc, 'cNvPr')[0]; nv.setAttribute('id', String(id)); nv.setAttribute('name', `${name} ${id}`);
    d.documentElement.appendChild(anc); this.wb.touch(dp);
  }


  /**
   * 図形の絶対位置(a:xfrm)を、セルの位置(anchor)と現在の行の高さ・列幅から計算し直す。
   * Excelはanchorを使うが、LibreOffice等はxfrmを使うため、行の高さを変えたら合わせておく。
   */
  refreshShapePositions() {
    const rel = this.wb.rels(this.path).find(r => r.type === REL_DRAWING); if (!rel) return;
    const dp = resolve(this.path, rel.target); const d = this.wb.doc(dp);
    const colPx = (c: number) => { const w = this.colWidth(c); return w <= 0 ? 0 : Math.floor(7 * w + 0.49); };
    const colEmu: number[] = [0]; const rowEmu: number[] = [0];
    const colAt = (c0: number) => { while (colEmu.length <= c0) colEmu.push(colEmu[colEmu.length - 1] + colPx(colEmu.length) * EMU_PER_PX); return colEmu[c0]; };
    const rowAt = (r0: number) => { while (rowEmu.length <= r0) rowEmu.push(rowEmu[rowEmu.length - 1] + Math.round(this.effectiveRowHeight(rowEmu.length) * 12700)); return rowEmu[r0]; };
    const posOf = (x: El) => [colAt(+kid(x, 'col')!.textContent!) + +(kid(x, 'colOff')!.textContent || 0), rowAt(+kid(x, 'row')!.textContent!) + +(kid(x, 'rowOff')!.textContent || 0)];
    let changed = false;
    for (const a of elementChildren(d.documentElement)) {
      if (a.localName !== 'twoCellAnchor') continue;
      const f = kid(a, 'from'), t = kid(a, 'to'); if (!f || !t) continue;
      const obj = elementChildren(a).find(e => ['sp', 'cxnSp', 'pic'].includes(e.localName)); if (!obj) continue;
      const xfrm = desc(obj, 'xfrm').find(x => (x.parentNode as El).localName === 'spPr'); if (!xfrm) continue;
      const [x1, y1] = posOf(f), [x2, y2] = posOf(t);
      const off = kid(xfrm, 'off'), ext = kid(xfrm, 'ext'); if (!off || !ext) continue;
      off.setAttribute('x', String(Math.min(x1, x2))); off.setAttribute('y', String(Math.min(y1, y2)));
      ext.setAttribute('cx', String(Math.abs(x2 - x1))); ext.setAttribute('cy', String(Math.abs(y2 - y1)));
      changed = true;
    }
    if (changed) this.wb.touch(dp);
  }

  /** 画像(JPEG/PNG)を貼る。twoCellAnchor(セルと一緒に移動・サイズ変更) */
  addImage(bytes: Uint8Array, ext: 'jpeg' | 'png', anchor: ImageAnchor, name = 'Picture'): void {
    const media = this.wb.addMedia(bytes, ext);
    const dp = this.wb.drawingFor(this.path);
    const rid = this.wb.relImage(dp, media);
    const d = this.wb.doc(dp); const root = d.documentElement;
    const id = this.wb.nextShapeId(dp);
    const f = parseRef(anchor.from); const off = anchor.offsetPx ?? [0, 0];
    const X = (t: string) => d.createElementNS(NS_XDR, `xdr:${t}`);
    const A = (t: string) => d.createElementNS(NS_A, `a:${t}`);
    const pos = (tag: string, col: number, colOff: number, row: number, rowOff: number) => {
      const e = X(tag);
      const c = X('col'); c.textContent = String(col); const co = X('colOff'); co.textContent = String(colOff);
      const r = X('row'); r.textContent = String(row); const ro = X('rowOff'); ro.textContent = String(rowOff);
      e.appendChild(c); e.appendChild(co); e.appendChild(r); e.appendChild(ro); return e;
    };
    let anc: El;
    if (anchor.to) {
      const t = parseRef(anchor.to);
      anc = X('twoCellAnchor'); anc.setAttribute('editAs', 'oneCell');
      anc.appendChild(pos('from', f.col - 1, Math.round(off[0] * EMU_PER_PX), f.row - 1, Math.round(off[1] * EMU_PER_PX)));
      anc.appendChild(pos('to', t.col, 0, t.row, 0));
    } else {
      if (!anchor.sizePx) throw new Error('画像の大きさ(sizePx)か右下セル(to)が必要です');
      anc = X('oneCellAnchor');
      anc.appendChild(pos('from', f.col - 1, Math.round(off[0] * EMU_PER_PX), f.row - 1, Math.round(off[1] * EMU_PER_PX)));
      const ext_ = X('ext'); ext_.setAttribute('cx', String(Math.round(anchor.sizePx[0] * EMU_PER_PX))); ext_.setAttribute('cy', String(Math.round(anchor.sizePx[1] * EMU_PER_PX)));
      anc.appendChild(ext_);
    }
    const pic = X('pic');
    const nv = X('nvPicPr'); const cNvPr = X('cNvPr'); cNvPr.setAttribute('id', String(id)); cNvPr.setAttribute('name', `${name} ${id}`);
    const cNvPicPr = X('cNvPicPr'); const locks = A('picLocks'); locks.setAttribute('noChangeAspect', '1'); cNvPicPr.appendChild(locks);
    nv.appendChild(cNvPr); nv.appendChild(cNvPicPr);
    const bf = X('blipFill'); const blip = A('blip'); blip.setAttributeNS(NS_R, 'r:embed', rid); blip.setAttribute('cstate', 'print');
    const st = A('stretch'); st.appendChild(A('fillRect')); bf.appendChild(blip); bf.appendChild(st);
    const sp = X('spPr'); const xf = A('xfrm'); const o = A('off'); o.setAttribute('x', '0'); o.setAttribute('y', '0');
    const ex = A('ext'); ex.setAttribute('cx', String(Math.round((anchor.sizePx?.[0] ?? 100) * EMU_PER_PX))); ex.setAttribute('cy', String(Math.round((anchor.sizePx?.[1] ?? 100) * EMU_PER_PX)));
    xf.appendChild(o); xf.appendChild(ex); const geom = A('prstGeom'); geom.setAttribute('prst', 'rect'); geom.appendChild(A('avLst'));
    sp.appendChild(xf); sp.appendChild(geom);
    pic.appendChild(nv); pic.appendChild(bf); pic.appendChild(sp);
    anc.appendChild(pic); anc.appendChild(X('clientData'));
    root.appendChild(anc); this.wb.touch(dp);
  }
}

/** DrawingML / コントロールの anchor の from/to の行(0始まり)をずらす */
function shiftAnchors(root: El, at: number, count: number): boolean {
  let changed = false;
  for (const local of ['from', 'to']) {
    for (const e of desc(root, local)) {
      const rowEl = kid(e, 'row'); if (!rowEl) continue;
      const r0 = +(rowEl.textContent ?? '0');
      const r1 = r0 + 1;
      let nr = shiftRow(r1, at, count);
      if (nr === null) nr = at; // 削除された範囲 → 削除位置へ寄せる
      if (nr !== r1) { rowEl.textContent = String(nr - 1); changed = true; }
    }
  }
  return changed;
}

/** VML(フォームのチェックボックス・コメント)の位置をずらす。VMLは厳密なXMLでないことがあるので文字列で処理 */
export function shiftVml(text: string, at: number, count: number): string {
  const sh = (r0: number) => { const n = shiftRow(r0 + 1, at, count); return (n === null ? at : n) - 1; };
  return text
    .replace(/(<x:Anchor>)([^<]*)(<\/x:Anchor>)/g, (_, a, body: string, b) => {
      const v = body.split(',').map(s => s.trim());
      if (v.length !== 8) return a + body + b;
      v[2] = String(sh(+v[2])); v[6] = String(sh(+v[6]));
      return a + '\n    ' + v.join(', ') + b;
    })
    .replace(/(<x:Row>)(\d+)(<\/x:Row>)/g, (_, a, r, b) => a + sh(+r) + b);
}
