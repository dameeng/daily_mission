// =====================================================================
// 🍊 제주 여행 (1단계): 지도에서 가고 싶은 곳을 보고 ⭐꼭 / 👍좋음 / 💤시간 나면 으로 고른다.
// 장소 목록은 src/data/jeju_places.json (PDF 1028곳 + 카카오 좌표), 고르기는 api.tripPicks 에 저장.
// 설정 → 🍊 제주 여행 으로 들어오고, 이 화면을 열 때만 지도와 장소 파일을 불러온다.
// =====================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as L from 'leaflet';
import { MarkerClusterGroup } from 'leaflet.markercluster';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import { api } from '../api';
import { season } from './season';

export const TRIP_DATES = '12/30 ~ 1/5';
const REGIONS = ['제주시내·공항', '애월', '한림·한경', '조천·함덕', '구좌', '우도', '성산·표선·남원', '서귀포시내', '중문·안덕·대정', '지역 미확인'];
const CAT = {
  tour: { label: '체험', icon: '🎡', color: '#e17055' },
  nature: { label: '자연', icon: '🌿', color: '#00a884' },
  food: { label: '밥집', icon: '🍚', color: '#e84393' },
  cafe: { label: '카페', icon: '☕', color: '#a0612d' },
  bar: { label: '술집', icon: '🍻', color: '#6c5ce7' },
  stay: { label: '숙소', icon: '🛏', color: '#0984e3' },
  shop: { label: '쇼핑', icon: '🛍', color: '#636e72' },
};
const LEVELS = [
  { id: 'must', label: '⭐ 꼭', short: '⭐' },
  { id: 'good', label: '👍 좋음', short: '👍' },
  { id: 'maybe', label: '💤 시간 나면', short: '💤' },
];
const LEVEL_SHORT = Object.fromEntries(LEVELS.map((l) => [l.id, l.short]));
const SOURCE = { naver: '네이버', insta: '인스타', both: '네이버·인스타' };
const JEJU_CENTER = [33.38, 126.55];

function kakaoLink(p) {
  if (p.kakaoId) return `https://place.map.kakao.com/${p.kakaoId}`;
  if (p.lat) return `https://map.kakao.com/link/map/${encodeURIComponent(p.name)},${p.lat},${p.lng}`;
  return `https://map.kakao.com/?q=${encodeURIComponent('제주 ' + p.name)}`;
}

function pinIcon(p, level) {
  const c = CAT[p.cat];
  return L.divIcon({
    className: 'trip-pin-wrap',
    html: `<span class="trip-pin ${p.match === 'check' ? 'check' : ''} ${level ? 'picked' : ''}" style="--pin:${c.color}">${level ? LEVEL_SHORT[level] : c.icon}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

/** 장소 카드: 정보, 고르기 버튼, 고른 친구, 카카오맵 링크 */
function PlaceCard({ place: p, myLevel, pickers, onPick, onClose, busy }) {
  const c = CAT[p.cat];
  return (
    <section className="card stack trip-card">
      <div className="trip-card-head">
        <div>
          <h3>{p.name}</h3>
          <div className="muted small">{p.region} · {c.icon} {c.label} · {SOURCE[p.source] || ''}</div>
        </div>
        <button className="link" aria-label="닫기" onClick={onClose}>✕</button>
      </div>
      {p.warning && <div className="trip-warn">⚠ {p.warning}</div>}
      {p.season === 'winter' && <div className="trip-note winter">❄️ 겨울 추천</div>}
      {p.season === 'off' && <div className="trip-note off">🌸 이번 여행 시기(12월 말)에는 보기 어려울 수 있어요</div>}
      {p.detail && <p className="small">{p.detail}</p>}
      {p.address && <p className="muted small">📍 {p.address}</p>}
      {p.match === 'check' && <p className="muted small">⚠️ 카카오에서 찾은 위치가 PDF와 다를 수 있어요. 카카오맵에서 확인해 주세요.</p>}
      {p.match === 'none' && <p className="muted small">📍 위치를 못 찾아서 지도에는 없어요. 카카오맵에서 이름으로 찾아보세요.</p>}
      <div className="trip-levels">
        {LEVELS.map((l) => (
          <button key={l.id} className={`chip ${myLevel === l.id ? 'on' : ''}`} disabled={busy} onClick={() => onPick(myLevel === l.id ? null : l.id)}>
            {l.label}
          </button>
        ))}
      </div>
      {pickers.length > 0 && (
        <div className="muted small">고른 사람: {pickers.map((x) => `${x.nickname} ${LEVEL_SHORT[x.level]}`).join(', ')}</div>
      )}
      <div className="trip-links">
        <a className="btn small" href={kakaoLink(p)} target="_blank" rel="noreferrer">카카오맵에서 보기 ↗</a>
        {p.lat && (
          <a className="btn small" href={`https://map.kakao.com/link/to/${encodeURIComponent(p.name)},${p.lat},${p.lng}`} target="_blank" rel="noreferrer">길찾기 ↗</a>
        )}
      </div>
    </section>
  );
}

/** Leaflet 지도: 보이는 장소를 핀으로, 가까운 핀은 숫자로 묶는다 */
function TripMap({ places, levelOf, onSelect, focus, visible }) {
  const box = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);

  useEffect(() => {
    // 제주 밖으로 너무 멀리 나가지 않게 범위와 최소 확대를 정한다
    const m = L.map(box.current, {
      minZoom: 9,
      maxBounds: [[32.9, 125.7], [33.9, 127.4]],
      maxBoundsViscosity: 0.8,
    }).setView(JEJU_CENTER, 10);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(m);
    layer.current = new MarkerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 }).addTo(m);
    map.current = m;
    return () => m.remove();
  }, []);

  useEffect(() => {
    const g = layer.current;
    g.clearLayers();
    g.addLayers(
      places.filter((p) => p.lat).map((p) =>
        L.marker([p.lat, p.lng], { icon: pinIcon(p, levelOf(p.id)), title: p.name })
          .on('click', () => onSelect(p.id))
      )
    );
  }, [places, levelOf, onSelect]);

  // 목록에서 고른 장소로 지도를 옮긴다
  useEffect(() => {
    if (focus?.lat && map.current) map.current.setView([focus.lat, focus.lng], 15);
  }, [focus]);

  // 탭을 바꿔 다시 보일 때 지도 크기를 다시 잰다
  useEffect(() => {
    if (visible) setTimeout(() => map.current?.invalidateSize(), 0);
  }, [visible]);

  return <div ref={box} className="trip-map" />;
}

export default function JejuTrip({ user, group, board, onExit }) {
  const [places, setPlaces] = useState(null);
  const [picks, setPicks] = useState([]);
  const [tab, setTab] = useState('map');
  const [selId, setSelId] = useState(null);
  const [focus, setFocus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showNoPin, setShowNoPin] = useState(false);
  const [listWho, setListWho] = useState('me');
  const [f, setF] = useState({ region: 'all', cats: Object.keys(CAT), source: 'all', winterOnly: true, mineOnly: false, q: '' });

  useEffect(() => {
    import('../data/jeju_places.json')
      .then((m) => setPlaces(m.default.map((p) => ({ ...p, season: season(p) }))))
      .catch(() => setError('장소 목록을 불러오지 못했어요'));
  }, []);

  const loadPicks = useCallback(() => api.tripPicks(group.id).then(setPicks).catch((e) => setError(e.message)), [group.id]);
  useEffect(() => { loadPicks(); }, [loadPicks]);

  const names = useMemo(() => new Map(board.map((m) => [m.user.id, m.user.nickname])), [board]);
  // 지금 그룹에 있는 사람이 고른 것만
  const pickMap = useMemo(() => {
    const m = new Map();
    picks.filter((p) => names.has(p.userId)).forEach((p) => {
      if (!m.has(p.placeId)) m.set(p.placeId, []);
      m.get(p.placeId).push({ ...p, nickname: names.get(p.userId) });
    });
    return m;
  }, [picks, names]);
  const levelOf = useCallback((id) => pickMap.get(id)?.find((p) => p.userId === user.id)?.level, [pickMap, user.id]);

  const visible = useMemo(() => {
    if (!places) return [];
    const q = f.q.trim();
    return places.filter((p) =>
      (f.region === 'all' || p.region === f.region) &&
      f.cats.includes(p.cat) &&
      (f.source === 'all' || p.source === f.source || p.source === 'both') &&
      (!f.winterOnly || p.season !== 'off') &&
      (!f.mineOnly || levelOf(p.id)) &&
      (!q || `${p.name} ${p.detail || ''}`.includes(q))
    );
  }, [places, f, levelOf]);
  const noPin = visible.filter((p) => !p.lat);

  const byId = useMemo(() => new Map((places || []).map((p) => [p.id, p])), [places]);
  const selected = selId && byId.get(selId);

  const pick = async (placeId, level) => {
    setBusy(true);
    setError('');
    // 화면에 먼저 반영하고 저장한다
    setPicks((xs) => [...xs.filter((x) => !(x.userId === user.id && x.placeId === placeId)), ...(level ? [{ userId: user.id, placeId, level }] : [])]);
    try {
      await api.setTripPick(user.id, group.id, placeId, level);
    } catch (e) {
      setError(e.message);
      loadPicks();
    } finally {
      setBusy(false);
    }
  };

  const setFilter = (patch) => setF((x) => ({ ...x, ...patch }));
  const toggleCat = (c) => setFilter({ cats: f.cats.includes(c) ? f.cats.filter((x) => x !== c) : [...f.cats, c] });
  const openPlace = (p) => {
    setSelId(p.id);
    if (p.lat) { setTab('map'); setFocus({ lat: p.lat, lng: p.lng, t: Date.now() }); }
  };
  const onSelect = useCallback((id) => setSelId(id), []);

  const card = selected && (
    <PlaceCard
      place={selected}
      myLevel={levelOf(selected.id)}
      pickers={pickMap.get(selected.id) || []}
      onPick={(lv) => pick(selected.id, lv)}
      onClose={() => setSelId(null)}
      busy={busy}
    />
  );

  // 내 목록: 나(또는 우리 모두)가 고른 곳을 지역별로
  const listed = useMemo(() => {
    if (!places) return [];
    return places.filter((p) => (listWho === 'me' ? levelOf(p.id) : pickMap.has(p.id)));
  }, [places, listWho, levelOf, pickMap]);
  const myCounts = LEVELS.map((l) => ({ ...l, n: (places || []).filter((p) => levelOf(p.id) === l.id).length }));

  return (
    <div className="page with-tabs trip">
      <header className="topbar">
        <button className="link back-link" onClick={onExit}>‹ 데일리미션</button>
        <h2>🍊 제주 여행 <span className="muted small">{TRIP_DATES}</span></h2>
      </header>

      {error && <div className="error">{error}</div>}
      {!places && <div className="center-screen muted">지도와 장소를 불러오는 중…</div>}

      {places && (
        <div style={{ display: tab === 'map' ? 'contents' : 'none' }}>
          <section className="card stack trip-filters">
            <input type="search" placeholder="장소 이름이나 메모로 찾기 (예: 노을, 흑돼지)" value={f.q} onChange={(e) => setFilter({ q: e.target.value })} />
            <div className="chips-scroll">
              <button className={`chip ${f.region === 'all' ? 'on' : ''}`} onClick={() => setFilter({ region: 'all' })}>전체 지역</button>
              {REGIONS.map((r) => (
                <button key={r} className={`chip ${f.region === r ? 'on' : ''}`} onClick={() => setFilter({ region: r })}>{r}</button>
              ))}
            </div>
            <div className="chips-scroll">
              {Object.entries(CAT).map(([k, c]) => (
                <button key={k} className={`chip ${f.cats.includes(k) ? 'on' : ''}`} onClick={() => toggleCat(k)}>{c.icon} {c.label}</button>
              ))}
            </div>
            <div className="chips-scroll">
              <button className={`chip ${f.winterOnly ? 'on' : ''}`} onClick={() => setFilter({ winterOnly: !f.winterOnly })}>❄️ 겨울에 갈 수 있는 곳만</button>
              <button className={`chip ${f.mineOnly ? 'on' : ''}`} onClick={() => setFilter({ mineOnly: !f.mineOnly })}>⭐ 내가 고른 곳만</button>
              {['all', 'naver', 'insta'].map((s) => (
                <button key={s} className={`chip ${f.source === s ? 'on' : ''}`} onClick={() => setFilter({ source: s })}>
                  {s === 'all' ? '저장 전체' : `${SOURCE[s]} 저장`}
                </button>
              ))}
            </div>
            <div className="muted small">
              지도에 <b>{visible.length - noPin.length}곳</b>
              {noPin.length > 0 && (
                <> · <button className="link small" onClick={() => setShowNoPin((x) => !x)}>위치 없는 곳 {noPin.length}곳 {showNoPin ? '접기' : '보기'}</button></>
              )}
            </div>
            {showNoPin && (
              <div className="trip-nopin">
                {noPin.map((p) => (
                  <button key={p.id} className="chip" onClick={() => setSelId(p.id)}>
                    {levelOf(p.id) ? LEVEL_SHORT[levelOf(p.id)] : CAT[p.cat].icon} {p.name}
                  </button>
                ))}
              </div>
            )}
          </section>

          <TripMap places={visible} levelOf={levelOf} onSelect={onSelect} focus={focus} visible={tab === 'map'} />
          {card || <p className="muted small center-text">핀을 누르면 장소 정보와 고르기 버튼이 나와요. 숫자 동그라미를 누르면 확대돼요.</p>}
        </div>
      )}

      {places && tab === 'list' && (
        <>
          <section className="card stack">
            <div className="theme-pick">
              <button className={`chip ${listWho === 'me' ? 'on' : ''}`} onClick={() => setListWho('me')}>내가 고른 곳</button>
              <button className={`chip ${listWho === 'all' ? 'on' : ''}`} onClick={() => setListWho('all')}>우리 모두가 고른 곳</button>
            </div>
            <div className="trip-counts">
              {myCounts.map((l) => (
                <div key={l.id}><span>{l.label}</span><b>{l.n}</b></div>
              ))}
            </div>
            {listed.length === 0 && <p className="muted small">아직 고른 곳이 없어요. 🗺 지도에서 핀을 누르고 ⭐ 꼭 / 👍 좋음 / 💤 시간 나면 을 골라 보세요.</p>}
          </section>
          {card}
          {REGIONS.map((r) => {
            const items = listed.filter((p) => p.region === r);
            if (!items.length) return null;
            return (
              <section key={r} className="card">
                <h3>{r} <span className="muted small">{items.length}곳</span></h3>
                {items.map((p) => {
                  const who = pickMap.get(p.id) || [];
                  return (
                    <button key={p.id} className="row-btn trip-row" onClick={() => openPlace(p)}>
                      <span className="trip-row-main">
                        <span>{CAT[p.cat].icon} {p.name}{!p.lat && <span className="muted small"> · 📍 위치 없음</span>}</span>
                        <span className="muted small">
                          {who.map((x) => `${x.userId === user.id ? '나' : x.nickname} ${LEVEL_SHORT[x.level]}`).join(' · ')}
                          {p.detail ? ` · ${p.detail}` : ''}
                        </span>
                      </span>
                      <span className="muted">›</span>
                    </button>
                  );
                })}
              </section>
            );
          })}
        </>
      )}

      {tab === 'plan' && (
        <section className="card stack">
          <h3>📅 일정 짜기</h3>
          <p className="muted small">2단계에서 만들어요. 고른 곳을 날짜별로 묶고, 숙소와 1/1 한라산 일출 산행 같은 고정 일정에 맞춰 동선을 자동으로 짜 줄 거예요.</p>
          <p className="muted small">지금은 🗺 지도에서 가고 싶은 곳을 ⭐ 꼭 / 👍 좋음 / 💤 시간 나면 으로 골라 주세요.</p>
        </section>
      )}

      <nav className="tabs">
        {[['map', '🗺', '지도'], ['list', '⭐', '고른 곳'], ['plan', '📅', '일정']].map(([id, icon, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
