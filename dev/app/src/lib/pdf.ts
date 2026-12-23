// PDF(図面)のページを画像にする
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PLAN_Q, PLAN_SIDE, resizeJpeg } from './image';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export async function openPdf(file: Blob) {
  const data = new Uint8Array(await file.arrayBuffer());
  // 日本語のフォントが埋め込まれていないPDFでも文字が出るように、文字コード表と標準フォントを同梱して指定
  const base = new URL('./pdfjs/', location.href).href;
  return pdfjs.getDocument({ data, isEvalSupported: false, cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/' }).promise;
}
/** ページを長辺 side px の JPEG にする */
export async function renderPage(doc: Awaited<ReturnType<typeof openPdf>>, pageNo: number, side = PLAN_SIDE) {
  const page = await doc.getPage(pageNo);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = Math.min(side / Math.max(vp1.width, vp1.height), 6);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const ctx = c.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const out = await resizeJpeg(c, side, PLAN_Q, true);
  c.width = c.height = 0; page.cleanup();
  return out;
}
