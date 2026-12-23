// シート名に使えない文字を置き換え、31文字以内・重複なしにする
export function safeSheetName(base: string, used: Iterable<string>): string {
  const taken = new Set(used);
  const clean = base.replace(/[\\/?*\[\]:]/g, '＿').replace(/^'+|'+$/g, '');
  let name = clean.slice(0, 31);
  for (let i = 2; taken.has(name); i++) { const suf = `(${i})`; name = clean.slice(0, 31 - suf.length) + suf; }
  return name;
}
