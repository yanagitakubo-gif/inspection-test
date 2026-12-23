// 前回データ(R5_前回データ.zip)の取り込み
import type { PrevData, PrevPhoto } from '../types';
import { entryBlob, entryText, openZip } from './zip';
import { putFile } from '../store/files';
import { getPrevious, projDir, setPrevious } from '../store/state';

export async function importPrevious(file: File, onProgress?: (i: number, n: number) => void): Promise<PrevData> {
  const z = await openZip(file);
  const txt = await entryText(z, 'previous.json');
  if (!txt) throw new Error('previous.json がありません(前回データのZIPではないようです)');
  const data = JSON.parse(txt) as PrevData;
  if (data.format !== 'teiki-previous') throw new Error('前回データの形式ではありません');
  const names = [...z.entries.keys()].filter(n => (n.startsWith('photos/') || n.startsWith('drawings/')) && !n.endsWith('/'));
  let i = 0;
  for (const n of names) {
    onProgress?.(i++, names.length);
    const b = await entryBlob(z, n, 'image/jpeg'); if (b) await putFile(`${projDir()}/prev/${n}`, b);
  }
  onProgress?.(names.length, names.length);
  await setPrevious(data);
  return data;
}

export const prevFile = (rel: string) => `${projDir()}/prev/${rel}`;

/** 建物名・階名のゆれをそろえる(全角→半角、「階」→F など) */
export function normFloor(s: string): string {
  return s.normalize('NFKC').replace(/\s/g, '').replace(/^地下(\d+)階?/, 'B$1').replace(/^(\d+)階$/, '$1F').toUpperCase();
}
export function prevFor(building: string, floorName: string): PrevPhoto[] {
  const d = getPrevious(); if (!d) return [];
  const f = normFloor(floorName);
  return d.photos14.filter(r => r.building === building && normFloor(r.floor) === f);
}
export function prevCount(building: string): number {
  const d = getPrevious(); return d ? d.photos14.filter(r => r.building === building).length : 0;
}
