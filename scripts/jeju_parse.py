# 제주 가고 싶은 곳 PDF → JSON 목록 (이름, 지역, 종류, 설명, 출처)
# 사용법: python scripts/jeju_parse.py <PDF 경로> <출력 JSON 경로>
import json, re, sys
import pypdf

CATS = {'체험·관광': 'tour', '자연·풍경': 'nature', '밥집': 'food', '카페·베이커리': 'cafe',
        '술집·바': 'bar', '숙소': 'stay', '쇼핑·기타': 'shop'}
SOURCES = {'네이버': 'naver', '인스타': 'insta', '둘 다': 'both'}

def main(pdf, out):
    reader = pypdf.PdfReader(pdf)
    places, region, cat, cur = [], None, None, None
    pending_pin = False
    warn = False
    unknown = {}

    def flush():
        nonlocal cur
        if cur:
            places.append(cur)
        cur = None

    for page in reader.pages:
        segs = []
        page.extract_text(visitor_text=lambda t, cm, tm, f, s: segs.append(
            (round(tm[4]), (f or {}).get('/BaseFont', ''), round(s, 1), t)) if t.strip() else None)
        for x, font, size, text in segs:
            t = text.strip()
            bold = 'Bold' in font
            if not font and t == '⚠':
                warn = True
                continue
            if bold and warn and cur:
                cur['warning'] = t; warn = False
                continue
            warn = False
            if not font and ('📍' in t or '❔' in t) and size >= 17:
                pending_pin = True
                continue
            if bold and size >= 17 and pending_pin:
                if not re.search(r'\(\d+\)$', t):
                    flush(); region = t; cat = None
                pending_pin = False
                continue
            pending_pin = False
            if bold and size == 14.7:
                flush(); cat = CATS.get(t.strip())
                continue
            if region is None or cat is None:
                continue
            if region == '지역 미확인' and not bold and size == 12.8:
                # 이 지역은 '이름, 이름, …' 한 줄 목록이고, 줄이 이름 중간에서 넘어가기도 한다
                buf = unknown.setdefault(cat, '')
                unknown[cat] = buf + ('' if not buf or buf.endswith(',') else '') + t
                continue
            if bold and size == 12.8 and x < 100:
                flush()
                cur = {'name': t, 'region': region, 'cat': cat, 'detail': '', 'source': None}
            elif cur and not bold and size == 12.8 and x > 200:
                cur['detail'] = (cur['detail'] + ' ' + t).strip()
            elif cur and size == 10.0 and x > 600 and t in SOURCES:
                cur['source'] = SOURCES[t]
    flush()
    for c, text in unknown.items():
        for raw in re.split(r',\s*', text):
            m = re.match(r'^(.*?)\s*\((.*)\)$', raw.strip())
            name, detail = (m.group(1), m.group(2)) if m else (raw.strip(), '')
            if name:
                places.append({'name': name, 'region': '지역 미확인', 'cat': c, 'detail': detail, 'source': 'insta'})
    for i, p in enumerate(places):
        p['id'] = f'p{i + 1:04d}'
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(places, f, ensure_ascii=False, indent=1)
    from collections import Counter
    print(len(places), Counter(p['region'] for p in places))
    print(Counter(p['cat'] for p in places), Counter(p['source'] for p in places))

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
