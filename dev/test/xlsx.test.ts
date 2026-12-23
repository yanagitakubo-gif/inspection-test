import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { Workbook, shiftVml } from '../src/xlsx/workbook';
import { shiftFormula, shiftSqref } from '../src/xlsx/ref';

const fixture = new URL('./fixtures/synthetic-template.xlsx', import.meta.url);
const png = readFileSync(new URL('./fixtures/red.png', import.meta.url));

describe('番地のずらし', () => {
  it('数式', () => {
    expect(shiftFormula('B20+SUM(A10:A19)', 15, 5)).toBe('B25+SUM(A10:A24)');
    expect(shiftFormula('SUM(A10:A19)', 12, 5)).toBe('SUM(A10:A24)');
    expect(shiftFormula("'1-2点検記録表'!$B$20:$K$21", 15, 5, '1-2点検記録表', false)).toBe("'1-2点検記録表'!$B$25:$K$26");
    expect(shiftFormula("'別'!B20", 15, 5, '1-2点検記録表', false)).toBe("'別'!B20");
    expect(shiftFormula('"B20"&B20', 15, 5)).toBe('"B20"&B25');
    expect(shiftFormula('LOG10(B20)', 15, 5)).toBe('LOG10(B25)');
  });
  it('sqref', () => { expect(shiftSqref('E10:E15 E25', 12, 3)).toBe('E10:E18 E28'); });
  it('VML', () => {
    const v = '<x:Anchor>\n 11, 15, 19, 2, 13, 15, 23, 16</x:Anchor><x:Row>19</x:Row>';
    expect(shiftVml(v, 15, 5)).toContain('11, 15, 24, 2, 13, 15, 28, 16');
    expect(shiftVml(v, 15, 5)).toContain('<x:Row>24</x:Row>');
  });
});

describe('様式の直接編集', () => {
  it('書き込み・行挿入・シート複製・画像', () => {
    const orig = readFileSync(fixture);
    const wb = Workbook.load(new Uint8Array(orig));
    expect(wb.sheetNames()).toEqual(['1-2点検記録表', '1-4関係写真', '参照']);
    const s = wb.sheet('1-2点検記録表');
    expect(s.getValue('B20')).toBe('(注意)ここは繰り下がる');

    // 特記事項: サンプル行を消して、5行挿入(注意ブロックが下がる)
    s.unmergeWithin('B10:K10');
    s.shiftRows(11, 5, 10);
    s.setValue('B10', '建3-(1)');
    s.setValue('E10', 'ひび割れ\n剥落のおそれ'); s.styleCell('E10', { wrap: true });
    s.setValue('G10', '補修'); s.merge('G10:K12');
    s.setValue('F11', 'D'); s.styleCell('F11', { color: 'FFFF0000' });
    s.setValue('C13', '対象外'); s.styleCell('C13', { strike: true, diagonal: true });
    s.setRowHeight(10, 30);
    s.setValue('A12', 7);
    expect(s.getValue('B25')).toBe('(注意)ここは繰り下がる');
    expect(s.merges()).toContain('B25:K26');
    s.setRowBreaks([26]);
    wb.setPrintArea('1-2点検記録表', 'A1:L35');

    // 1-4: 雛形シートを階ごとに複製して写真を貼る
    const c = wb.cloneSheet('1-4関係写真', '1-4関係写真 (本庁舎3F)');
    c.setValue('A1', '関係写真 本庁舎3F');
    c.addImage(new Uint8Array(png), 'png', { from: 'B10', to: 'D20' }, '写真');
    c.addImage(new Uint8Array(png), 'png', { from: 'E10', sizePx: [160, 120] }, '写真');
    const c2 = wb.cloneSheet('1-4関係写真', '1-4関係写真 (本庁舎4F)', '1-4関係写真 (本庁舎3F)');
    c2.setValue('A1', '関係写真 本庁舎4F');
    expect(wb.sheetNames()).toEqual(['1-2点検記録表', '1-4関係写真', '1-4関係写真 (本庁舎3F)', '1-4関係写真 (本庁舎4F)', '参照']);
    expect(wb.printArea('1-4関係写真 (本庁舎3F)')).toBe("'1-4関係写真 (本庁舎3F)'!$A$1:$F$40");
    expect(wb.printArea('1-2点検記録表')).toBe("'1-2点検記録表'!$A$1:$L$35");

    const out = wb.save();
    mkdirSync('/tmp/xlsx-test', { recursive: true });
    writeFileSync('/tmp/xlsx-test/out.xlsx', out);

    // 触っていないパーツはバイト単位で同じ
    const a = unzipSync(new Uint8Array(orig)), b = unzipSync(out);
    for (const p of ['xl/theme/theme1.xml', 'xl/media/image1.png', 'docProps/core.xml', 'xl/drawings/drawing1.xml']) expect(Buffer.from(b[p]).equals(Buffer.from(a[p]))).toBe(true);
    // 数式・定義名・他シート参照
    const wbx = strFromU8(b['xl/workbook.xml']);
    expect(wbx).toContain("'1-2点検記録表'!$B$25:$K$26");
    expect(strFromU8(b['xl/worksheets/sheet3.xml'])).toContain("'1-2点検記録表'!B25");
    expect(strFromU8(b['xl/comments/comment1.xml'])).toContain('ref="L25"');
  });
});
