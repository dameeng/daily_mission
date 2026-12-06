# 장소 목록(JSON)에 카카오 장소 검색으로 좌표를 붙인다.
# 사용법: python scripts/jeju_geocode.py <입력 JSON> <출력 JSON>
# 키는 .env.local 의 KAKAO_REST_KEY 에서 읽는다 (화면에 출력하지 않는다).
#
# 같은 이름의 다른 가게를 잡지 않도록:
#   1) 카카오 주소(지번)의 읍·면·동으로 실제 지역을 구해서, PDF 지역과 같을 때만 확정(ok)
#   2) 바로 옆 지역이고 이름이 똑같으면 '확인 필요'(check)로 받고, 지역을 실제 지역으로 고친다
#   3) PDF 메모에 동네 이름(협재, 구엄 …)이 있는데 주소에 없으면 다른 가게로 본다
#   4) 끝까지 못 찾으면 목록에서 뺀다 (카카오맵에 없는 곳)
import json, re, sys, time, urllib.parse, urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KEY = next(l.split('=', 1)[1].strip() for l in (ROOT / '.env.local').read_text(encoding='utf-8').splitlines()
           if l.startswith('KAKAO_REST_KEY='))

CENTERS = {  # 지역 중심 (위도, 경도) — 검색 기준점
    '제주시내·공항': (33.4996, 126.5312), '애월': (33.4500, 126.3400), '한림·한경': (33.3600, 126.2400),
    '조천·함덕': (33.4900, 126.6900), '구좌': (33.5000, 126.8300), '우도': (33.5030, 126.9530),
    '성산·표선·남원': (33.3600, 126.8300), '서귀포시내': (33.2500, 126.5600), '중문·안덕·대정': (33.2600, 126.3500),
}
# 바로 옆 지역 (PDF 지역 분류가 조금 다를 수 있어서 이름이 똑같으면 받아 준다)
NEAR = {
    '제주시내·공항': {'애월', '조천·함덕'}, '애월': {'제주시내·공항', '한림·한경'},
    '한림·한경': {'애월', '중문·안덕·대정'}, '조천·함덕': {'제주시내·공항', '구좌'},
    '구좌': {'조천·함덕', '우도', '성산·표선·남원'}, '우도': {'구좌', '성산·표선·남원'},
    '성산·표선·남원': {'구좌', '우도', '서귀포시내'}, '서귀포시내': {'성산·표선·남원', '중문·안덕·대정'},
    '중문·안덕·대정': {'서귀포시내', '한림·한경'},
}
TOWN = {  # 읍·면 → 지역
    '애월읍': '애월', '한림읍': '한림·한경', '한경면': '한림·한경', '조천읍': '조천·함덕', '구좌읍': '구좌',
    '우도면': '우도', '성산읍': '성산·표선·남원', '표선면': '성산·표선·남원', '남원읍': '성산·표선·남원',
    '안덕면': '중문·안덕·대정', '대정읍': '중문·안덕·대정',
}
JUNGMUN = {'중문동', '대포동', '색달동', '하원동', '회수동', '도순동', '상예동', '하예동', '월평동', '강정동'}
# 메모에 나오면 주소에도 있어야 하는 동네 이름 (주소 글자에 그대로 들어가는 것만)
HINTS = ['애월', '한림', '한경', '협재', '금능', '신창', '조천', '함덕', '신촌', '구좌', '김녕', '월정', '세화', '하도',
         '종달', '우도', '성산', '표선', '가시리', '남원', '위미', '신례', '하례', '중문', '안덕', '사계', '화순', '대정',
         '곽지', '구엄', '하귀', '노형', '연동', '이호', '삼양', '봉개', '외도', '도두', '용담', '보목', '법환', '강정', '서귀포']
JEJU = (33.10, 33.60, 126.10, 127.00)

def get(path, params):
    url = f'https://dapi.kakao.com{path}?' + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={'Authorization': f'KakaoAK {KEY}'})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return json.load(r)['documents']
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503):
                time.sleep(1 + attempt); continue
            raise RuntimeError(f'카카오 오류 {e.code}: {e.read().decode("utf-8", "ignore")[:200]}')
        except Exception:
            time.sleep(1 + attempt)
    return []

def norm(s):
    s = re.sub(r'\(.*?\)', '', s)
    s = re.sub(r'제주|본점|점$|\s|[·.\-&]', '', s)
    return s.lower()

def sim_score(a, b):
    """이름이 얼마나 같은지: 3 똑같음, 2 한쪽이 다른 쪽을 포함, 0 다름"""
    a, b = norm(a), norm(b)
    if not a or not b:
        return 0
    if a == b:
        return 3
    if a in b or b in a:
        return 2
    return 0

def in_jeju(d):
    y, x = float(d['y']), float(d['x'])
    return JEJU[0] <= y <= JEJU[1] and JEJU[2] <= x <= JEJU[3]

def dist_km(a, b):
    return (((a[0] - b[0]) * 111) ** 2 + ((a[1] - b[1]) * 93) ** 2) ** 0.5

def region_of(addr):
    """지번 주소 '제주특별자치도 제주시 애월읍 …' → 지역 이름"""
    t = (addr or '').split()
    if len(t) < 3:
        return None
    city, town = t[1], t[2]
    if town in TOWN:
        return TOWN[town]
    if town.endswith('동'):
        if city == '제주시':
            return '제주시내·공항'
        if city == '서귀포시':
            return '중문·안덕·대정' if town in JUNGMUN else '서귀포시내'
    return None

WANT = {'food': ('FD6',), 'cafe': ('CE7', 'FD6'), 'bar': ('FD6',), 'stay': ('AD5',),
        'tour': ('AT4', 'CT1'), 'nature': ('AT4',)}
TAIL = re.compile(r'\s*(귤따기|감귤체험|동물체험|체험|포토스팟|포토존|본점|제주점|\(.*?\))$')
ADDR = re.compile(r'^([가-힣0-9]+(?:동|리|로|길|읍|면))\s*(산?\d[\d\-]*)')

def judge(p, d, name, hints):
    """후보 하나 평가 → (점수, 'in' | 'near' | None)"""
    sim = sim_score(name, d['place_name'])
    if sim == 0:
        return -99, None
    addr = (d.get('address_name') or '') + ' ' + (d.get('road_address_name') or '')
    rc = region_of(d.get('address_name'))
    want = p['region'] if p['region'] in CENTERS else None
    hint_ok = any(h in addr for h in hints) if hints else None
    if want is None:                       # 지역 미확인: 이름이 똑같을 때만
        where = 'in' if sim == 3 else None
    elif rc == want:
        where = 'in'
    elif rc in NEAR.get(want, ()) and sim == 3 and hint_ok is not False:
        where = 'near'
    else:
        return -99, None
    if where is None:
        return -99, None
    # 메모의 동네가 주소에 있으면 더하고, 없으면 뺀다 (같은 지역 안 옆 동네일 수도 있어서 버리지는 않는다)
    s = sim * 10 + (15 if where == 'in' else 0) + (8 if hint_ok else -10 if hint_ok is False else 0)
    if d.get('category_group_code') in WANT.get(p['cat'], ()):
        s += 3
    bad = ('미용', '부동산', '주차장', '정류장', '세탁', '학원', '병원', '은행')
    if any(w in d.get('category_name', '') + d['place_name'] for w in bad):
        s -= 15
    if want:
        s -= dist_km(CENTERS[want], (float(d['y']), float(d['x']))) / 10
    return s, where

def locate(p):
    center = CENTERS.get(p['region'])
    detail = p.get('detail') or ''
    hints = [h for h in HINTS if h in detail]
    names = [p['name']]
    short = TAIL.sub('', p['name']).split(' · ')[0].strip()
    if short and short != p['name']:
        names.append(short)
    best = None  # (점수, 후보, where)
    for nm in names:
        queries = [{'query': '제주 ' + nm}]
        if center:
            queries.insert(0, {'query': nm, 'y': center[0], 'x': center[1], 'radius': 20000, 'sort': 'accuracy'})
        if detail:
            queries.append({'query': nm + ' ' + detail.split(' · ')[0].split()[0]})
        for q in queries:
            for d in get('/v2/local/search/keyword.json', q):
                if not in_jeju(d):
                    continue
                s, where = judge(p, d, nm, hints)
                if where and s >= 20 and (best is None or s > best[0]):
                    best = (s, d, where)
        if best and best[2] == 'in':
            break
    if best:
        s, d, where = best
        return d, ('ok' if where == 'in' and s >= 30 else 'check')
    # 메모 앞부분이 번지까지 있는 주소면 주소로 찾는다 (지역이 맞을 때만)
    m = ADDR.match(detail)
    if m:
        for pre in ('', '제주시 ', '서귀포시 ', '제주특별자치도 '):
            for d in get('/v2/local/search/address.json', {'query': pre + m.group(0)}):
                a = (d.get('address') or {}).get('address_name') or d['address_name']
                if in_jeju(d) and (not center or region_of(a) == p['region']):
                    return {'x': d['x'], 'y': d['y'], 'place_name': p['name'], 'address_name': a, 'id': None}, 'ok'
    return None, 'none'

def work(p):
    p = {k: v for k, v in p.items() if k not in ('lat', 'lng', 'kakaoName', 'address', 'kakaoId', 'match', 'pdfRegion')}
    try:
        d, q = locate(p)
    except RuntimeError as e:
        return {**p, 'match': 'error', 'error': str(e)}
    out = {**p, 'match': q}
    if d:
        rc = region_of(d.get('address_name'))
        if rc and rc != p['region']:       # 실제 주소의 지역으로 고치고, PDF 지역은 따로 남긴다
            out['pdfRegion'] = p['region']
            out['region'] = rc
        out.update({'lat': round(float(d['y']), 6), 'lng': round(float(d['x']), 6),
                    'address': d.get('road_address_name') or d.get('address_name'),
                    'kakaoId': d.get('id')})
    return out

def main(src, dst):
    places = json.loads(Path(src).read_text(encoding='utf-8'))
    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(work, places))
    errs = [r for r in res if r['match'] == 'error']
    if errs:
        print('오류', len(errs), '예:', errs[0]['error'])
        return
    print('전체', Counter(r['match'] for r in res))
    kept = [r for r in res if r['match'] != 'none']  # 카카오맵에서 못 찾은 곳은 뺀다
    print('남긴 곳', len(kept), '· 뺀 곳', len(res) - len(kept), '· 지역 고친 곳', sum('pdfRegion' in r for r in kept))
    Path(dst).write_text(json.dumps(kept, ensure_ascii=False, indent=1), encoding='utf-8')
    dropped = [r['name'] for r in res if r['match'] == 'none']
    (ROOT / 'scripts' / 'jeju_dropped.txt').write_text('\n'.join(dropped), encoding='utf-8')  # 뺀 곳 이름 목록

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
