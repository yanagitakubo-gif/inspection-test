// 和暦表記(例 R8年11月5日、R8年11月5日～R8年11月20日)

const ERAS = [
  { start: [2019, 5, 1], letter: 'R' },
  { start: [1989, 1, 8], letter: 'H' },
  { start: [1926, 12, 25], letter: 'S' },
] as const;

function parseISO(iso: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return [y, mo, d];
}

const key = (y: number, m: number, d: number) => y * 10000 + m * 100 + d;

/** "2026-11-05" → "R8年11月5日"。不正・空は "" */
export function toWareki(iso: string | undefined | null): string {
  if (!iso) return '';
  const p = parseISO(iso);
  if (!p) return '';
  const [y, m, d] = p;
  for (const era of ERAS) {
    const [sy, sm, sd] = era.start;
    if (key(y, m, d) >= key(sy, sm, sd)) return `${era.letter}${y - sy + 1}年${m}月${d}日`;
  }
  return '';
}

/**
 * 点検実施日の表記。
 * 両方あり → "R8年11月5日～R8年11月20日"、同日 → "R8年11月5日"、
 * 片方だけ → その日付と「～」、両方なし → ""
 */
export function inspectionPeriod(start?: string, end?: string): string {
  const s = toWareki(start), e = toWareki(end);
  if (s && e) return s === e ? s : `${s}～${e}`;
  if (s) return `${s}～`;
  if (e) return `～${e}`;
  return '';
}

/** 開始日が終了日より後なら true(出力前チェック用) */
export function isPeriodReversed(start?: string, end?: string): boolean {
  const a = start && parseISO(start), b = end && parseISO(end);
  if (!a || !b) return false;
  return key(...a) > key(...b);
}
