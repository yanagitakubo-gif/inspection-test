// 表示番号・写真番号
// - 表示番号: 建物・階ごとに1からの連番(指示書どおり)
// - 写真番号: 建物頭文字+階記号+ハイフン+連番(例 F14-1, FB2-3, FB1駐-2, 議F1-3, エB2-1, 外-1)
//   内部連番は建物・階ごと。出力時に番号順へ整理。表示書式は建物ごとに設定可能。

import type { Building, Finding, Floor, Photo } from './model';

export const DEFAULT_PHOTO_FORMAT = '{頭}{階}-{番}';

/** 頭文字の初期値: 建物名の先頭1文字(外構は「外」)。手動修正可 */
export function defaultInitial(name: string, isExterior: boolean): string {
  if (isExterior) return '外';
  return [...name.trim()][0] ?? '';
}

/**
 * 階記号の初期値。手動修正可。
 * "14階"→"F14"、"地下2階"→"B2"、"地下1階駐車場"→"B1駐"、"屋上"/"R階"→"RF"、"塔屋1階"→"PH1"
 * それ以外は入力どおり。
 */
export function defaultFloorSymbol(floorName: string): string {
  const s = floorName.trim().normalize('NFKC');
  let m = /^地下\s*(\d+)\s*階?(.*)$/.exec(s) || /^B\s*(\d+)\s*F?(.*)$/i.exec(s);
  if (m) return `B${m[1]}${suffix(m[2])}`;
  m = /^(\d+)\s*(?:階|F)(.*)$/i.exec(s) || /^F\s*(\d+)(.*)$/i.exec(s);
  if (m) return `F${m[1]}${suffix(m[2])}`;
  if (/^(屋上|R階|RF)$/i.test(s)) return 'RF';
  m = /^(?:塔屋|PH)\s*(\d*)\s*階?$/i.exec(s);
  if (m) return `PH${m[1]}`;
  return s;
}
function suffix(rest: string): string {
  const r = rest.trim();
  return r ? [...r][0] : ''; // "駐車場" → "駐"
}

export function formatPhotoNo(fmt: string | undefined, initial: string, floorSymbol: string, n: number): string {
  const f = fmt || DEFAULT_PHOTO_FORMAT;
  return f.replace('{頭}', initial).replace('{階}', floorSymbol).replace('{番}', String(n));
}

const sectionKey = (buildingId: string, floorId: string | null) => `${buildingId}::${floorId ?? ''}`;

/** 表示番号(建物・階ごとに1から)。記録の seq 順 */
export function assignDisplayNumbers(findings: Finding[]): Map<string, number> {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const k = sectionKey(f.buildingId, f.floorId);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(f);
  }
  const out = new Map<string, number>();
  for (const list of groups.values()) {
    list.sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
    list.forEach((f, i) => out.set(f.id, i + 1));
  }
  return out;
}

export interface NumberedPhoto { photoId: string; findingId: string; buildingId: string; floorId: string | null; n: number; label: string; }

/**
 * 写真番号を振る。区画(建物・階)ごとに、表示番号順→記録内の写真順で1から連番。
 * 返り値は出力順(建物の並び→階の並び→番号順)。
 */
export function assignPhotoNumbers(buildings: Building[], findings: Finding[], photos: Photo[]): NumberedPhoto[] {
  const disp = assignDisplayNumbers(findings);
  const photoById = new Map(photos.map(p => [p.id, p]));
  const bIndex = new Map(buildings.map((b, i) => [b.id, i]));
  const floorOf = (b: Building, id: string | null): Floor | undefined => b.floors.find(f => f.id === id);
  const sorted = [...findings].sort((a, b) => {
    const ba = buildings.find(x => x.id === a.buildingId)!, bb = buildings.find(x => x.id === b.buildingId)!;
    return (bIndex.get(a.buildingId)! - bIndex.get(b.buildingId)!)
      || ((floorOf(ba, a.floorId)?.order ?? 0) - (floorOf(bb, b.floorId)?.order ?? 0))
      || (disp.get(a.id)! - disp.get(b.id)!);
  });
  const counters = new Map<string, number>();
  const out: NumberedPhoto[] = [];
  for (const f of sorted) {
    const b = buildings.find(x => x.id === f.buildingId);
    if (!b) continue;
    const fl = floorOf(b, f.floorId);
    // 記録内の写真は登録順(photo.seq)
    const ps = f.photoIds.map(id => photoById.get(id)).filter((p): p is Photo => !!p).sort((x, y) => x.seq - y.seq);
    for (const p of ps) {
      const k = sectionKey(f.buildingId, f.floorId);
      const n = (counters.get(k) ?? 0) + 1;
      counters.set(k, n);
      out.push({ photoId: p.id, findingId: f.id, buildingId: b.id, floorId: f.floorId, n, label: formatPhotoNo(b.photoFormat, b.initial, b.isExterior ? '' : (fl?.symbol ?? ''), n) });
    }
  }
  return out;
}
