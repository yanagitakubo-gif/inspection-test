// PCで報告書(1-2・1-3・1-4)を作る
import type { AppProject } from '../types';
import type { LoadedData } from './exportData';
import { Workbook } from '../../../src/xlsx/workbook';
import { fillForm12 } from '../../../src/output/form12';
import { fillForm13, type Section13 } from '../../../src/output/form13';
import { fillForm14, type Section14 } from '../../../src/output/form14';
import { assignDisplayNumbers, assignPhotoNumbers } from '../../../src/numbering';
import { ITEM_MASTER } from '../../../src/master';
import { preOutputCheck, type Issue } from '../../../src/report12';
import { resizeJpeg } from './image';

export const checkProject = (p: AppProject): Issue[] => preOutputCheck(p, ITEM_MASTER);

/** 報告書用に整える: 空の調査員の行(代表以外)を除く */
export function normalizeForOutput(p: AppProject): AppProject {
  const q = structuredClone(p);
  q.inspectors = q.inspectors.filter((x, i) => i === 0 || x.role === '代表' || x.name.trim() || x.affiliation.trim() || x.qualification.trim());
  return q;
}

/** 1-4を分けるときの組(外構は最初の建物と同じ組) */
export function buildingGroups14(p: AppProject): { name: string; ids: string[] }[] {
  const main = mainBuilding(p);
  const ext = p.buildings.filter(b => b.isExterior).map(b => b.id);
  return p.buildings.filter(b => !b.isExterior).map(b => ({ name: b.name, ids: b.id === main?.id ? [b.id, ...ext] : [b.id] }));
}

async function loadTemplate(f: File) { return Workbook.load(new Uint8Array(await f.arrayBuffer())); }
const xlsxBlob = (u8: Uint8Array) => new Blob([u8 as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

export async function makeForm12(d: LoadedData, tpl: File) {
  const wb = await loadTemplate(tpl);
  const warnings = fillForm12(wb, d.project, ITEM_MASTER);
  return { blob: xlsxBlob(wb.save()), warnings: warnings.map(w => `${w.sheet}: ${w.message}`) };
}

function mainBuilding(p: AppProject) { return p.buildings.find(b => !b.isExterior); }

export async function makeForm13(d: LoadedData, tpl: File, onProgress?: (msg: string) => void) {
  const p = d.project; const disp = assignDisplayNumbers(p.findings);
  const sections: Section13[] = [];
  const main = mainBuilding(p);
  for (const b of p.buildings) {
    const pages: Section13['pages'] = [];
    for (const f of [...b.floors].sort((a, c) => a.order - c.order)) {
      const fs = p.findings.filter(x => x.buildingId === b.id && (b.isExterior || x.floorId === f.id));
      if (!fs.length && !f.plan) continue;
      onProgress?.(`${b.name} ${f.name}`);
      let plan: Section13['pages'][number]['plan'];
      if (f.plan) { const blob = await d.blob(`plans/${f.id}.jpg`); if (blob) plan = { bytes: new Uint8Array(await blob.arrayBuffer()), ext: 'jpeg', width: f.plan.width, height: f.plan.height }; }
      pages.push({
        title: b.isExterior ? `＊ ${main?.name ?? ''}\u3000外構` : `＊ ${b.name}\u3000${f.name}`,
        floorLabel: `（${b.isExterior ? '外構' : f.name}）`, plan,
        pins: fs.map(x => ({ no: disp.get(x.id) ?? 0, part: x.part, text: x.situation, x: x.pin?.x, y: x.pin?.y })),
      });
    }
    if (pages.length) sections.push({ name: b.isExterior ? '外構' : b.name, facility: b.isExterior ? (main?.name ?? b.name) : b.name, pages });
  }
  const wb = await loadTemplate(tpl);
  const warnings = fillForm13(wb, sections);
  return { blob: xlsxBlob(wb.save()), warnings: warnings.map(w => `${w.sheet}: ${w.message}`) };
}

export async function makeForm14(d: LoadedData, tpl: File, opts: { photoSide?: number; includeA?: boolean; buildingIds?: string[] } = {}, onProgress?: (msg: string, i: number, n: number) => void) {
  const p = d.project; const side = opts.photoSide ?? 800;
  const numbered = assignPhotoNumbers(p.buildings, p.findings, p.photos);
  const fById = new Map(p.findings.map(f => [f.id, f]));
  const main = mainBuilding(p);
  const secMap = new Map<string, Section14>();
  const order: string[] = [];
  let i = 0;
  const only = opts.buildingIds ? new Set(opts.buildingIds) : null;
  const target = numbered.filter(n => { const f = fById.get(n.findingId); return f && (!only || only.has(n.buildingId)) && (opts.includeA || f.judgment !== 'A' || f.itemCode === null); });
  for (const n of target) {
    const f = fById.get(n.findingId)!; const b = p.buildings.find(x => x.id === n.buildingId)!;
    const fl = b.floors.find(x => x.id === n.floorId);
    const key = `${b.id}|${b.isExterior ? '' : n.floorId}`;
    if (!secMap.has(key)) {
      secMap.set(key, { name: b.isExterior ? '外構' : `${b.name}${fl?.name ?? ''}`, facility: b.isExterior ? `${main?.name ?? b.name}\u3000外構` : `${b.name}\u3000${fl?.name ?? ''}`, records: [] });
      order.push(key);
    }
    onProgress?.(`写真 ${n.label}`, i++, target.length);
    const ph = p.photos.find(x => x.id === n.photoId)!;
    const src = await d.blob(`photos/${ph.id}.jpg`);
    let image: Section14['records'][number]['image'];
    if (src) { const r = await resizeJpeg(src, side, 0.8); image = { bytes: new Uint8Array(await r.blob.arrayBuffer()), ext: 'jpeg', width: r.width, height: r.height }; }
    secMap.get(key)!.records.push({
      label: n.label, itemCode: f.itemCode, itemName: f.customItemName, judgment: f.judgment === 'A' ? null : f.judgment,
      building: b.isExterior ? (main?.name ?? b.name) : b.name, floor: b.isExterior ? '外構' : (fl?.name ?? ''), location: f.location ?? '', text: f.situation, image,
    });
  }
  onProgress?.('Excelを組み立て中', target.length, target.length);
  const wb = await loadTemplate(tpl);
  const warnings = fillForm14(wb, order.map(k => secMap.get(k)!));
  return { blob: xlsxBlob(wb.save()), warnings: warnings.map(w => `${w.sheet}: ${w.message}`), count: target.length };
}
