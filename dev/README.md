# 定期報告ツール 開発用(プログラムのみ)

調査データ・写真・図面・案件名はこのリポジトリに入れないこと。

- `src/model.ts` データの型
- `src/master.ts` 点検項目マスター(点検様式1-2の130項目)
- `src/wareki.ts` 和暦表記
- `src/numbering.ts` 表示番号・写真番号
- `src/report12.ts` 1-2の集計と出力前チェック
- `src/xlsx/` 様式Excelを壊さずに直接書き換えるエンジン
- `src/output/form12.ts` 点検様式1-2の出力
- `tools/extract_previous.py` 過年度の報告書から前回の指摘をデータ化(出力は非公開で保管)

テスト: `npm install && npm test`
