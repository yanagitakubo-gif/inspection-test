// フォームのチェックボックス(コントロール)の読み書き
// Excelはチェックボックス1つを4か所に持つ:
//  1) シートの <controls>(位置)  2) 描画の a14 図形(位置)  3) VML(旧形式。位置・チェック状態)  4) ctrlProp(チェック状態)
// 過年度のファイルではこれらが食い違っていることがあるため、書くときは4か所すべてを作り直す。

import type { Sheet, Workbook } from './workbook';
import { xmlChildren, xmlDesc, xmlKid, xmlKids, xmlParser, insertOrdered, NS_MAIN, NS_R, NS_XDR, NS_A, EMU_PER_PX } from './workbook';

const NS_MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const NS_X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const NS_A14 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const REL_CTRL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/ctrlProp';
const REL_VML = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing';
const REL_DRAWING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';
const CT_CTRL = 'application/vnd.ms-excel.controlproperties+xml';

export interface AnchorPos { col: number; colOff: number; row: number; rowOff: number; } // 0始まり、オフセットはEMU
export interface ControlInfo { shapeId: number; name: string; from: AnchorPos; to: AnchorPos; checked: boolean; objectType: string; }
export interface ControlSpec { from: AnchorPos; to: AnchorPos; checked: boolean; }

export interface ControlTemplates {
  controlPr: string;   // <controlPr ...> の属性部分
  ctrlProp: string;    // ctrlPropN.xml の中身(checked なし)
  vmlHeadAttrs: string; // shapelayout 以外の先頭(xml要素の開始タグ)
  vmlShapeType: string; // <v:shapetype ...>...</v:shapetype>
  vmlShape: string;    // チェックボックス1つ分の <v:shape>
  drawingSp: string;   // 描画側の a14 図形1つ分(mc:AlternateContent)
}

const anchorOf = (el: Element): AnchorPos => ({
  col: +(xmlKid(el, 'col')!.textContent ?? 0), colOff: +(xmlKid(el, 'colOff')!.textContent ?? 0),
  row: +(xmlKid(el, 'row')!.textContent ?? 0), rowOff: +(xmlKid(el, 'rowOff')!.textContent ?? 0),
});

function sheetRelTarget(wb: Workbook, sheet: Sheet, type: string): string | null {
  const r = wb.rels(sheet.path).find(x => x.type === type);
  return r ? wb.resolvePath(sheet.path, r.target) : null;
}

/** シートのチェックボックスを読む(位置はシートの <controls>、チェック状態は ctrlProp) */
export function readControls(sheet: Sheet): ControlInfo[] {
  const wb = sheet.wb; const root = wb.doc(sheet.path).documentElement;
  const rels = new Map(wb.rels(sheet.path).map(r => [r.id, r]));
  const out: ControlInfo[] = [];
  for (const c of xmlDesc(root, 'control')) {
    const rid = c.getAttributeNS(NS_R, 'id') || c.getAttribute('r:id') || '';
    const anc = xmlDesc(c, 'anchor')[0]; if (!anc) continue;
    const rel = rels.get(rid);
    let checked = false, objectType = '';
    if (rel) {
      const p = wb.resolvePath(sheet.path, rel.target);
      if (wb.has(p)) { const e = wb.doc(p).documentElement; checked = e.getAttribute('checked') === 'Checked'; objectType = e.getAttribute('objectType') ?? ''; }
    }
    out.push({ shapeId: +(c.getAttribute('shapeId') ?? 0), name: c.getAttribute('name') ?? '', from: anchorOf(xmlKid(anc, 'from')!), to: anchorOf(xmlKid(anc, 'to')!), checked, objectType });
  }
  return out;
}

/** 書き出しに使うひな形を、いまのシートの最初のチェックボックスから取る */
export function controlTemplates(sheet: Sheet): ControlTemplates {
  const wb = sheet.wb;
  const root = wb.doc(sheet.path).documentElement;
  const c = xmlDesc(root, 'control')[0];
  if (!c) throw new Error(`${sheet.name}: チェックボックスがありません`);
  const cp = xmlKid(c, 'controlPr');
  const attrs: string[] = [];
  if (cp) for (let i = 0; i < cp.attributes.length; i++) { const a = cp.attributes[i]; attrs.push(`${a.name}="${a.value}"`); }
  const rid = c.getAttributeNS(NS_R, 'id') || c.getAttribute('r:id') || '';
  const rel = wb.rels(sheet.path).find(r => r.id === rid);
  let ctrlProp = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<formControlPr xmlns="${NS_X14}" objectType="CheckBox" lockText="1" noThreeD="1"/>`;
  if (rel) ctrlProp = wb.text(wb.resolvePath(sheet.path, rel.target)).replace(/\schecked="[^"]*"/, '');
  const vmlPath = sheetRelTarget(wb, sheet, REL_VML);
  if (!vmlPath) throw new Error(`${sheet.name}: VMLがありません`);
  const vml = wb.text(vmlPath);
  const head = /^[\s\S]*?<xml\b[^>]*>/.exec(vml)?.[0] ?? '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">';
  const types = vml.match(/<v:shapetype\b[\s\S]*?<\/v:shapetype>/g) ?? [];
  const shapeType = types.find(t => t.includes('_x0000_t201')) ?? types[0] ?? '';
  const shapes = vml.match(/<v:shape\b[\s\S]*?<\/v:shape>/g) ?? [];
  const cb = shapes.find(s => /ObjectType="Checkbox"/.test(s));
  if (!cb) throw new Error(`${sheet.name}: VMLにチェックボックスがありません`);
  const dp = sheetRelTarget(wb, sheet, REL_DRAWING);
  let drawingSp = '';
  if (dp) {
    const txt = wb.text(dp);
    drawingSp = (txt.match(/<mc:AlternateContent\b[\s\S]*?<\/mc:AlternateContent>/g) ?? []).find(s => s.includes('compatExt')) ?? '';
  }
  if (!drawingSp) throw new Error(`${sheet.name}: 描画側のチェックボックスがありません`);
  return { controlPr: attrs.join(' '), ctrlProp, vmlHeadAttrs: head, vmlShapeType: shapeType, vmlShape: cb, drawingSp };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/**
 * シートのチェックボックスを全部消して、指定の一覧で作り直す(4か所とも)。
 * IDは、ブック内で他と重ならない VML の番号ブロックを新しく割り当てる。
 */
export function writeControls(sheet: Sheet, list: ControlSpec[], tpl: ControlTemplates) {
  const wb = sheet.wb;
  const sdoc = wb.doc(sheet.path); const sroot = sdoc.documentElement;
  // ---- 1) 既存を消す ----
  for (const ac of xmlChildren(sroot)) if (ac.localName === 'AlternateContent' && xmlDesc(ac, 'controls').length) sroot.removeChild(ac);
  wb.removeParts(wb.removeRels(sheet.path, r => r.type === REL_CTRL));
  let dp = sheetRelTarget(wb, sheet, REL_DRAWING);
  if (dp) {
    const droot = wb.doc(dp).documentElement;
    for (const ac of xmlChildren(droot)) if (ac.localName === 'AlternateContent' && xmlDesc(ac, 'compatExt').length) droot.removeChild(ac);
    wb.touch(dp);
  }
  wb.touch(sheet.path);
  let vmlPath = sheetRelTarget(wb, sheet, REL_VML);
  const oldVml = vmlPath ? wb.text(vmlPath) : '';
  const others = (oldVml.match(/<v:shape\b[\s\S]*?<\/v:shape>/g) ?? []).filter(s => !/ObjectType="Checkbox"/.test(s));
  const otherTypes = (oldVml.match(/<v:shapetype\b[\s\S]*?<\/v:shapetype>/g) ?? []).filter(s => !s.includes('_x0000_t201'));

  if (!list.length && !others.length) {
    // チェックボックスもコメントもない: VMLと legacyDrawing を外す
    if (vmlPath) {
      for (const p of wb.removeRels(sheet.path, r => r.type === REL_VML)) wb.removePart(p);
      for (const e of xmlChildren(sroot)) if (e.localName === 'legacyDrawing') sroot.removeChild(e);
    }
    return;
  }

  // ---- 2) ID の割り当て ----
  const need = list.length + others.length;
  const used = wb.usedIdmapBlocks(vmlPath ?? undefined);
  const blocks: number[] = []; let b = 1;
  while (blocks.length * 1023 < need) { while (used.has(b)) b++; blocks.push(b); used.add(b); }
  const idAt = (i: number) => blocks[Math.floor(i / 1023)] * 1024 + (i % 1023) + 1;

  // ---- 3) ctrlProp と関係 ----
  const parts = wb.nextNumberedParts('xl/ctrlProps/ctrlProp', 'xml', list.length);
  list.forEach((c, i) => {
    const xml = c.checked ? tpl.ctrlProp.replace(/<formControlPr\b/, '<formControlPr checked="Checked"') : tpl.ctrlProp;
    wb.setText(parts[i], xml); wb.addOverride(parts[i], CT_CTRL);
  });
  const rids = wb.addRels(sheet.path, parts.map(p => ({ type: REL_CTRL, target: p })));

  // ---- 4) シートの <controls> ----
  const pos = (tag: string, a: AnchorPos) => `<${tag}><xdr:col>${a.col}</xdr:col><xdr:colOff>${a.colOff}</xdr:colOff><xdr:row>${a.row}</xdr:row><xdr:rowOff>${a.rowOff}</xdr:rowOff></${tag}>`;
  const ctrlXml = list.map((c, i) => `<mc:AlternateContent><mc:Choice Requires="x14"><control shapeId="${idAt(i)}" r:id="${rids[i]}" name="Check Box ${i + 1}"><controlPr ${tpl.controlPr}><anchor moveWithCells="1">${pos('from', c.from)}${pos('to', c.to)}</anchor></controlPr></control></mc:Choice></mc:AlternateContent>`).join('');
  if (list.length) {
    const wrap = `<mc:AlternateContent xmlns="${NS_MAIN}" xmlns:mc="${NS_MC}" xmlns:x14="${NS_X14}" xmlns:r="${NS_R}" xmlns:xdr="${NS_XDR}"><mc:Choice Requires="x14"><controls>${ctrlXml}</controls></mc:Choice></mc:AlternateContent>`;
    const el = xmlParser.parseFromString(wrap, 'text/xml').documentElement as unknown as Element;
    insertOrdered(sroot, sdoc.importNode(el, true) as Element);
  }

  // ---- 5) 描画の a14 図形 ----
  if (list.length) {
    if (!dp) dp = wb.drawingFor(sheet.path);
    const ddoc = wb.doc(dp);
    const spXml = list.map((c, i) => tpl.drawingSp
      .replace(/<xdr:from>[\s\S]*?<\/xdr:from>/, pos('xdr:from', c.from).replace(/<(\/?)xdr:from>/g, '<$1xdr:from>'))
      .replace(/<xdr:to>[\s\S]*?<\/xdr:to>/, pos('xdr:to', c.to))
      .replace(/(<xdr:cNvPr\b[^>]*\sid=")\d+(")/, `$1${idAt(i)}$2`)
      .replace(/(<xdr:cNvPr\b[^>]*\sname=")[^"]*(")/, `$1Check Box ${i + 1}$2`)
      .replace(/spid="_x0000_s\d+"/, `spid="_x0000_s${idAt(i)}"`)
      .replace(/<a:ext uri="\{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236\}">[\s\S]*?<\/a:ext>/, '')).join('');
    const wrap = `<w xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}" xmlns:mc="${NS_MC}" xmlns:a14="${NS_A14}" xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main">${spXml}</w>`;
    const w = xmlParser.parseFromString(wrap, 'text/xml').documentElement as unknown as Element;
    for (const e of xmlChildren(w)) ddoc.documentElement.appendChild(ddoc.importNode(e, true));
    wb.touch(dp);
  }

  // ---- 6) VML ----
  const geo = sheet.geometry();
  const px = (emu: number) => Math.round(emu / EMU_PER_PX);
  const pt = (emu: number) => +(emu / 12700).toFixed(2);
  const shapes: string[] = [];
  others.forEach((s, k) => shapes.push(s.replace(/id="_x0000_s\d+"/, `id="_x0000_s${idAt(list.length + k)}"`)));
  list.forEach((c, i) => {
    const x1 = geo.colX(c.from.col) + c.from.colOff, y1 = geo.rowY(c.from.row) + c.from.rowOff;
    const x2 = geo.colX(c.to.col) + c.to.colOff, y2 = geo.rowY(c.to.row) + c.to.rowOff;
    let s = tpl.vmlShape
      .replace(/id="_x0000_s\d+"/, `id="_x0000_s${idAt(i)}"`)
      .replace(/margin-left:[\d.]+pt/, `margin-left:${pt(x1)}pt`).replace(/margin-top:[\d.]+pt/, `margin-top:${pt(y1)}pt`)
      .replace(/width:[\d.]+pt/, `width:${pt(x2 - x1)}pt`).replace(/height:[\d.]+pt/, `height:${pt(y2 - y1)}pt`)
      .replace(/z-index:\d+/, `z-index:${i + 1}`)
      .replace(/<x:Anchor>[\s\S]*?<\/x:Anchor>/, `<x:Anchor>\n    ${c.from.col}, ${px(c.from.colOff)}, ${c.from.row}, ${px(c.from.rowOff)}, ${c.to.col}, ${px(c.to.colOff)}, ${c.to.row}, ${px(c.to.rowOff)}</x:Anchor>`)
      .replace(/\s*<x:Checked>[^<]*<\/x:Checked>/, '');
    if (c.checked) s = s.replace(/(\s*)(<x:NoThreeD\/>|<\/x:ClientData>)/, '$1<x:Checked>1</x:Checked>$1$2');
    shapes.push(s);
  });
  const vml = `${tpl.vmlHeadAttrs}\n <o:shapelayout v:ext="edit">\n  <o:idmap v:ext="edit" data="${blocks.join(',')}"/>\n </o:shapelayout>${tpl.vmlShapeType}${otherTypes.join('')}${shapes.join('')}</xml>`;
  if (!vmlPath) {
    vmlPath = wb.nextNumberedParts('xl/drawings/vmlDrawing', 'vml', 1)[0];
    const [rid] = wb.addRels(sheet.path, [{ type: REL_VML, target: vmlPath }]);
    const el = sdoc.createElementNS(NS_MAIN, 'legacyDrawing'); el.setAttributeNS(NS_R, 'r:id', rid);
    insertOrdered(sroot, el); wb.touch(sheet.path);
  }
  wb.setText(vmlPath, vml);
  void esc;
}
