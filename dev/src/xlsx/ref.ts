// セル番地のユーティリティ(A1形式)

export function colToNum(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
export function numToCol(n: number): string {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
export interface Cell { col: number; row: number; colAbs?: boolean; rowAbs?: boolean; }
export function parseRef(ref: string): Cell {
  const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/.exec(ref.trim());
  if (!m) throw new Error(`セル番地が不正です: ${ref}`);
  return { col: colToNum(m[2]), row: +m[4], colAbs: !!m[1], rowAbs: !!m[3] };
}
export function toRef(c: Cell): string {
  return `${c.colAbs ? '$' : ''}${numToCol(c.col)}${c.rowAbs ? '$' : ''}${c.row}`;
}
export interface Range { s: Cell; e: Cell; }
export function parseRange(r: string): Range {
  const [a, b] = r.split(':');
  const s = parseRef(a), e = b ? parseRef(b) : { ...s };
  return { s, e };
}
export function toRange(r: Range): string {
  const a = toRef(r.s), b = toRef(r.e);
  return a === b ? a : `${a}:${b}`;
}
export function inRange(c: Cell, r: Range): boolean {
  return c.row >= r.s.row && c.row <= r.e.row && c.col >= r.s.col && c.col <= r.e.col;
}
/** 行挿入/削除に合わせて番地をずらす。count<0 は削除。削除範囲に入った番地は null */
export function shiftRow(row: number, at: number, count: number): number | null {
  if (row < at) return row;
  if (count < 0 && row < at - count) return null;
  return row + count;
}
/** 範囲の行をずらす(範囲の途中に挿入したら広がる) */
export function shiftRange(r: Range, at: number, count: number): Range | null {
  const s = { ...r.s }, e = { ...r.e };
  if (count >= 0) {
    if (s.row >= at) s.row += count;
    if (e.row >= at) e.row += count;
    return { s, e };
  }
  const delEnd = at - count - 1; // 削除される最後の行
  if (s.row >= at && e.row <= delEnd) return null;
  if (s.row > delEnd) s.row += count; else if (s.row >= at) s.row = at;
  if (e.row > delEnd) e.row += count; else if (e.row >= at) e.row = at - 1;
  return e.row < s.row ? null : { s, e };
}
/** "A1:B2 D5" のような sqref をずらす */
export function shiftSqref(sqref: string, at: number, count: number): string {
  return sqref.split(/\s+/).filter(Boolean)
    .map(p => { const r = shiftRange(parseRange(p), at, count); return r ? toRange(r) : null; })
    .filter(Boolean).join(' ');
}
/** 数式・定義名の中の番地を行方向にずらす(同じシート、またはシート名指定がそのシートのもの) */
export function shiftFormula(f: string, at: number, count: number, sheetName?: string, isOwnSheet = true): string {
  // 'シート名'!A1 / シート名!A1 / A1 を対象。文字列リテラル内は対象外。
  const parts = f.split(/("(?:[^"]|"")*")/);
  const RE = /(?<![\w.$'!:])((?:'(?:[^']|'')+'|[A-Za-z0-9_\u3000-\u9fff\uff00-\uffef.]+)!)?(\$?[A-Z]{1,3}\$?\d+)(?::(\$?[A-Z]{1,3}\$?\d+))?(?![\w(!])/g;
  const one = (ref: string): string | null => { const c = parseRef(ref); const r = shiftRow(c.row, at, count); return r === null ? null : toRef({ ...c, row: r }); };
  return parts.map((p, i) => i % 2 ? p : p.replace(RE, (m, sh: string | undefined, a: string, b: string | undefined) => {
    if (sh) {
      const nm = sh.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'");
      if (nm !== sheetName) return m;
    } else if (!isOwnSheet) return m;
    if (b) {
      const r = shiftRange(parseRange(`${a}:${b}`), at, count);
      return (sh ?? '') + (r ? `${toRef(r.s)}:${toRef(r.e)}` : '#REF!');
    }
    const na = one(a);
    return (sh ?? '') + (na ?? '#REF!');
  })).join('');
}
export function quoteSheet(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

/** 数式を別の位置へ写す(コピー&貼り付けと同じ)。$の付いていない行・列だけずらす */
export function translateFormula(f: string, dRow: number, dCol = 0): string {
  if (!dRow && !dCol) return f;
  const RE = /(?<![\w.$'!:])((?:'(?:[^']|'')+'|[A-Za-z0-9_\u3000-\u9fff\uff00-\uffef.]+)!)?(\$?[A-Z]{1,3}\$?\d+)(?::(\$?[A-Z]{1,3}\$?\d+))?(?![\w(!])/g;
  const tr = (ref: string) => { const c = parseRef(ref); return toRef({ ...c, row: c.rowAbs ? c.row : c.row + dRow, col: c.colAbs ? c.col : c.col + dCol }); };
  return f.split(/("(?:[^"]|"")*")/).map((p, i) => i % 2 ? p : p.replace(RE, (_m, sh: string | undefined, a: string, b: string | undefined) => (sh ?? '') + tr(a) + (b ? ':' + tr(b) : ''))).join('');
}
