// 様式Excelを「壊さずに」書き換えるエンジン
// - ZIP内のファイルは、変更したものだけを書き直し、それ以外はバイト単位でそのまま残す
//   (チェックボックス・斜線の図形・入力規則の拡張・印刷設定などを失わないため)
// - openpyxl等で開いて保存し直す方式は使わない(確定事項)

import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { colToNum, numToCol, parseRef, parseRange, quoteSheet, shiftFormula, shiftRange, shiftRow, shiftSqref, toRange, toRef, translateFormula } from './ref';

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
  /** シートごとの 行番号→row要素 の索引(行を挿入・削除したら作り直す) */
  rowIndex = new Map<string, Map<number, Element>>();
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
    const out: Record<string, Uint8Array | [Uint8Array, { level: 0 | 6 }]> = {};
    // [Content_Types].xml を先頭に、元の順番を保つ
    const names = this.order.filter(n => this.files.has(n));
    for (const n of this.files.keys()) if (!names.includes(n)) names.push(n);
    names.sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0));
    // 写真など圧縮済みのものは圧縮し直さない(時間がかかるだけで小さくならない)
    for (const n of names) out[n] = /\.(jpe?g|png|gif|wdp|emf|wmf|bin)$/i.test(n) ? [this.files.get(n)!, { level: 0 }] : this.files.get(n)!;
    return zipSync(out as any, { level: 6 });
  }

  private serialize(doc: Document): string {
    let s = serializer.serializeToString(doc as any);
    if (!s.startsWith('<?xml')) s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' + s;
    return s;
  }

  // ---------- パーツ操作 ----------
  has(path: string) { return this.files.has(path); }
  listParts(): string[] { return [...this.files.keys()]; }
  /** 編集中(DOM)の内容をファイルの中身に反映 */
  private flush(path: string) { if (this.dirty.has(path) && this.docs.has(path)) { this.files.set(path, strToU8(this.serialize(this.docs.get(path)!))); this.dirty.delete(path); } }
  text(path: string): string { this.flush(path); const b = this.files.get(path); if (!b) throw new Error(`パーツがありません: ${path}`); return strFromU8(b); }
  setText(path: string, s: string) { this.docs.delete(path); this.dirty.delete(path); this.files.set(path, strToU8(s)); if (!this.order.includes(path)) this.order.push(path); }
  setBinary(path: string, b: Uint8Array) { this.docs.delete(path); this.dirty.delete(path); this.files.set(path, b); if (!this.order.includes(path)) this.order.push(path); }
  binary(path: string) { this.flush(path); return this.files.get(path); }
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
    this.flush(src); this.flush(relsPath(src));
    this.files.set(dst, this.files.get(src)!.slice()); this.order.push(dst);
    const ct = this.contentTypeOf(src); if (ct && !this.isDefaultType(src)) this.addContentType(dst, ct);
    const srcRels = relsPath(src);
    if (!this.files.has(srcRels)) return;
    const d = parser.parseFromString(this.text(srcRels), 'text/xml') as unknown as Document;
    for (const r of kids(d.documentElement, 'Relationship')) {
      if (r.getAttribute('TargetMode') === 'External') continue;
      const type = r.getAttribute('Type') || '';
      const target = resolve(src, r.getAttribute('Target')!);
      if (!this.files.has(target)) continue; // 壊れた参照(NULL など)は写さない
      const shared = /\/(image|hdphoto|printerSettings|oleObject|package|hyperlink|activeXControlBinary)$/.test(type);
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
    // パーツの削除(このシートだけが使うもの。画像は他と共有のことがあるので後で removeOrphanParts)
    const toRemove: string[] = []; const seen = new Set<string>();
    const collect = (p: string) => {
      if (seen.has(p)) return; seen.add(p); toRemove.push(p);
      for (const r of this.rels(p)) {
        if (r.mode === 'External') continue;
        const t = resolve(p, r.target);
        if (/\/(image|hdphoto|printerSettings)$/.test(r.type)) continue;
        if (this.files.has(t)) collect(t);
      }
    };
    collect(path);
    this.removeParts(toRemove);
    this.rowIndex.delete(path);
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


  // ---------- パーツの追加・削除(まとめて扱う) ----------
  addOverride(partName: string, ct: string) { this.addContentType(partName, ct); }
  /** パーツを消す(関係ファイルとContent Typesの登録も) */
  removePart(p: string) { this.removeParts([p]); }
  /** まとめて消す(Content Typesは1回だけ見る) */
  removeParts(list: string[]) {
    if (!list.length) return;
    const set = new Set<string>();
    for (const p of list) {
      for (const q of [p, relsPath(p)]) { this.files.delete(q); this.docs.delete(q); this.dirty.delete(q); }
      set.add('/' + p);
    }
    const ct = this.doc('[Content_Types].xml'); let ch = false;
    for (const o of kids(ct.documentElement, 'Override')) if (set.has(o.getAttribute('PartName')!)) { ct.documentElement.removeChild(o); ch = true; }
    if (ch) this.touch('[Content_Types].xml');
  }
  /** 関係(rels)をまとめて追加。返り値はIdの配列 */
  addRels(part: string, entries: { type: string; target: string }[]): string[] {
    const p = relsPath(part);
    const d = this.files.has(p) ? this.doc(p) : this.newDoc(p, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="${NS_PKG_REL}"></Relationships>`);
    const used = new Set(kids(d.documentElement, 'Relationship').map(r => r.getAttribute('Id')));
    let n = 1; const ids: string[] = [];
    for (const e of entries) {
      while (used.has(`rId${n}`)) n++;
      const id = `rId${n}`; used.add(id); ids.push(id);
      const el = d.createElementNS(NS_PKG_REL, 'Relationship');
      el.setAttribute('Id', id); el.setAttribute('Type', e.type); el.setAttribute('Target', relative(part, e.target));
      d.documentElement.appendChild(el);
    }
    this.touch(p);
    return ids;
  }
  /** 条件に合う関係を消し、消した関係の参照先パスを返す */
  removeRels(part: string, pred: (r: Rel) => boolean): string[] {
    const p = relsPath(part); if (!this.files.has(p)) return [];
    const d = this.doc(p); const out: string[] = [];
    for (const e of kids(d.documentElement, 'Relationship')) {
      const r = { id: e.getAttribute('Id')!, type: e.getAttribute('Type')!, target: e.getAttribute('Target')!, mode: e.getAttribute('TargetMode') || undefined };
      if (pred(r)) { d.documentElement.removeChild(e); out.push(resolve(part, r.target)); }
    }
    if (out.length) this.touch(p);
    return out;
  }
  resolvePath(from: string, target: string) { return resolve(from, target); }
  /** XMLの中で使われていない関係(r:id/r:embed など)を消す */
  pruneUnusedRels(part: string) {
    const p = relsPath(part); if (!this.files.has(p)) return;
    const d = this.doc(part); const usedIds = new Set<string>();
    const all = d.documentElement.getElementsByTagName('*');
    for (let i = 0; i < all.length; i++) { const e = all[i] as El; for (let k = 0; k < e.attributes.length; k++) { const a = e.attributes[k]; if (a.namespaceURI === NS_R) usedIds.add(a.value); } }
    const rd = this.doc(p); let ch = false;
    for (const r of kids(rd.documentElement, 'Relationship')) if (!usedIds.has(r.getAttribute('Id')!) && r.getAttribute('TargetMode') !== 'External') { rd.documentElement.removeChild(r); ch = true; }
    if (ch) this.touch(p);
  }
  /** 番号付きの新しいパーツ名を連番で n 個 */
  nextNumberedParts(prefix: string, ext: string, n: number): string[] {
    let max = 0; const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)\\.' + ext + '$');
    for (const k of this.files.keys()) { const m = re.exec(k); if (m) max = Math.max(max, +m[1]); }
    return Array.from({ length: n }, (_, i) => `${prefix}${max + 1 + i}.${ext}`);
  }
  /** VML(旧形式の図形)の idmap 番号で、使われているもの(このパーツ以外) */
  usedIdmapBlocks(exceptPath?: string): Set<number> {
    const used = new Set<number>();
    for (const k of this.files.keys()) {
      if (!k.endsWith('.vml') || k === exceptPath) continue;
      const m = /<o:idmap[^>]*data="([^"]*)"/.exec(this.text(k));
      if (m) for (const x of m[1].split(',')) if (x.trim()) used.add(+x);
    }
    return used;
  }
  /** 既定のフォントの数字の幅(px)。列幅→ピクセルの換算に使う */
  maxDigitWidth(): number {
    const root = this.doc(this.stylesPath()).documentElement;
    const f = kids(kid(root, 'fonts')!, 'font')[0];
    const name = f ? (kid(f, 'name')?.getAttribute('val') ?? '') : '';
    const sz = f ? +(kid(f, 'sz')?.getAttribute('val') ?? 11) : 11;
    const jp = /ＭＳ|MS |ゴシック|明朝|Meiryo|メイリオ|游/.test(name);
    return Math.max(5, Math.round(sz * (jp ? 8 : 7) / 11));
  }
  /** Excelに開いたとき数式を全部計算し直させる */
  setFullCalcOnLoad() {
    const d = this.doc(this.wbPath); let c = kid(d.documentElement, 'calcPr');
    if (!c) { c = d.createElementNS(NS_MAIN, 'calcPr'); d.documentElement.appendChild(c); }
    c.setAttribute('fullCalcOnLoad', '1'); this.touch(this.wbPath);
  }
  /** どこからも参照されていないパーツ(消したシートの画像など)を消す */
  removeOrphanParts(): string[] {
    const keep = new Set<string>(['[Content_Types].xml', '_rels/.rels']);
    const stack = [''];
    while (stack.length) {
      const part = stack.pop()!;
      for (const r of this.rels(part)) {
        if (r.mode === 'External') continue;
        const t = resolve(part, r.target);
        if (keep.has(t) || !this.files.has(t)) continue;
        keep.add(t); stack.push(t);
        if (this.files.has(relsPath(t))) keep.add(relsPath(t));
      }
    }
    if (this.files.has(relsPath(this.wbPath))) keep.add(relsPath(this.wbPath));
    const removed = [...this.files.keys()].filter(k => !keep.has(k));
    this.removeParts(removed);
    return removed;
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

export { kids as xmlKids, kid as xmlKid, desc as xmlDesc, elementChildren as xmlChildren, insertOrdered, parser as xmlParser, serializer as xmlSerializer, relsPath, NS_MAIN, NS_R, NS_XDR, NS_A, EMU_PER_PX };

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

  private rowIdx(): Map<number, El> {
    let idx = this.wb.rowIndex.get(this.path);
    if (!idx) { idx = new Map(); for (const row of kids(this.sheetData(), 'row')) idx.set(+row.getAttribute('r')!, row); this.wb.rowIndex.set(this.path, idx); }
    return idx;
  }
  private invalidateRows() { this.wb.rowIndex.delete(this.path); }
  private rowEl(r: number, create: boolean): El | null {
    const idx = this.rowIdx();
    const hit = idx.get(r); if (hit) return hit;
    if (!create) return null;
    const sd = this.sheetData();
    const el = this.d.createElementNS(NS_MAIN, 'row'); el.setAttribute('r', String(r));
    let maxKey = 0; for (const k of idx.keys()) if (k > maxKey) maxKey = k;
    if (r > maxKey) sd.appendChild(el);
    else { const next = kids(sd, 'row').find(x => +x.getAttribute('r')! > r) ?? null; sd.insertBefore(el, next); }
    idx.set(r, el);
    return el;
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
  maxRow(): number { let m = 0; for (const k of this.rowIdx().keys()) if (k > m) m = k; return m; }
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
    this.invalidateRows();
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
    this.invalidateRows();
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


  /**
   * 行のまとまりを別の場所へ写す(値・書式・数式・行の高さ・結合・入力規則)。
   * 図形・チェックボックスは写さない。写し先は空であること。
   */
  copyRows(srcStart: number, srcEnd: number, dstStart: number) {
    const d = dstStart - srcStart; if (!d) return;
    const sd = this.sheetData();
    this.invalidateRows();
    const masters = new Map<string, { text: string; row: number; col: number }>();
    for (const f of desc(sd, 'f')) if (f.getAttribute('t') === 'shared' && f.getAttribute('ref') && f.textContent) {
      const c = parseRef((f.parentNode as El).getAttribute('r')!); masters.set(f.getAttribute('si')!, { text: f.textContent, row: c.row, col: c.col });
    }
    const allRows = kids(sd, 'row');
    const src = allRows.filter(r => { const n = +r.getAttribute('r')!; return n >= srcStart && n <= srcEnd; });
    const dstEnd = srcEnd + d;
    if (allRows.some(r => { const n = +r.getAttribute('r')!; return n >= dstStart && n <= dstEnd && kids(r, 'c').some(c => elementChildren(c).length); })) throw new Error(`写し先の行が空ではありません: ${dstStart}〜${dstEnd}`);
    for (const r of allRows) { const n = +r.getAttribute('r')!; if (n >= dstStart && n <= dstEnd) sd.removeChild(r); }
    const anchor = kids(sd, 'row').find(r => +r.getAttribute('r')! > dstEnd) ?? null;
    for (const row of src) {
      const nr = +row.getAttribute('r')! + d;
      const el = row.cloneNode(true) as El; el.setAttribute('r', String(nr));
      for (const c of kids(el, 'c')) {
        const ref = parseRef(c.getAttribute('r')!); c.setAttribute('r', toRef({ col: ref.col, row: nr }));
        const f = kid(c, 'f'); if (!f) continue;
        if (f.getAttribute('t') === 'shared') {
          const m = masters.get(f.getAttribute('si') ?? '');
          f.removeAttribute('t'); f.removeAttribute('si'); f.removeAttribute('ref');
          if (m) f.textContent = translateFormula(m.text, ref.row - m.row + d, ref.col - m.col); else c.removeChild(f);
        } else {
          f.textContent = translateFormula(f.textContent ?? '', d, 0);
          const fr = f.getAttribute('ref'); if (fr) { const rg = parseRange(fr); f.setAttribute('ref', toRange({ s: { ...rg.s, row: rg.s.row + d }, e: { ...rg.e, row: rg.e.row + d } })); }
        }
      }
      sd.insertBefore(el, anchor);
    }
    this.invalidateRows();
    // 結合
    const mc = kid(this.root, 'mergeCells');
    if (mc) {
      for (const e of kids(mc, 'mergeCell')) {
        const rg = parseRange(e.getAttribute('ref')!);
        if (rg.s.row >= srcStart && rg.e.row <= srcEnd) { const n = this.d.createElementNS(NS_MAIN, 'mergeCell'); n.setAttribute('ref', toRange({ s: { ...rg.s, row: rg.s.row + d }, e: { ...rg.e, row: rg.e.row + d } })); mc.appendChild(n); }
      }
      mc.setAttribute('count', String(kids(mc, 'mergeCell').length));
    }
    // 入力規則・条件付き書式(範囲を写し先にも広げる)
    const extend = (sq: string) => {
      const add: string[] = [];
      for (const p of sq.split(/\s+/).filter(Boolean)) { const rg = parseRange(p); if (rg.s.row >= srcStart && rg.e.row <= srcEnd) add.push(toRange({ s: { ...rg.s, row: rg.s.row + d }, e: { ...rg.e, row: rg.e.row + d } })); }
      return add.length ? sq + ' ' + add.join(' ') : sq;
    };
    for (const local of ['dataValidation', 'conditionalFormatting']) for (const e of desc(this.root, local)) { const sq = e.getAttribute('sqref'); if (sq) e.setAttribute('sqref', extend(sq)); }
    for (const e of desc(this.root, 'sqref')) e.textContent = extend(e.textContent ?? '');
    const dim = kid(this.root, 'dimension');
    if (dim) { const rg = parseRange(dim.getAttribute('ref')!); if (rg.e.row < dstEnd) { rg.e.row = dstEnd; dim.setAttribute('ref', toRange(rg)); } }
    this.touch();
  }

  /** 数式は残したまま、表示用の計算結果(キャッシュ)だけ書き換える */
  setFormulaResult(ref: string, value: string) {
    const c = this.cellEl(ref, true)!;
    const f = kid(c, 'f'); if (!f) { this.setValue(ref, value); return; }
    for (const v of kids(c, 'v')) c.removeChild(v);
    for (const x of kids(c, 'is')) c.removeChild(x);
    c.setAttribute('t', 'str');
    const v = this.d.createElementNS(NS_MAIN, 'v'); v.textContent = value; c.appendChild(v);
    this.touch();
  }
  hasFormula(ref: string): boolean { const c = this.cellEl(ref, false); return !!c && !!kid(c, 'f'); }

  /** 列のピクセル幅(Excelの換算式) */
  colPx(col: number): number {
    const w = this.colWidth(col); if (w <= 0) return 0;
    const mdw = this.wb.maxDigitWidth();
    return Math.floor(((256 * w + Math.floor(128 / mdw)) / 256) * mdw);
  }
  /** 位置の換算: (0始まりの)列・行の左上のEMU、EMUからセルと端からのずれ */
  geometry() {
    const colStart: number[] = [0], rowStart: number[] = [0];
    const cx = (c0: number) => { while (colStart.length <= c0) colStart.push(colStart[colStart.length - 1] + this.colPx(colStart.length) * EMU_PER_PX); return colStart[c0]; };
    const ry = (r0: number) => { while (rowStart.length <= r0) rowStart.push(rowStart[rowStart.length - 1] + Math.round(this.effectiveRowHeight(rowStart.length) * 12700)); return rowStart[r0]; };
    const atX = (x: number): [number, number] => { let c = 0; while (cx(c + 1) <= x && c < 16383) c++; return [c, x - cx(c)]; };
    const atY = (y: number): [number, number] => { let r = 0; while (ry(r + 1) <= y && r < 1048575) r++; return [r, y - ry(r)]; };
    return { colX: cx, rowY: ry, atX, atY };
  }

  /** 条件に合う描画(画像・図形)を消す。返り値は消した数 */
  removeAnchorsWhere(pred: (a: { kind: string; name: string; from: [number, number]; to: [number, number] | null }) => boolean): number {
    const rel = this.wb.rels(this.path).find(r => r.type === REL_DRAWING); if (!rel) return 0;
    const dp = resolve(this.path, rel.target); const d = this.wb.doc(dp);
    let n = 0;
    for (const a of this.anchors()) if (pred(a)) { a.el.parentNode!.removeChild(a.el); n++; }
    if (n) { this.wb.touch(dp); this.wb.pruneUnusedRels(dp); }
    void d; return n;
  }

  /** 画像を絶対位置(EMU)で貼る。セルの位置に直して twoCellAnchor(セルに合わせて移動)にする */
  addImageAbs(bytes: Uint8Array, ext: 'jpeg' | 'png', x: number, y: number, cx: number, cy: number, name = '図', geo = this.geometry()) {
    const [c1, o1] = geo.atX(x), [r1, p1] = geo.atY(y), [c2, o2] = geo.atX(x + cx), [r2, p2] = geo.atY(y + cy);
    const media = this.wb.addMedia(bytes, ext);
    const dp = this.wb.drawingFor(this.path);
    const rid = this.wb.relImage(dp, media);
    const d = this.wb.doc(dp); const id = this.wb.nextShapeId(dp);
    const xml = `<xdr:twoCellAnchor xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}" xmlns:r="${NS_R}" editAs="oneCell"><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>${o1}</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>${p1}</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>${o2}</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>${p2}</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="${name} ${id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${rid}" cstate="print"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`;
    const el = parser.parseFromString(xml, 'text/xml').documentElement as unknown as El;
    d.documentElement.appendChild(d.importNode(el, true)); this.wb.touch(dp);
  }


  /** 番号入りの丸(ピン)を絶対位置(EMU、中心)に置く。Excel上で動かせる図形 */
  addPin(cxEmu: number, cyEmu: number, diameter: number, text: string, color = 'FF0000', geo = this.geometry(), fontPt = 8) {
    const dp = this.wb.drawingFor(this.path); const d = this.wb.doc(dp);
    const id = this.wb.nextShapeId(dp);
    const x = Math.round(cxEmu - diameter / 2), y = Math.round(cyEmu - diameter / 2);
    const [c1, o1] = geo.atX(x), [r1, p1] = geo.atY(y), [c2, o2] = geo.atX(x + diameter), [r2, p2] = geo.atY(y + diameter);
    const t = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const xml = `<xdr:twoCellAnchor xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}" editAs="oneCell"><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>${o1}</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>${p1}</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>${o2}</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>${p2}</xdr:rowOff></xdr:to><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="${id}" name="ピン ${t}"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${diameter}" cy="${diameter}"/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></xdr:spPr><xdr:txBody><a:bodyPr vertOverflow="overflow" horzOverflow="overflow" wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="ctr" anchorCtr="1"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="ja-JP" altLang="en-US" sz="${Math.round(fontPt * 100)}" b="1"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${t}</a:t></a:r></a:p></xdr:txBody></xdr:sp><xdr:clientData/></xdr:twoCellAnchor>`;
    const el = parser.parseFromString(xml, 'text/xml').documentElement as unknown as El;
    d.documentElement.appendChild(d.importNode(el, true)); this.wb.touch(dp);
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
