// 定期報告ツール データモデル
// 確定事項ログ(プロジェクト decisions.md)の規則に合わせた型定義

export type Judgment = 'A' | 'B' | 'C' | 'D';
export const JUDGMENT_RANK: Record<Judgment, number> = { A: 1, B: 2, C: 3, D: 4 };

/** 項目チェックリストの状態(指示書外、ユーザー承認済み) */
export type CheckState = '問題なし' | '対象外' | '未調査';

export interface Floor {
  id: string;
  /** 画面表示名(例 "14階", "地下2階", "地下1階駐車場") */
  name: string;
  /** 写真番号用の階記号(例 "F14", "FB2", "FB1駐")。自動初期設定、手動修正可 */
  symbol: string;
  /** 並び順(小さいほど下の階) */
  order: number;
}

export interface Building {
  id: string;
  name: string;
  /** 写真番号用の頭文字(例 "議", "エ", "外")。自動初期設定、手動修正可 */
  initial: string;
  /** 外構は建物の区画として登録し、5棟上限に含めない */
  isExterior: boolean;
  floors: Floor[];
  /** 点検実施日(ISO日付 "2026-11-05")。未入力は空欄 */
  inspectionStart?: string;
  inspectionEnd?: string;
  /** 写真番号の表示書式。{頭}{階}{番} を置き換える */
  photoFormat?: string;
}

export interface Inspector {
  name: string;
  affiliation: string;
  qualification: string;
  role: '代表' | 'その他';
}

export interface ItemMaster {
  /** 例 "建1-(1)"。建4-(34)は欠番なので含めない */
  code: string;
  /** 大項目 1〜6 */
  major: number;
  label: string;
}

export interface Finding {
  id: string;
  buildingId: string;
  floorId: string | null; // 外構は階なし
  /** 項目コード。null は建7(その他、項目コードなし自由記入) */
  itemCode: string | null;
  /** 建7のときの独自項目名 */
  customItemName?: string;
  /** 部位(床・外壁・軒天など)。1-3凡例の「部位」列に出力 */
  part: string;
  judgment: Judgment;
  /** 指摘内容(状況) */
  situation: string;
  /** 改善策(対策等) */
  measure: string;
  /** 改善予定年月(指示書外、承認済み)。未入力は空欄 */
  planYM: string;
  /** 既存不適格 */
  kizonFutekikaku: boolean;
  photoIds: string[];
  /** 建物・階ごとの記録順(同じ区画内での並び) */
  seq: number;
}

export interface Photo {
  id: string;
  findingId: string;
  /** 区画(建物・階)内の内部連番 */
  seq: number;
}

export interface Project {
  buildings: Building[];
  inspectors: Inspector[];
  findings: Finding[];
  photos: Photo[];
  /** 建物ごとの項目チェックリスト。未設定は「未調査」 */
  checklist: Record<string /*buildingId*/, Record<string /*itemCode*/, CheckState>>;
}

export const MAX_BUILDINGS = 5;
export const MAX_INSPECTORS = 3;
