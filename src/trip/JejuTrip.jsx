// =====================================================================
// 🍊 제주 여행: 🗺 지도(가고 싶은 곳 고르기) / ⭐ 고른 곳 / 📅 일정(숙소·고정 일정·사람별 날짜) / 💬 채팅
// 장소 목록은 src/data/jeju_places.json (카카오맵에서 찾은 곳 + 좌표), 고르기는 api.tripPicks 에 저장.
// 그룹 선택 화면 맨 아래 🍊 제주 여행 으로 들어오고, 이 화면을 열 때만 지도와 장소 파일을 불러온다.
// =====================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as L from 'leaflet';
import { MarkerClusterGroup } from 'leaflet.markercluster';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import { api } from '../api';
import { season } from './season';
import { CAT, TRIP_DATES, md, hm, setTripDates } from './common';
import TripSchedule from './TripSchedule';
import TripChat from './TripChat';
import TripSettings from './TripSettings';

const REGIONS = ['제주시내·공항', '애월', '한림·한경', '조천·함덕', '구좌', '우도', '성산·표선·남원', '서귀포시내', '중문·안덕·대정'];
const LEVELS = [
  { id: 'must', label: '⭐ 꼭', short: '⭐' },
  { id: 'good', label: '👍 좋음', short: '👍' },
  { id: 'maybe', label: '💤 시간 나면', short: '💤' },
];
const LEVEL_SHORT = Object.fromEntries(LEVELS.map((l) => [l.id, l.short]));
const SOURCE = { naver: '네이버', insta: '인스타', both: '네이버·인스타' };
const JEJU_CENTER = [33.38, 126.55];
// 새 여행방(전국): 우리나라 전체가 보이게
const KOREA_CENTER = [36.2, 127.8];
/** 주소 앞 두 마디를 지역으로 ('부산 해운대구 우동' → '부산 해운대구') */
const regionOf = (address) => (address || '').split(' ').slice(0, 2).join(' ') || '지도에서 찍은 곳';

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function kakaoLink(p) {
  if (p.kakaoId) return `https://place.map.kakao.com/${p.kakaoId}`;
  if (p.lat) return `https://map.kakao.com/link/map/${encodeURIComponent(p.name)},${p.lat},${p.lng}`;
  return `https://map.kakao.com/?q=${encodeURIComponent('제주 ' + p.name)}`;
}

function pinIcon(p, level, selected) {
  const c = CAT[p.cat];
  const cls = ['trip-pin', p.match === 'check' && 'check', level && 'picked', selected && 'selected'].filter(Boolean).join(' ');
  return L.divIcon({
    className: 'trip-pin-wrap',
    html: `<span class="${cls}" style="--pin:${c.color}">${level ? LEVEL_SHORT[level] : c.icon}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

/** 장소 카드: 정보, 고르기 버튼, 고른 친구, 카카오맵 링크. sheet 면 화면 아래에서 올라오는 창으로 뜬다 */
function PlaceCard({ place: p, myLevel, pickers, onPick, onClose, busy, sheet, onDelete }) {
  const c = CAT[p.cat];
  return (
    <section className={`card stack trip-card ${sheet ? 'trip-sheet' : ''}`}>
      <div className="trip-card-head">
        <div>
          <h3>{p.name}</h3>
          <div className="muted small">{p.region} · {c.icon} {c.label}{p.custom ? '' : ` · ${SOURCE[p.source] || ''}`}</div>
        </div>
        <button className="link trip-close" aria-label="닫기" onClick={onClose}>✕</button>
      </div>
      {/* 고르기 버튼은 위쪽에 둬서 스크롤 없이 바로 누를 수 있게 한다 */}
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
      {p.warning && <div className="trip-warn">⚠ {p.warning}</div>}
      {p.season === 'winter' && <div className="trip-note winter">❄️ 겨울 추천</div>}
      {p.season === 'off' && <div className="trip-note off">🌸 이번 여행 시기(12월 말)에는 보기 어려울 수 있어요</div>}
      {p.detail && <p className="small">{p.detail}</p>}
      {p.address && <p className="muted small">📍 {p.address}</p>}
      {p.match === 'check' && (
        <p className="muted small">
          ⚠️ {p.pdfRegion ? `PDF에는 '${p.pdfRegion}'로 적혀 있었는데, 카카오에서는 이 위치로 나와요.` : '카카오에서 찾은 위치가 맞는지 확실하지 않아요.'} 카카오맵에서 확인해 주세요.
        </p>
      )}
      <div className="trip-links">
        <a className="btn small" href={kakaoLink(p)} target="_blank" rel="noreferrer">카카오맵에서 보기 ↗</a>
        {p.lat && (
          <a className="btn small" href={`https://map.kakao.com/link/to/${encodeURIComponent(p.name)},${p.lat},${p.lng}`} target="_blank" rel="noreferrer">길찾기 ↗</a>
        )}
        {p.custom && onDelete && <button className="btn small danger" disabled={busy} onClick={onDelete}>장소 지우기</button>}
      </div>
    </section>
  );
}

/** Leaflet 지도: 보이는 장소를 핀으로, 가까운 핀은 숫자로 묶는다 */
function TripMap({ places, levelOf, onSelect, selId, focus, visible, planPins, free, onLongPress, onCenter }) {
  const box = useRef(null);
  const map = useRef(null);
  const layer = useRef(null);
  const planLayer = useRef(null); // 숙소 🏠 · 고정 일정 📌 (묶지 않고 항상 보이게)
  const markers = useRef(new Map()); // 장소 id → 핀 (선택한 핀 모양만 바꾸려고)
  const shown = useRef(null); // 지금 크게 표시 중인 핀 id
  const selRef = useRef(selId);
  selRef.current = selId;
  const pickRef = useRef(onSelect);
  pickRef.current = onSelect;
  const longRef = useRef(onLongPress);
  longRef.current = onLongPress;
  const centerRef = useRef(onCenter);
  centerRef.current = onCenter;

  useEffect(() => {
    // 제주 방은 제주 밖으로, 전국 방은 우리나라 밖으로 너무 멀리 나가지 않게 범위와 최소 확대를 정한다
    const m = free
      ? L.map(box.current, { minZoom: 6, maxBounds: [[32.0, 123.0], [39.5, 132.5]], maxBoundsViscosity: 0.8 }).setView(KOREA_CENTER, 7)
      : L.map(box.current, { minZoom: 9, maxBounds: [[32.9, 125.7], [33.9, 127.4]], maxBoundsViscosity: 0.8 }).setView(JEJU_CENTER, 10);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(m);
    layer.current = new MarkerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 }).addTo(m);
    planLayer.current = L.layerGroup().addTo(m);
    // 지도 빈 곳을 누르면 열린 장소 창을 닫는다 (핀·숫자 묶음을 누를 때는 불리지 않는다)
    m.on('click', () => pickRef.current(null));
    // 지도를 길게 누르면(컴퓨터는 오른쪽 클릭) 그 자리에 장소 추가 (전국 방)
    m.on('contextmenu', (e) => longRef.current?.(e.latlng));
    // 검색할 때 지금 보고 있는 곳 근처를 먼저 찾도록 지도 가운데를 알려 준다
    m.on('moveend', () => centerRef.current?.(m.getCenter()));
    map.current = m;
    return () => m.remove();
  }, []);

  useEffect(() => {
    const g = layer.current;
    g.clearLayers();
    markers.current = new Map();
    g.addLayers(
      places.filter((p) => p.lat).map((p) => {
        const mk = L.marker([p.lat, p.lng], { icon: pinIcon(p, levelOf(p.id), p.id === selRef.current), title: p.name })
          .on('click', () => pickRef.current(p.id));
        mk.place = p;
        markers.current.set(p.id, mk);
        return mk;
      })
    );
    shown.current = selRef.current;
  }, [places, levelOf]);

  // 숙소·고정 일정 핀: 누르면 이름과 날짜가 말풍선으로 뜬다
  useEffect(() => {
    const g = planLayer.current;
    g.clearLayers();
    planPins.forEach((p) => {
      L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className: 'trip-pin-wrap', html: `<span class="trip-plan-pin">${p.icon}</span>`, iconSize: [32, 32], iconAnchor: [16, 16] }),
        zIndexOffset: 5000,
        title: p.title,
      })
        .bindPopup(`<b>${p.icon} ${escapeHtml(p.title)}</b><br>${escapeHtml(p.sub)}`)
        .addTo(g);
    });
  }, [planPins]);

  // 고른 핀만 크게 테두리를 둘러 표시한다 (전체 핀을 다시 그리지 않고 두 개만 바꾼다)
  useEffect(() => {
    if (shown.current === selId) return;
    for (const id of [shown.current, selId]) {
      const mk = id && markers.current.get(id);
      if (mk) mk.setIcon(pinIcon(mk.place, levelOf(id), id === selId));
    }
    shown.current = selId;
  }, [selId, levelOf]);

  // 누른 핀이 아래 장소 창에 가려지면, 핀이 창 위로 보이게 지도를 조금 옮긴다
  useEffect(() => {
    const mk = selId && markers.current.get(selId);
    if (!mk || !map.current) return;
    const t = setTimeout(() => {
      const sheet = document.querySelector('.trip-sheet');
      if (!sheet || !map.current) return;
      const hidden = map.current.getContainer().getBoundingClientRect().bottom - sheet.getBoundingClientRect().top;
      map.current.panInside(mk.getLatLng(), { paddingTopLeft: [30, 30], paddingBottomRight: [30, Math.max(hidden, 0) + 30] });
    }, 60);
    return () => clearTimeout(t);
  }, [selId]);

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

/** 전국 방: 카카오 장소 검색으로 찾아서 추가 (검색은 Supabase 서버 함수가 대신 한다) */
function PlaceSearch({ places, center, busy, onAdd, onOpen }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const added = useMemo(() => new Map(places.filter((p) => p.kakaoId).map((p) => [p.kakaoId, p])), [places]);

  const search = async (e) => {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setError('');
    try {
      const c = center.current;
      setResults(await api.searchKakao(q.trim(), c ? { lat: c.lat, lng: c.lng } : null));
    } catch (err) {
      setError(err.message);
      setResults(null);
    } finally {
      setSearching(false);
    }
  };

  return (
    <section className="card stack">
      <form className="trip-search-row" onSubmit={search}>
        <input type="search" placeholder="가고 싶은 곳 검색 (예: 성심당, 해운대)" value={q} maxLength={50} onChange={(e) => setQ(e.target.value)} />
        <button className="btn primary small" disabled={searching}>{searching ? '찾는 중…' : '검색'}</button>
      </form>
      {error && <div className="error small">{error}</div>}
      {results && results.length === 0 && <p className="muted small">검색 결과가 없어요. 지도를 길게 눌러 직접 추가할 수도 있어요.</p>}
      {results && results.length > 0 && (
        <div className="trip-results">
          {results.map((r) => {
            const mine = added.get(r.kakaoId);
            return (
              <div key={r.kakaoId} className="trip-result">
                <span className="trip-row-main">
                  <span>{CAT[r.cat].icon} {r.name}</span>
                  <span className="muted small">{r.category ? `${r.category} · ` : ''}{r.address}</span>
                </span>
                {mine
                  ? <button className="btn small" onClick={() => onOpen(mine)}>추가됨 ›</button>
                  : <button className="btn small primary" disabled={busy} onClick={() => onAdd(r)}>추가</button>}
              </div>
            );
          })}
          <button className="link small" onClick={() => setResults(null)}>검색 결과 닫기</button>
        </div>
      )}
      <div className="muted small">우리가 추가한 곳 <b>{places.length}곳</b></div>
    </section>
  );
}

/** 전국 방: 지도를 길게 누른 자리에 장소 추가 */
function NewPlaceSheet({ at, busy, onClose, onAdd }) {
  const [name, setName] = useState('');
  const [cat, setCat] = useState('tour');
  const [memo, setMemo] = useState('');
  return (
    <div className="modal-bg trip-modal" onClick={onClose}>
      <div className="modal stack" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={onClose} aria-label="닫기">×</button>
        <h3>📍 이 자리에 장소 추가</h3>
        <p className="muted small">위도 {at.lat.toFixed(4)}, 경도 {at.lng.toFixed(4)}</p>
        <input autoFocus placeholder="장소 이름 (예: 할머니 국숫집)" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <div className="trip-chips">
          {Object.entries(CAT).map(([k, c]) => (
            <button key={k} className={`chip ${cat === k ? 'on' : ''}`} onClick={() => setCat(k)}>{c.icon} {c.label}</button>
          ))}
        </div>
        <input placeholder="메모 (선택)" value={memo} maxLength={200} onChange={(e) => setMemo(e.target.value)} />
        <button className="btn primary" disabled={busy || !name.trim()} onClick={() => onAdd({ name, cat, memo })}>추가하기</button>
      </div>
    </div>
  );
}

export default function JejuTrip({ user, trip, onExit, renderGuide }) {
  // 🍊 제주 고정 방(jeju): 제주 796곳 목록 / 새로 만든 방(free): 전국 지도 + 직접 추가한 장소
  const free = (trip.kind || 'jeju') === 'free';
  setTripDates(trip); // 일정 탭·위쪽 날짜를 이 방 날짜로
  const [places, setPlaces] = useState(null);
  const [picks, setPicks] = useState([]);
  const [tab, setTab] = useState('map');
  const [selId, setSelId] = useState(null);
  const [focus, setFocus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listWho, setListWho] = useState('me');
  // cats 가 비어 있으면 "전체 종류"
  const [f, setF] = useState({ region: 'all', cats: [], source: 'all', winterOnly: true, mineOnly: false, q: '' });
  const [drop, setDrop] = useState(null); // 펼친 목록: 'region' | 'cat' | null

  // 장소: 제주 방은 앱 파일의 목록, 전국 방은 이 방 사람들이 직접 추가한 곳
  const loadPlaces = useCallback(async () => {
    try {
      if (free) {
        const xs = await api.tripPlaces(trip.id);
        setPlaces(xs.map((p) => ({ ...p, region: regionOf(p.address) })));
        return xs;
      }
      const m = await import('../data/jeju_places.json');
      setPlaces(m.default.map((p) => ({ ...p, season: season(p) })));
    } catch (e) {
      setError(e.message || '장소 목록을 불러오지 못했어요');
      setPlaces((x) => x || []);
    }
  }, [free, trip.id]);
  useEffect(() => { loadPlaces(); }, [loadPlaces]);

  // 전국 방: 검색해서 추가 / 지도를 길게 눌러 추가 / 지우기
  const center = useRef(null); // 지금 보고 있는 지도 가운데 (검색할 때 근처 먼저)
  const onCenter = useCallback((c) => { center.current = c; }, []);
  const [newAt, setNewAt] = useState(null); // 길게 누른 자리 { lat, lng }
  const addPlace = async (p) => {
    setBusy(true);
    setError('');
    try {
      const added = await api.addTripPlace(trip.id, p);
      await loadPlaces();
      setNewAt(null);
      setSelId(added.id);
      setTab('map');
      setFocus({ lat: added.lat, lng: added.lng, t: Date.now() });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const deletePlace = async (p) => {
    if (!window.confirm(`'${p.name}'을(를) 지울까요?\n모두가 고른 표시도 함께 지워지고, 일정은 남아요.`)) return;
    setBusy(true);
    try {
      await api.deleteTripPlace(p.id);
      setSelId(null);
      await Promise.all([loadPlaces(), loadPicks()]);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const onLongPress = useCallback((ll) => { if (free) setNewAt({ lat: ll.lat, lng: ll.lng }); }, [free]);

  const loadPicks = useCallback(() => api.tripPicks(trip.id).then(setPicks).catch((e) => setError(e.message)), [trip.id]);
  useEffect(() => { loadPicks(); }, [loadPicks]);

  // 사람별 여행 정보(이름·도착·떠남)와 숙소·고정 일정
  const [infos, setInfos] = useState([]);
  const [events, setEvents] = useState([]);
  const loadPlan = useCallback(
    () => Promise.all([api.tripMembers(trip.id), api.tripEvents(trip.id)])
      .then(([i, e]) => { setInfos(i); setEvents(e); })
      .catch((e) => setError(e.message)),
    [trip.id]
  );
  useEffect(() => { loadPlan(); }, [loadPlan]);
  // 탭을 바꿀 때마다 친구들이 바꾼 일정을 새로 불러온다
  useEffect(() => { if (tab === 'plan' || tab === 'map') loadPlan(); }, [tab, loadPlan]);

  // 여행방에 들어온 사람들 (미션 그룹과 상관없이 초대코드로 들어온 사람)
  const members = useMemo(() => infos.map((i) => ({ id: i.userId, nickname: i.nickname })), [infos]);
  // 여행에서 쓸 이름이 있으면 그 이름, 없으면 닉네임
  const names = useMemo(() => new Map(infos.map((i) => [i.userId, i.name || i.nickname])), [infos]);
  const nameOf = useCallback((id) => names.get(id) || '나간 사람', [names]);
  // 지금 여행방에 있는 사람이 고른 것만
  const pickMap = useMemo(() => {
    const m = new Map();
    picks.filter((p) => names.has(p.userId)).forEach((p) => {
      if (!m.has(p.placeId)) m.set(p.placeId, []);
      m.get(p.placeId).push({ ...p, nickname: names.get(p.userId) });
    });
    return m;
  }, [picks, names]);
  const levelOf = useCallback((id) => pickMap.get(id)?.find((p) => p.userId === user.id)?.level, [pickMap, user.id]);

  // 지역·종류를 뺀 나머지 조건 (펼친 목록의 "N곳" 숫자를 셀 때도 쓴다)
  const baseList = useMemo(() => {
    if (!places) return [];
    const q = f.q.trim();
    return places.filter((p) =>
      (f.source === 'all' || p.source === f.source || p.source === 'both') &&
      (!f.winterOnly || p.season !== 'off') &&
      (!f.mineOnly || levelOf(p.id)) &&
      (!q || `${p.name} ${p.detail || ''}`.includes(q))
    );
  }, [places, f.source, f.winterOnly, f.mineOnly, f.q, levelOf]);
  const inRegion = (p) => f.region === 'all' || p.region === f.region;
  const inCats = (p) => f.cats.length === 0 || f.cats.includes(p.cat);
  const visible = useMemo(
    () => baseList.filter((p) => (f.region === 'all' || p.region === f.region) && (f.cats.length === 0 || f.cats.includes(p.cat))),
    [baseList, f.region, f.cats]
  );
  // 지역별 수는 지금 고른 종류 안에서, 종류별 수는 지금 고른 지역 안에서 센다
  const regionCount = (r) => baseList.filter((p) => inCats(p) && (r === 'all' || p.region === r)).length;
  const catCount = (c) => baseList.filter((p) => inRegion(p) && p.cat === c).length;

  const byId = useMemo(() => new Map((places || []).map((p) => [p.id, p])), [places]);
  const selected = selId && byId.get(selId);

  const pick = async (placeId, level) => {
    setBusy(true);
    setError('');
    // 화면에 먼저 반영하고 저장한다
    setPicks((xs) => [...xs.filter((x) => !(x.userId === user.id && x.placeId === placeId)), ...(level ? [{ userId: user.id, placeId, level }] : [])]);
    try {
      await api.setTripPick(user.id, trip.id, placeId, level);
    } catch (e) {
      setError(e.message);
      loadPicks();
    } finally {
      setBusy(false);
    }
  };

  const setFilter = (patch) => setF((x) => ({ ...x, ...patch }));
  // 처음 누르면 그 종류만, 더 누르면 함께, 다시 누르면 빠지고, 하나도 안 남으면 전체로 돌아간다
  const toggleCat = (c) => setFilter({ cats: f.cats.includes(c) ? f.cats.filter((x) => x !== c) : [...f.cats, c] });
  // 버튼이 좁아서 하나면 "🍚 밥집", 여러 개면 아이콘만 ("🍚☕")
  const catLabel = f.cats.length === 0 ? '전체' : f.cats.length === 1 ? `${CAT[f.cats[0]].icon} ${CAT[f.cats[0]].label}` : f.cats.map((c) => CAT[c].icon).join('');
  const openPlace = (p) => {
    setSelId(p.id);
    if (p.lat) { setTab('map'); setFocus({ lat: p.lat, lng: p.lng, t: Date.now() }); }
  };
  const onSelect = useCallback((id) => setSelId(id), []);

  // 지도에 숙소 🏠 · 고정 일정 📌
  const planPins = useMemo(
    () => events.filter((e) => e.lat).map((e) => ({
      key: e.id, lat: e.lat, lng: e.lng, icon: e.kind === 'stay' ? '🏠' : '📌', title: e.title,
      sub: e.kind === 'stay' ? `${md(e.startAt)} ~ ${md(e.endAt)} 숙소` : `${md(e.startAt)} ${hm(e.startAt)}~${hm(e.endAt)}`,
    })),
    [events]
  );
  // 일정에서 "지도에서 보기" → 그 위치로 지도를 옮긴다
  const showOnMap = (x) => {
    if (x.cat) return openPlace(x); // 장소 목록의 장소
    setSelId(null);
    setTab('map');
    setFocus({ lat: x.lat, lng: x.lng, t: Date.now() });
  };
  const saveMember = async (v) => { await api.saveTripMember(user.id, trip.id, v); await loadPlan(); };
  const saveEvent = async (ev) => { await api.saveTripEvent(trip.id, ev); await loadPlan(); };
  const deleteEvent = async (id) => { await api.deleteTripEvent(id); await loadPlan(); };

  // 여행방 이름·방장이 바뀌면 화면에도 바로 반영 (⚙️ 설정 탭)
  const [room, setRoom] = useState(trip);

  const card = selected && (
    <PlaceCard
      key={selected.id}
      sheet={tab === 'map'}
      place={selected}
      myLevel={levelOf(selected.id)}
      pickers={pickMap.get(selected.id) || []}
      onPick={(lv) => pick(selected.id, lv)}
      onClose={() => setSelId(null)}
      onDelete={() => deletePlace(selected)}
      busy={busy}
    />
  );
  // 고른 곳 탭의 지역 묶음: 제주는 정해진 지역 순서, 전국 방은 장소 주소의 지역
  const regions = useMemo(() => (free ? [...new Set((places || []).map((p) => p.region))].sort() : REGIONS), [free, places]);

  // 내 목록: 나(또는 우리 모두)가 고른 곳을 지역별로
  const listed = useMemo(() => {
    if (!places) return [];
    return places.filter((p) => (listWho === 'me' ? levelOf(p.id) : pickMap.has(p.id)));
  }, [places, listWho, levelOf, pickMap]);
  const myCounts = LEVELS.map((l) => ({ ...l, n: (places || []).filter((p) => levelOf(p.id) === l.id).length }));

  return (
    <div className={`page with-tabs trip ${tab === 'chat' ? 'chat-open' : ''}`}>
      <header className="topbar">
        <button className="link back-link" onClick={onExit}>‹ 우리끼리</button>
        <h2>{room.name} <span className="muted small">{TRIP_DATES}</span></h2>
        <button className="link" onClick={() => setTab('settings')}>👥 {members.length}명</button>
      </header>

      {error && <div className="error">{error}</div>}
      {!places && <div className="center-screen muted">지도와 장소를 불러오는 중…</div>}

      {places && (
        <div style={{ display: tab === 'map' ? 'contents' : 'none' }}>
          {free && (
            <PlaceSearch
              places={places} center={center} busy={busy} onAdd={addPlace}
              onOpen={(p) => { setSelId(p.id); setFocus({ lat: p.lat, lng: p.lng, t: Date.now() }); }}
            />
          )}
          {!free && (
          <section className="card stack trip-filters">
            <input type="search" placeholder="장소 이름이나 메모로 찾기 (예: 노을, 흑돼지)" value={f.q} onChange={(e) => setFilter({ q: e.target.value })} />
            {/* 지역 · 종류: 누르면 아래로 목록이 펼쳐진다 */}
            <div className="trip-drops">
              <button className={`trip-drop-btn ${drop === 'region' ? 'open' : ''} ${f.region !== 'all' ? 'set' : ''}`} onClick={() => setDrop(drop === 'region' ? null : 'region')}>
                <span>📍 지역: <b>{f.region === 'all' ? '전체' : f.region}</b></span><span className="caret">▾</span>
              </button>
              <button className={`trip-drop-btn ${drop === 'cat' ? 'open' : ''} ${f.cats.length ? 'set' : ''}`} onClick={() => setDrop(drop === 'cat' ? null : 'cat')}>
                <span>🏷 종류: <b>{catLabel}</b></span><span className="caret">▾</span>
              </button>
            </div>
            {drop === 'region' && (
              <div className="trip-drop-list">
                {['all', ...REGIONS].map((r) => (
                  <button key={r} className={`trip-drop-item ${f.region === r ? 'on' : ''}`} onClick={() => { setFilter({ region: r }); setDrop(null); }}>
                    <span>{f.region === r ? '✓ ' : ''}{r === 'all' ? '전체 지역' : r}</span>
                    <span className="muted small">{regionCount(r)}곳</span>
                  </button>
                ))}
              </div>
            )}
            {drop === 'cat' && (
              <div className="trip-drop-list">
                <button className={`trip-drop-item ${f.cats.length === 0 ? 'on' : ''}`} onClick={() => setFilter({ cats: [] })}>
                  <span>{f.cats.length === 0 ? '✓ ' : ''}전체 종류</span>
                  <span className="muted small">{baseList.filter(inRegion).length}곳</span>
                </button>
                {Object.entries(CAT).map(([k, c]) => (
                  <button key={k} className={`trip-drop-item ${f.cats.includes(k) ? 'on' : ''}`} onClick={() => toggleCat(k)}>
                    <span>{f.cats.includes(k) ? '✓ ' : ''}{c.icon} {c.label}</span>
                    <span className="muted small">{catCount(k)}곳</span>
                  </button>
                ))}
                <button className="btn small trip-drop-done" onClick={() => setDrop(null)}>다 골랐어요</button>
              </div>
            )}
            <div className="chips-scroll">
              <button className={`chip ${f.winterOnly ? 'on' : ''}`} onClick={() => setFilter({ winterOnly: !f.winterOnly })}>❄️ 겨울에 갈 수 있는 곳만</button>
              <button className={`chip ${f.mineOnly ? 'on' : ''}`} onClick={() => setFilter({ mineOnly: !f.mineOnly })}>⭐ 내가 고른 곳만</button>
              {['all', 'naver', 'insta'].map((s) => (
                <button key={s} className={`chip ${f.source === s ? 'on' : ''}`} onClick={() => setFilter({ source: s })}>
                  {s === 'all' ? '저장 전체' : `${SOURCE[s]} 저장`}
                </button>
              ))}
            </div>
            <div className="muted small">지도에 <b>{visible.length}곳</b></div>
          </section>
          )}

          <TripMap
            places={visible} levelOf={levelOf} onSelect={onSelect} selId={selId} focus={focus} visible={tab === 'map'} planPins={planPins}
            free={free} onLongPress={onLongPress} onCenter={onCenter}
          />
          <p className="muted small center-text">
            {free
              ? '지도를 길게 누르면(컴퓨터는 오른쪽 클릭) 그 자리에 장소를 추가해요. 핀을 누르면 고르기 버튼이 올라와요.'
              : '핀을 누르면 장소 정보와 고르기 버튼이 아래에서 올라와요. 숫자 동그라미를 누르면 확대돼요.'}
          </p>
          {tab === 'map' && card}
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
          {regions.map((r) => {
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
                        <span>{CAT[p.cat].icon} {p.name}</span>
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

      {places && tab === 'plan' && (
        <TripSchedule
          user={user} members={members} nameOf={nameOf} infos={infos} events={events} places={places}
          onSaveMember={saveMember} onSaveEvent={saveEvent} onDeleteEvent={deleteEvent} onOpenPlace={showOnMap}
        />
      )}

      {places && tab === 'chat' && (
        <TripChat user={user} tripId={trip.id} nameOf={nameOf} places={places} onOpenPlace={openPlace} />
      )}

      {newAt && (
        <NewPlaceSheet at={newAt} busy={busy} onClose={() => setNewAt(null)} onAdd={(p) => addPlace({ ...p, ...newAt })} />
      )}

      {tab === 'settings' && (
        <TripSettings
          user={user} trip={room} infos={infos} nameOf={nameOf} onTripChange={setRoom} onReload={loadPlan}
          onLeft={onExit} onExit={onExit} renderGuide={renderGuide}
        />
      )}

      <nav className="tabs">
        {[['map', '🗺', '지도'], ['list', '⭐', '고른 곳'], ['plan', '📅', '일정'], ['chat', '💬', '채팅'], ['settings', '⚙️', '설정']].map(([id, icon, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
