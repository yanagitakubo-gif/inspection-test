#!/usr/bin/env python3
"""前回(過年度)の定期報告書Excelから、前回の指摘をデータ化する。

入力: 点検様式1-2(点検記録表)、1-4(関係写真)のExcel(複数可)
出力: 指定フォルダに previous.json と photos/*.jpg(閲覧用に縮小)

使い方:
  python3 extract_previous.py --year R5 --out OUTDIR 1-2.xlsx 1-4.xlsx [1-4b.xlsx ...]

※ 出力には案件の内容が含まれるため、公開リポジトリには入れないこと。
"""
import argparse, io, json, re, sys, zipfile, hashlib
from xml.etree import ElementTree as ET

try:
    from PIL import Image
except ImportError:
    Image = None

NS = {
    'm': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'pr': 'http://schemas.openxmlformats.org/package/2006/relationships',
    'xdr': 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing',
    'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
}
R_ID = '{%s}id' % NS['r']
R_EMBED = '{%s}embed' % NS['r']
CODE_RE = re.compile(r'^建\s*(\d)\s*-\s*[\(（]\s*(\d+)\s*[\)）]$')


def norm_code(s):
    if s is None:
        return None
    m = CODE_RE.match(str(s).strip())
    return f'建{m.group(1)}-({m.group(2)})' if m else None


def col2n(c):
    n = 0
    for ch in c:
        n = n * 26 + ord(ch) - 64
    return n


class Book:
    """必要な部分だけ読む軽量リーダー(大きな1-4でも速い)"""

    def __init__(self, path):
        self.path = path
        self.z = zipfile.ZipFile(path)
        self.names = set(self.z.namelist())
        wb = ET.fromstring(self.z.read('xl/workbook.xml'))
        rels = self.rels('xl/workbook.xml')
        self.sheets = []
        for s in wb.find('m:sheets', NS):
            self.sheets.append((s.get('name'), self.resolve('xl/workbook.xml', rels[s.get(R_ID)])))
        # 印刷範囲(シートごとの最終行)。範囲外は使い回しの残りなので読まない
        self.print_last = {}
        names_in_order = [n for n, _ in self.sheets]
        dn = wb.find('m:definedNames', NS)
        if dn is not None:
            for e in dn.findall('m:definedName', NS):
                if e.get('name') == '_xlnm.Print_Area' and e.get('localSheetId') is not None:
                    m = re.search(r'\$?[A-Z]+\$?(\d+)\s*$', (e.text or '').split(',')[0])
                    if m:
                        self.print_last[names_in_order[int(e.get('localSheetId'))]] = int(m.group(1))
        self.sst = []
        if 'xl/sharedStrings.xml' in self.names:
            for si in ET.fromstring(self.z.read('xl/sharedStrings.xml')).findall('m:si', NS):
                self.sst.append(''.join(t.text or '' for t in si.iter('{%s}t' % NS['m']) if not self._in_rph(si, t)))

    @staticmethod
    def _in_rph(si, t):
        for rph in si.findall('m:rPh', NS):
            if t in list(rph.iter()):
                return True
        return False

    def rels(self, part):
        d, b = part.rsplit('/', 1)
        p = f'{d}/_rels/{b}.rels'
        if p not in self.names:
            return {}
        return {r.get('Id'): r.get('Target') for r in ET.fromstring(self.z.read(p)).findall('pr:Relationship', NS)}

    @staticmethod
    def resolve(base, target):
        if target.startswith('/'):
            return target[1:]
        stack = base.split('/')[:-1]
        for seg in target.split('/'):
            if seg == '..':
                stack.pop()
            elif seg != '.':
                stack.append(seg)
        return '/'.join(stack)

    def cells(self, sheet_path):
        """{(row, col): value}  数式は結果の値(キャッシュ)"""
        out = {}
        root = ET.fromstring(self.z.read(sheet_path))
        for c in root.iter('{%s}c' % NS['m']):
            ref = c.get('r')
            m = re.match(r'([A-Z]+)(\d+)', ref)
            t = c.get('t')
            v = c.find('m:v', NS)
            if t == 'inlineStr':
                val = ''.join(x.text or '' for x in c.iter('{%s}t' % NS['m']))
            elif v is None:
                continue
            elif t == 's':
                val = self.sst[int(v.text)]
            else:
                val = v.text
            if val is None or val == '':
                continue
            out[(int(m.group(2)), col2n(m.group(1)))] = val
        return out, root


def text_of(cells, r, c):
    v = cells.get((r, c))
    return None if v is None else str(v).strip()


# ---------------- 1-2 点検記録表 ----------------
def building_from_sheet(name):
    m = re.search(r'[\(（]\s*(.+?)\s*[\)）]\s*$', name)
    return m.group(1) if m else name


def extract_12(book):
    items, notes = [], []
    for name, path in book.sheets:
        if not name.startswith('1-2'):
            continue
        bld = building_from_sheet(name)
        cells, _ = book.cells(path)
        maxr = max(r for r, _ in cells) if cells else 0
        # 列の位置を見出しから決める
        col = {'status': 9, 'judge': 10, 'kizon': 11, 'measure': 12}
        for (r, c), v in cells.items():
            s = str(v).replace('\u3000', '').replace(' ', '')
            if r < 20:
                if s == '状況': col['status'] = c
                elif s == '判定': col['judge'] = c
                elif s == '既存不適格': col['kizon'] = c
                elif s == '対策等': col['measure'] = c
        note_hdr = next((r for r in range(1, maxr + 1) if text_of(cells, r, 2) == '番号' and '指摘' in (text_of(cells, r, 5) or '')), None)
        caution = next((r for r in range(note_hdr or 1, maxr + 1) if (text_of(cells, r, 2) or '').startswith('（注意）')), maxr + 1)
        major = None
        for r in range(1, (note_hdr or maxr) + 1):
            b = text_of(cells, r, 2)
            if not b:
                continue
            if re.fullmatch(r'\d+', b) and not text_of(cells, r, 6) and not text_of(cells, r, 4):
                major = int(b)
                continue
            m = re.fullmatch(r'\((\d+)\)', b)
            if not m or major is None:
                continue
            code = f'建{major}-({m.group(1)})'
            j = text_of(cells, r, col['judge'])
            st = text_of(cells, r, col['status'])
            if major == 7:
                code = None
            if j or st:
                items.append({'building': bld, 'code': code, 'customItemName': text_of(cells, r, 3) if major == 7 else None,
                              'judgment': j if j in ('A', 'B', 'C', 'D') else None, 'situation': st or '',
                              'measure': text_of(cells, r, col['measure']) or '', 'kizon': text_of(cells, r, col['kizon']) == '〇', 'row': r})
        if note_hdr:
            cur = None
            for r in range(note_hdr + 1, caution):
                b, ttl, e = text_of(cells, r, 2), text_of(cells, r, 3), text_of(cells, r, 5)
                g, l = text_of(cells, r, 7), text_of(cells, r, 12)
                if b:
                    num = b.strip()
                    code = None if num.startswith('7') else (norm_code('建' + num) if not num.startswith('建') else norm_code(num))
                    cur = {'code': code, 'number': num, 'title': ttl or '', 'measure': g or '', 'planYM': l or ''}
                if cur is None or not e:
                    if cur is not None and g:
                        cur['measure'] = g
                    continue
                if g:
                    cur['measure'] = g
                if l:
                    cur['planYM'] = l
                notes.append({'building': bld, 'code': cur['code'], 'number': cur['number'], 'title': cur['title'], 'text': e,
                              'measure': cur['measure'], 'planYM': cur['planYM'], 'row': r})
    return items, notes


# ---------------- 1-4 関係写真 ----------------
def anchor_rc(el, tag):
    f = el.find(tag)
    if f is None:
        return None
    g = lambda k: int(f.find(k).text)
    return (g('{%s}row' % NS['xdr']), g('{%s}rowOff' % NS['xdr']), g('{%s}col' % NS['xdr']), g('{%s}colOff' % NS['xdr']))


def extract_14(book, photo_out, thumb_side=1280):
    records = []
    for name, path in book.sheets:
        if not name.startswith('1-4'):
            continue
        inner = building_from_sheet(name)  # 例 "本庁舎1F" / "本庁舎外構"
        cells, root = book.cells(path)
        srels = book.rels(path)
        # チェックボックス(コントロール)
        boxes = []
        for ctl in root.iter('{%s}control' % NS['m']):
            rid = ctl.get(R_ID)
            anc = ctl.find('.//{%s}anchor' % NS['m'])
            if anc is None or rid not in srels:
                continue
            fr = anc.find('{%s}from' % NS['m'])
            row = int(fr.find('{%s}row' % NS['xdr']).text)
            rowoff = int(fr.find('{%s}rowOff' % NS['xdr']).text)
            colx = int(fr.find('{%s}col' % NS['xdr']).text) * 10_000_000 + int(fr.find('{%s}colOff' % NS['xdr']).text)
            cp = book.resolve(path, srels[rid])
            checked = False
            if cp in book.names:
                checked = ET.fromstring(book.z.read(cp)).get('checked') == 'Checked'
            boxes.append((row, rowoff, colx, checked))
        # 画像
        pics = []
        drel = next((t for t in srels.values() if '/drawings/drawing' in ('/' + t) and t.endswith('.xml')), None)
        if drel:
            dpath = book.resolve(path, drel)
            drels = book.rels(dpath)
            droot = ET.fromstring(book.z.read(dpath))
            for anc in list(droot):
                pic = anc.find('.//{%s}pic' % NS['xdr'])
                if pic is None:
                    continue
                blip = pic.find('.//{%s}blip' % NS['a'])
                fr = anchor_rc(anc, '{%s}from' % NS['xdr'])
                if blip is None or fr is None or blip.get(R_EMBED) not in drels:
                    continue
                pics.append((fr[0] + 1, fr[2] + 1, book.resolve(dpath, drels[blip.get(R_EMBED)])))
        # レコード: B列「部位」の行が見出し
        maxr = max((r for r, _ in cells), default=0)
        last = book.print_last.get(name, maxr)
        heads = [r for r in range(1, min(maxr, last) + 1) if (text_of(cells, r, 2) or '').replace('\u3000', '') == '部位']
        for i, h in enumerate(heads):
            end = (heads[i + 1] - 1) if i + 1 < len(heads) else min(maxr, h + 30)
            # 「（注意）」や次ページの見出しで切る
            for r in range(h + 1, end + 1):
                b = (text_of(cells, r, 2) or '')
                if b.startswith('（注意）') or b.startswith('点検様式'):
                    end = r - 1
                    break
            code_raw = text_of(cells, h + 1, 4)
            code = norm_code(code_raw)
            item_label = text_of(cells, h + 1, 6)
            lines = []
            for r in range(h + 1, end + 1):
                v = text_of(cells, r, 8)
                if v and v != '特記事項':
                    lines.append(v)
            photo_label = None
            body = []
            for v in lines:
                m = re.match(r'^写真\s*[:：]\s*(.+)$', v)
                if m:
                    photo_label = m.group(1).strip()
                else:
                    body.append(v)
            # チェック(見出し行付近の0始まり行 h-1 .. h+2)
            near = sorted([b for b in boxes if h - 1 <= b[0] <= h + 2], key=lambda b: (b[0], b[1] // 100000, b[2]))
            labels = ['D', 'C', 'B', 'その他']
            judged = [labels[k] for k, b in enumerate(near[:4]) if b[3]]
            # 写真(見出し〜次の見出しの範囲、左側)
            img = [p for p in pics if h <= p[0] <= end and p[1] <= 7]
            files = []
            for (_, _, media) in sorted(img):
                if media in book.names:  # 壊れたリンク(NULL)は飛ばす
                    files.append(save_photo(book, media, photo_out, thumb_side))
            if not (code or body or files):
                continue
            records.append({
                'sheet': name, 'section': inner, 'code': code, 'codeRaw': code_raw, 'itemLabel': item_label,
                'judgments': judged, 'lines': body, 'photoLabel': photo_label, 'photos': files, 'row': h,
            })
    return records


def save_photo(book, media, out_dir, side):
    data = book.z.read(media)
    h = hashlib.sha256(data).hexdigest()[:16]
    name = f'{h}.jpg'
    if out_dir:
        import os
        os.makedirs(out_dir, exist_ok=True)
        dst = os.path.join(out_dir, name)
        if not os.path.exists(dst):
            if Image is None:
                open(dst, 'wb').write(data)
            else:
                im = Image.open(io.BytesIO(data))
                im = im.convert('RGB')
                im.thumbnail((side, side))
                im.save(dst, 'JPEG', quality=80)
    return 'photos/' + name


def extract_13(book, out_dir, side=2400):
    """1-3 調査結果図: 前回は図面画像に書き込み済みのため、画像をそのまま閲覧用に取り出す"""
    figs = []
    for name, path in book.sheets:
        if not name.startswith('1-3'):
            continue
        cells, _ = book.cells(path)
        srels = book.rels(path)
        drel = next((t for t in srels.values() if t.endswith('.xml') and 'drawing' in t), None)
        if not drel:
            continue
        dpath = book.resolve(path, drel)
        drels = book.rels(dpath)
        droot = ET.fromstring(book.z.read(dpath))
        order = 0
        for anc in list(droot):
            blip = anc.find('.//{%s}blip' % NS['a'])
            fr = anchor_rc(anc, '{%s}from' % NS['xdr'])
            if blip is None or fr is None or blip.get(R_EMBED) not in drels:
                continue
            media = book.resolve(dpath, drels[blip.get(R_EMBED)])
            if media not in book.names:
                continue
            row = fr[0] + 1
            # 画像の上にある見出し文字(階名など)
            title = ''
            for r in range(row, max(0, row - 8), -1):
                vals = [str(v) for (rr, c), v in cells.items() if rr == r and not str(v).startswith('点検様式')]
                if vals:
                    title = ' '.join(vals)
                    break
            order += 1
            figs.append({'sheet': name, 'section': building_from_sheet(name), 'order': order, 'row': row, 'nearbyText': title,
                         'image': save_photo(book, media, out_dir, side).replace('photos/', 'drawings/')})
    return figs


FLOOR_NORM = str.maketrans('０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺ', '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ')


def tidy_14(recs, items):
    """余白の空レコードを除き、場所・指摘内容を分ける。判定のチェックがないものは1-2の判定で補う"""
    judge12 = {(x['building'], x['code']): x['judgment'] for x in items if x['code'] and x['judgment']}
    out = []
    for r in recs:
        b, fl = r['building'], r['floor']
        fn = fl.translate(FLOOR_NORM)
        skip = {b, fn, b + fn, fn + 'F', 'F' + fn, fn.rstrip('F'), b + fn + 'F'}
        rest = [v for v in r['lines'] if v.translate(FLOOR_NORM).replace(' ', '').replace('\u3000', '') not in skip
                and not re.fullmatch(r'写真(番号)?\s*[:：]?\s*', v)]
        if not r['photos'] and not rest:
            continue
        r['location'] = rest[0] if len(rest) >= 2 else ''
        r['text'] = '\n'.join(rest[1:] if len(rest) >= 2 else rest)
        j = [x for x in r['judgments'] if x in ('D', 'C', 'B')]
        r['judgment'] = j[0] if j else judge12.get((b, r['code']))
        r['judgmentSource'] = '1-4' if j else ('1-2' if r['judgment'] else None)
        out.append(r)
    # 写真番号の重複は(シートの使い回しで)起こるので、建物・階・行で一意のIDを振る
    for i, r in enumerate(out):
        r['id'] = f"p{i + 1:05d}"
    return out


def split_section(section, buildings):
    """"本庁舎1F" → ("本庁舎", "1F")。建物名は1-2のシート名から。"""
    for b in sorted(buildings, key=len, reverse=True):
        if section.startswith(b):
            return b, section[len(b):].strip()
    return section, ''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--year', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('files', nargs='+')
    a = ap.parse_args()
    import os
    os.makedirs(a.out, exist_ok=True)
    items, notes, recs, figs = [], [], [], []
    for f in a.files:
        bk = Book(f)
        if any(n.startswith('1-2') for n, _ in bk.sheets):
            i, n = extract_12(bk); items += i; notes += n
        if any(n.startswith('1-4') for n, _ in bk.sheets):
            recs += extract_14(bk, os.path.join(a.out, 'photos'))
        if any(n.startswith('1-3') for n, _ in bk.sheets):
            figs += extract_13(bk, os.path.join(a.out, 'drawings'))
    buildings = sorted({x['building'] for x in items} | {x['building'] for x in notes})
    for r in recs:
        b, fl = split_section(r['section'], buildings)
        r['building'], r['floor'] = b, fl
    recs = tidy_14(recs, items)
    for f in figs:
        b, _ = split_section(f['section'], buildings)
        f['building'] = b if b in buildings else f['section']
    data = {
        'format': 'teiki-previous', 'version': 1, 'year': a.year,
        'sources': [os.path.basename(f) for f in a.files],
        'buildings': buildings,
        'items12': items, 'notes12': notes, 'photos14': recs, 'drawings13': figs,
    }
    with open(os.path.join(a.out, 'previous.json'), 'w', encoding='utf-8') as fp:
        json.dump(data, fp, ensure_ascii=False, indent=1)
    print(f'1-2 項目 {len(items)}件 / 特記事項 {len(notes)}行 / 1-4 写真記録 {len(recs)}件 / 1-3 図面 {len(figs)}枚 / 建物 {buildings}')


if __name__ == '__main__':
    main()
