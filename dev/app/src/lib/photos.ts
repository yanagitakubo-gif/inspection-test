// 写真の取り込み(元写真は残し、ZIP用・Excel用・一覧用を作る)
import type { AppPhoto } from '../types';
import { getProject, mutate, projDir, uid } from '../store/state';
import { putFile } from '../store/files';
import { photoVariants } from './image';
import { sha256 } from './hash';

export interface AddResult { added: AppPhoto[]; duplicates: string[]; failed: string[]; error?: unknown; }

export async function addPhotos(findingId: string, files: File[], onProgress?: (i: number, n: number) => void): Promise<AddResult> {
  const res: AddResult = { added: [], duplicates: [], failed: [] };
  const p = getProject(); if (!p) return res;
  const known = new Set(p.photos.map(x => x.sha));
  for (let i = 0; i < files.length; i++) {
    onProgress?.(i, files.length);
    const f = files[i];
    try {
      const buf = await f.arrayBuffer();
      const sha = await sha256(buf);
      if (known.has(sha)) { res.duplicates.push(f.name); continue; }
      const v = await photoVariants(f);
      const id = uid(); const dir = projDir() + '/photos';
      const ext = (/\.(jpe?g|png|heic|heif)$/i.exec(f.name)?.[1] ?? 'jpg').toLowerCase();
      const files_ = { orig: `${dir}/orig/${id}.${ext}`, zip: `${dir}/zip/${id}.jpg`, xl: `${dir}/xl/${id}.jpg`, thumb: `${dir}/thumb/${id}.jpg` };
      const zipBuf = new Uint8Array(await v.zip.arrayBuffer());
      await putFile(files_.orig, buf);
      await putFile(files_.zip, zipBuf);
      await putFile(files_.xl, v.xl);
      await putFile(files_.thumb, v.thumb);
      const photo: AppPhoto = { id, findingId, seq: 0, files: files_, width: v.width, height: v.height, origName: f.name, sha, zipSha: await sha256(zipBuf), zipSize: zipBuf.length, takenAt: new Date(f.lastModified || Date.now()).toISOString() };
      known.add(sha);
      mutate(pr => {
        const fd = pr.findings.find(x => x.id === findingId); if (!fd) return;
        photo.seq = Math.max(0, ...pr.photos.filter(x => x.findingId === findingId).map(x => x.seq)) + 1;
        pr.photos.push(photo); fd.photoIds.push(photo.id);
      });
      res.added.push(photo);
    } catch (e) { console.error(e); res.failed.push(f.name); res.error ??= e; }
  }
  onProgress?.(files.length, files.length);
  return res;
}

export function removePhoto(photoId: string) {
  mutate(pr => {
    const ph = pr.photos.find(x => x.id === photoId); if (!ph) return;
    pr.photos = pr.photos.filter(x => x.id !== photoId);
    const fd = pr.findings.find(x => x.id === ph.findingId); if (fd) fd.photoIds = fd.photoIds.filter(x => x !== photoId);
  });
  // ファイルは書き出しまで残す(取り消しやすくするため)。不要分は「整理」で消す
}
