import { describe, expect, it } from 'vitest';
import { inspectionPeriod, toWareki, isPeriodReversed } from '../src/wareki';
import { assignDisplayNumbers, assignPhotoNumbers, defaultFloorSymbol, defaultInitial, formatPhotoNo } from '../src/numbering';
import { buildItemList, buildNoteGroups, dedupeJoin, findingsFor12, inspectorsForHeader, preOutputCheck, worstJudgment, OTHER_GROUP_TITLE } from '../src/report12';
import type { Building, Finding, ItemMaster, Project } from '../src/model';

describe('和暦', () => {
  it('令和・平成の境目', () => {
    expect(toWareki('2026-11-05')).toBe('R8年11月5日');
    expect(toWareki('2019-05-01')).toBe('R1年5月1日');
    expect(toWareki('2019-04-30')).toBe('H31年4月30日');
    expect(toWareki('2026-02-30')).toBe('');
    expect(toWareki('')).toBe('');
  });
  it('点検実施日', () => {
    expect(inspectionPeriod('2026-11-05', '2026-11-20')).toBe('R8年11月5日～R8年11月20日');
    expect(inspectionPeriod('2026-11-05', '2026-11-05')).toBe('R8年11月5日');
    expect(inspectionPeriod(undefined, undefined)).toBe('');
    expect(inspectionPeriod('2026-11-05')).toBe('R8年11月5日～');
    expect(isPeriodReversed('2026-11-20', '2026-11-05')).toBe(true);
  });
});

describe('番号', () => {
  it('階記号・頭文字の初期値', () => {
    expect(defaultFloorSymbol('14階')).toBe('F14');
    expect(defaultFloorSymbol('地下2階')).toBe('B2');
    expect(defaultFloorSymbol('地下1階駐車場')).toBe('B1駐');
    expect(defaultFloorSymbol('1F')).toBe('F1');
    expect(defaultFloorSymbol('屋上')).toBe('RF');
    expect(defaultInitial('議会棟', false)).toBe('議');
    expect(defaultInitial('外構', true)).toBe('外');
  });
  it('写真番号の書式(指示どおりの例)', () => {
    expect(formatPhotoNo(undefined, '', 'F14', 1)).toBe('F14-1');
    expect(formatPhotoNo(undefined, '', 'FB1駐', 2)).toBe('FB1駐-2');
    expect(formatPhotoNo(undefined, '議', 'F1', 3)).toBe('議F1-3');
    expect(formatPhotoNo(undefined, 'エ', 'B2', 1)).toBe('エB2-1');
    expect(formatPhotoNo(undefined, '外', '', 1)).toBe('外-1');
  });
});

// ---- テスト用データ ----
const master: ItemMaster[] = [
  { code: '建1-(1)', major: 1, label: '地盤沈下等による不陸、傾斜等の状況' },
  { code: '建2-(1)', major: 2, label: '基礎の沈下等の状況' },
  { code: '建2-(2)', major: 2, label: '基礎の劣化及び損傷の状況' },
  { code: '建3-(1)', major: 3, label: '外壁の劣化及び損傷の状況' },
];
const hon: Building = { id: 'b1', name: '本庁舎', initial: '', isExterior: false, floors: [{ id: 'f1', name: '1階', symbol: 'F1', order: 1 }, { id: 'f14', name: '14階', symbol: 'F14', order: 14 }], inspectionStart: '2026-11-05', inspectionEnd: '2026-11-20' };
const gikai: Building = { id: 'b2', name: '議会棟', initial: '議', isExterior: false, floors: [{ id: 'g1', name: '1階', symbol: 'F1', order: 1 }] };
const gai: Building = { id: 'bx', name: '外構', initial: '外', isExterior: true, floors: [] };
let n = 0;
const F = (p: Partial<Finding>): Finding => ({ id: `r${++n}`, buildingId: 'b1', floorId: 'f1', itemCode: '建1-(1)', part: '床', judgment: 'B', situation: '', measure: '', planYM: '', kizonFutekikaku: false, photoIds: [], seq: n, ...p });

describe('1-2 集計', () => {
  const findings = [
    F({ itemCode: '建3-(1)', judgment: 'B', situation: 'ひび割れ', measure: '補修', planYM: 'R9年3月' }),
    F({ itemCode: '建3-(1)', judgment: 'D', situation: '剥落のおそれ', measure: '補修', planYM: 'R9年3月', kizonFutekikaku: true }),
    F({ itemCode: '建3-(1)', judgment: 'C', situation: 'ひび割れ', measure: '経過観察', planYM: '' }),
    F({ itemCode: '建2-(1)', judgment: 'A', situation: '' }),
    F({ itemCode: null, customItemName: '看板', judgment: 'C', situation: '固定金物の錆' }),
    F({ buildingId: 'bx', floorId: null, itemCode: '建1-(1)', judgment: 'C', situation: '舗装の沈下' }),
  ];
  const project: Project = { buildings: [hon, gikai, gai], inspectors: [{ name: '山田', affiliation: 'A社', qualification: '一級建築士', role: '代表' }], findings, photos: [], checklist: { b1: { '建2-(2)': '対象外' } } };

  it('重複除去・最重判定', () => {
    expect(dedupeJoin(['a', ' a ', '', 'b'])).toBe('a\nb');
    expect(worstJudgment(['B', 'D', 'C'])).toBe('D');
  });

  it('本庁舎の1-2には外構を含める', () => {
    expect(findingsFor12(project, hon).length).toBe(6);
    expect(findingsFor12(project, gikai).length).toBe(0);
  });

  it('項目一覧', () => {
    const rows = buildItemList(master, findingsFor12(project, hon), project.checklist.b1);
    const r = Object.fromEntries(rows.map(x => [x.code, x]));
    expect(r['建3-(1)']).toMatchObject({ judgment: 'D', red: true, kizon: '〇' });
    expect(r['建3-(1)'].situation).toBe('ひび割れ、剥落のおそれ');
    expect(r['建3-(1)'].measure).toBe('補修、経過観察');
    expect(r['建1-(1)']).toMatchObject({ judgment: 'C', red: false });     // 外構の記録
    expect(r['建2-(1)']).toMatchObject({ judgment: 'A' });
    expect(r['建2-(2)']).toMatchObject({ judgment: '', mark: 'strike' });   // 対象外
  });

  it('項目一覧: 未調査は空欄、問題なしはA', () => {
    const rows = buildItemList(master, [], { '建1-(1)': '問題なし' });
    expect(rows[0].judgment).toBe('A');
    expect(rows[1]).toMatchObject({ judgment: '', situation: '', state: '未調査' });
  });

  it('特記事項表: コードごとのグループ、建7は最後', () => {
    const g = buildNoteGroups(master, findingsFor12(project, hon), findings);
    expect(g.map(x => x.code)).toEqual(['建1-(1)', '建3-(1)', null]);
    const wall = g[1];
    expect(wall.lines.map(l => l.text)).toEqual(['ひび割れ', '剥落のおそれ', 'ひび割れ']); // 指摘は1行ずつ
    expect(wall.measure).toBe('補修\n経過観察');                                       // 重複除去・改行連結
    expect(wall.planYM).toBe('R9年3月');
    expect(g[2].title).toBe(OTHER_GROUP_TITLE);
    expect(g[2].lines[0].text).toBe('看板:固定金物の錆');
  });

  it('出力前チェック', () => {
    const issues = preOutputCheck(project, master);
    const codes = issues.map(i => i.code);
    expect(codes).toContain('not-surveyed');
    expect(codes).not.toContain('too-many-inspectors');
    const p2: Project = { ...project, inspectors: [...project.inspectors, { name: 'b', affiliation: '', qualification: '', role: 'その他' }, { name: 'c', affiliation: 'x', qualification: 'y', role: 'その他' }, { name: 'd', affiliation: 'x', qualification: 'y', role: 'その他' }], checklist: { b1: { '建3-(1)': '対象外' } } };
    const c2 = preOutputCheck(p2, master);
    expect(c2.find(i => i.code === 'too-many-inspectors')?.level).toBe('error');
    expect(c2.some(i => i.code === 'excluded-with-finding' && i.itemCode === '建3-(1)')).toBe(true);
    expect(c2[0].level).toBe('error');
  });

  it('調査員の並び: 代表が先頭、最大3人', () => {
    const l = inspectorsForHeader([{ name: 'x', affiliation: '', qualification: '', role: 'その他' }, { name: 'rep', affiliation: '', qualification: '', role: '代表' }]);
    expect(l[0].name).toBe('rep');
  });
});

describe('表示番号・写真番号', () => {
  it('建物・階ごとに1から、出力は番号順', () => {
    const fs = [
      F({ id: 'a', buildingId: 'b1', floorId: 'f14', seq: 2, photoIds: ['p3'] }),
      F({ id: 'b', buildingId: 'b1', floorId: 'f14', seq: 1, photoIds: ['p2', 'p1'] }),
      F({ id: 'c', buildingId: 'b2', floorId: 'g1', seq: 1, photoIds: ['p4'] }),
      F({ id: 'd', buildingId: 'bx', floorId: null, seq: 1, photoIds: ['p5'] }),
    ];
    const disp = assignDisplayNumbers(fs);
    expect(disp.get('b')).toBe(1); expect(disp.get('a')).toBe(2); expect(disp.get('c')).toBe(1);
    const photos = [{ id: 'p1', findingId: 'b', seq: 2 }, { id: 'p2', findingId: 'b', seq: 1 }, { id: 'p3', findingId: 'a', seq: 1 }, { id: 'p4', findingId: 'c', seq: 1 }, { id: 'p5', findingId: 'd', seq: 1 }];
    const out = assignPhotoNumbers([hon, gikai, gai], fs, photos);
    expect(out.map(o => `${o.photoId}:${o.label}`)).toEqual(['p2:F14-1', 'p1:F14-2', 'p3:F14-3', 'p4:議F1-1', 'p5:外-1']);
  });
});
