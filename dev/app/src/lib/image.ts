// 写真・図面の縮小
export const ZIP_SIDE = 2500, ZIP_Q = 0.85;   // 書き出し(ZIP)用
export const XL_SIDE = 1280, XL_Q = 0.80;     // 報告書(Excel)の元
export const THUMB_SIDE = 320, THUMB_Q = 0.7; // 一覧の小さい画像
export const PLAN_SIDE = 2400, PLAN_Q = 0.85; // 図面

function toBlob(c: HTMLCanvasElement, q: number): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('画像の変換に失敗しました')), 'image/jpeg', q));
}
const fit = (w: number, h: number, side: number): [number, number] => { const s = Math.min(1, side / Math.max(w, h)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; };
function draw(src: CanvasImageSource, w: number, h: number, white = false): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d')!; x.imageSmoothingQuality = 'high';
  if (white) { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); }
  x.drawImage(src, 0, 0, w, h); return c;
}

/** 写真1枚から ZIP用・Excel用・一覧用 の3種類を作る */
export async function photoVariants(blob: Blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const ow = bmp.width, oh = bmp.height;
  const [zw, zh] = fit(ow, oh, ZIP_SIDE);
  const c1 = draw(bmp, zw, zh); bmp.close();
  const zip = await toBlob(c1, ZIP_Q);
  const [xw, xh] = fit(zw, zh, XL_SIDE); const c2 = draw(c1, xw, xh); const xl = await toBlob(c2, XL_Q);
  const [tw, th] = fit(xw, xh, THUMB_SIDE); const c3 = draw(c2, tw, th); const thumb = await toBlob(c3, THUMB_Q);
  c1.width = c1.height = c2.width = c2.height = c3.width = c3.height = 0;
  return { ow, oh, zip, xl, thumb, width: zw, height: zh };
}

/** 画像を長辺 side に縮めて JPEG にする(図面・報告書用) */
export async function resizeJpeg(src: Blob | CanvasImageSource, side: number, q: number, white = false): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = src instanceof Blob ? await createImageBitmap(src, { imageOrientation: 'from-image' }) : src;
  const w0 = (bmp as any).width as number, h0 = (bmp as any).height as number;
  const [w, h] = fit(w0, h0, side);
  const c = draw(bmp, w, h, white);
  if (src instanceof Blob) (bmp as ImageBitmap).close();
  const blob = await toBlob(c, q); c.width = c.height = 0;
  return { blob, width: w, height: h };
}
