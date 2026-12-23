// アプリで保存するデータ(報告書出力用の型 src/model.ts を広げたもの)
import type { Building, CheckState, Finding, Floor, Inspector, Photo } from '../../src/model';

export interface PlanImage { file: string; width: number; height: number; source?: string; }
export interface AppFloor extends Floor { plan?: PlanImage; }
export interface AppBuilding extends Building { floors: AppFloor[]; }
export interface AppFinding extends Finding {
  /** 場所(室名など)。1-4の特記事項欄に出る */
  location: string;
  /** 図面上の位置(0〜1) */
  pin?: { x: number; y: number };
  /** 前回の指摘から作ったときの、前回データのID */
  prevId?: string;
  createdAt: string;
  updatedAt: string;
}
export interface AppPhoto extends Photo {
  files: { orig: string; zip: string; xl: string; thumb: string };
  width: number; height: number;
  origName: string;
  /** 元写真のSHA-256(二重取り込み防止) */
  sha: string;
  zipSha: string;
  zipSize: number;
  takenAt: string;
}
export type PrevStatus = '未確認' | '残っている' | '直っている';
export interface AppProject {
  version: 1;
  id: string;
  name: string;
  /** 年度(例 R8) */
  year: string;
  buildings: AppBuilding[];
  inspectors: Inspector[];
  findings: AppFinding[];
  photos: AppPhoto[];
  checklist: Record<string, Record<string, CheckState>>;
  /** 前回の指摘ごとの確認状況 */
  prevStatus: Record<string, PrevStatus>;
  createdAt: string;
  updatedAt: string;
  /** 最後にPCへ渡すファイルを作った日時 */
  lastExportAt?: string;
  /** 最後にZIPを「ファイル」などへ保存(共有・ダウンロード)した日時 */
  lastBackupAt?: string;
}
export interface ProjectSummary { id: string; name: string; year: string; updatedAt: string; }

// 前回データ(tools/extract_previous.py の出力)
export interface PrevPhoto {
  id: string; sheet: string; building: string; floor: string; code: string | null; itemLabel: string | null;
  judgment: string | null; judgmentSource: string | null; location: string; text: string; photoLabel: string | null; photos: string[];
}
export interface PrevData {
  format: 'teiki-previous'; version: number; year: string; buildings: string[];
  items12: { building: string; code: string | null; judgment: string | null; situation: string; measure: string; kizon: boolean }[];
  notes12: { building: string; code: string | null; number: string; title: string; text: string; measure: string; planYM: string }[];
  photos14: PrevPhoto[];
  drawings13: { sheet: string; building: string; order: number; image: string; nearbyText?: string }[];
}
