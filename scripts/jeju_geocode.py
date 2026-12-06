# 장소 목록(JSON)에 카카오 장소 검색으로 좌표를 붙인다.
# 사용법: python scripts/jeju_geocode.py <입력 JSON> <출력 JSON>
# 키는 .env.local 의 KAKAO_REST_KEY 에서 읽는다 (화면에 출력하지 않는다).
import json, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KEY = next(l.split('=', 1)[1].strip() for l in (ROOT / '.env.local').read_text(encoding='utf-8').splitlines()
           if l.startswith('KAKAO_REST_KEY='))

CENTERS = {  # 지역 중심 (위도, 경도) — 같은 이름이 여러 곳일 때 가까운 곳을 고르는 기준
    '제주시내·공항': (33.4996, 126.5312), '애월': (33.4500, 126.3400), '한림·한경': (33.3600, 126.2400),
    '조천·함덕': (33.4900, 126.6900), '구좌': (33.5000, 126.8300), '우도': (33.5030, 126.9530),
    '성산·표선·남원': (33.3600, 126.8300), '서귀포시내': (33.2500, 126.5600), '중문·안덕·대정': (33.2600, 126.3500),
}
JEJU = (33.10, 33.60, 126.10, 127.00)  # 위도·경도 범위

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

ADDR = re.compile(r'^([가-힣0-9]+(?:동|리|로|길|읍|면))\s*(산?\d[\d\-]*)?')
WANT = {'food': ('FD6',), 'cafe': ('CE7', 'FD6'), 'bar': ('FD6',), 'stay': ('AD5',),
        'tour': ('AT4', 'CT1'), 'nature': ('AT4',)}
# 이름 뒤에 붙은 설명 (검색이 안 될 때 떼고 다시 찾는다)
TAIL = re.compile(r'\s*(귤따기|감귤체험|동물체험|체험|포토스팟|포토존|본점|제주점|\(.*?\))$')

def score(p, d, center, dong):
    s = sim_score(p['name'], d['place_name']) * 10
    if s == 0:
        return -1
    full = (d.get('address_name') or '') + ' ' + (d.get('road_address_name') or '')
    if dong:
        s += 6 if dong in full else -8
    if d.get('category_group_code') in WANT.get(p['cat'], ()):
        s += 3
    bad = ('미용', '부동산', '주차장', '정류장', '세탁', '학원', '병원', '은행')
    if any(w in d.get('category_name', '') + d['place_name'] for w in bad):
        s -= 15
    if center:
        s -= dist_km(center, (float(d['y']), float(d['x']))) / 5
    return s

def locate(p):
    center = CENTERS.get(p['region'])
    m = ADDR.match(p.get('detail') or '')
    dong = m.group(1) if m and m.group(1).endswith(('동', '리')) else None
    names = [p['name']]
    short = TAIL.sub('', p['name']).split(' · ')[0].strip()
    if short and short != p['name']:
        names.append(short)
    cands = {}
    for nm in names:
        queries = [{'query': '제주 ' + nm}]
        if center:
            queries.insert(0, {'query': nm, 'y': center[0], 'x': center[1], 'radius': 20000, 'sort': 'accuracy'})
        if p.get('detail'):
            queries.append({'query': nm + ' ' + p['detail'].split(' · ')[0].split()[0]})
        for q in queries:
            for d in get('/v2/local/search/keyword.json', q):
                if in_jeju(d):
                    cands[d['id']] = d
        if any(score({**p, 'name': nm}, d, center, dong) >= 20 for d in cands.values()):
            break
    scored = sorted(((score(p, d, center, dong) if sim_score(p['name'], d['place_name']) else
                      score({**p, 'name': short}, d, center, dong), d) for d in cands.values()),
                    key=lambda x: -x[0])
    if scored and scored[0][0] >= 15:
        s, d = scored[0]
        far = center and dist_km(center, (float(d['y']), float(d['x']))) > 25
        return d, ('far' if far else 'ok')
    # 설명 앞부분이 번지까지 있는 주소면 주소로 찾는다
    if m and m.group(2):
        docs = [d for d in get('/v2/local/search/address.json', {'query': '제주 ' + m.group(0)}) if in_jeju(d)]
        if docs:
            d = docs[0]
            return {'x': d['x'], 'y': d['y'], 'place_name': p['name'], 'address_name': d['address_name'], 'id': None}, 'address'
    if scored and scored[0][0] > 0:
        return scored[0][1], 'guess'
    return None, 'none'
def work(p):
    try:
        d, q = locate(p)
    except RuntimeError as e:
        return {**p, 'match': 'error', 'error': str(e)}
    out = {**p, 'match': q}
    if d:
        out.update({'lat': round(float(d['y']), 6), 'lng': round(float(d['x']), 6),
                    'kakaoName': d.get('place_name'), 'address': d.get('road_address_name') or d.get('address_name'),
                    'kakaoId': d.get('id')})
    return out

def main(src, dst):
    places = json.loads(Path(src).read_text(encoding='utf-8'))
    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(work, places))
    Path(dst).write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
    from collections import Counter
    print(Counter(r['match'] for r in res))
    errs = [r for r in res if r['match'] == 'error']
    if errs:
        print('오류 예:', errs[0]['error'])

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
