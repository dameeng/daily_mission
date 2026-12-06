// 여행 화면들이 같이 쓰는 값과 도우미
//
// 여행 날짜는 여행방마다 다르다 (🍊 제주 고정 방은 12/30~1/5, 새 방은 만들 때 정한 날짜).
// 여행 화면을 열 때 setTripDates(방) 을 부르면 아래 값들이 그 방 날짜로 바뀐다.
// (export let 은 바뀐 값이 import 한 쪽에도 그대로 보인다. 한 번에 여행방 하나만 열리므로 이렇게 둔다)
export let TRIP_DATES = '12/30 ~ 1/5';
// 여행 날짜 (마지막 날은 떠나는 날이라 숙소가 없다)
export let TRIP_DAYS = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'];
export let FIRST = `${TRIP_DAYS[0]}T00:00`;
export let LAST = `${TRIP_DAYS[TRIP_DAYS.length - 1]}T23:59`;
export let PRESETS = [];

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** '2027-03-01' ~ '2027-03-03' → ['2027-03-01', '2027-03-02', '2027-03-03'] */
export function daysBetween(start, end) {
  const out = [];
  const [y, m, d] = start.split('-').map(Number);
  for (let t = new Date(y, m - 1, d); ymd(t) <= end && out.length < 31; t.setDate(t.getDate() + 1)) out.push(ymd(t));
  return out;
}

/** 이 여행방의 날짜로 바꾼다 */
export function setTripDates(trip) {
  const jeju = (trip.kind || 'jeju') === 'jeju';
  TRIP_DAYS = jeju || !trip.startDate ? daysBetween('2026-12-30', '2027-01-05') : daysBetween(trip.startDate, trip.endDate);
  FIRST = `${TRIP_DAYS[0]}T00:00`;
  LAST = `${TRIP_DAYS[TRIP_DAYS.length - 1]}T23:59`;
  TRIP_DATES = `${md(TRIP_DAYS[0])} ~ ${md(TRIP_DAYS[TRIP_DAYS.length - 1])}`;
  PRESETS = jeju ? JEJU_PRESETS : [];
}

export const CAT = {
  tour: { label: '체험', icon: '🎡', color: '#e17055' },
  nature: { label: '자연', icon: '🌿', color: '#00a884' },
  food: { label: '밥집', icon: '🍚', color: '#e84393' },
  cafe: { label: '카페', icon: '☕', color: '#a0612d' },
  bar: { label: '술집', icon: '🍻', color: '#6c5ce7' },
  stay: { label: '숙소', icon: '🛏', color: '#0984e3' },
  shop: { label: '쇼핑', icon: '🛍', color: '#636e72' },
};

export const DAY_LOAD = { light: '가볍게', normal: '보통', full: '꽉 채우기' };

// 🍊 제주 방에서 자주 쓰는 고정 일정: 누르면 이름·날짜·시간·위치가 채워진다
const JEJU_PRESETS = [
  { key: 'halla', label: '⛰ 한라산 일출', title: '한라산 성판악 일출 산행', day: '2027-01-01', start: '03:00', end: '12:00', lat: 33.3849, lng: 126.6196, dayLoad: 'light' },
  { key: 'arrive', label: '🛬 공항 도착', title: '제주공항 도착', day: '2026-12-30', start: '14:00', end: '15:00', lat: 33.5113, lng: 126.493 },
  { key: 'leave', label: '🛫 공항 출발', title: '제주공항 출발', day: '2027-01-05', start: '18:00', end: '19:00', lat: 33.5113, lng: 126.493 },
  { key: 'car', label: '🚗 렌터카', title: '렌터카 받기', day: '2026-12-30', start: '15:00', end: '16:00', lat: 33.5052, lng: 126.4869 },
];
PRESETS = JEJU_PRESETS;

const DOW = ['일', '월', '화', '수', '목', '금', '토'];
/** '2027-01-01' → '1/1 (금)' */
export function dayLabel(day) {
  const [y, m, d] = day.split('-').map(Number);
  return `${m}/${d} (${DOW[new Date(y, m - 1, d).getDay()]})`;
}
export const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
export const hm = (s) => s.slice(11, 16);

/** 이 사람이 그날 제주에 있는지 (여행 날짜를 안 넣었으면 전체 기간에 있다고 본다) */
export function presentOn(info, day) {
  const a = (info?.arriveAt || FIRST).slice(0, 10);
  const l = (info?.leaveAt || LAST).slice(0, 10);
  return a <= day && day <= l;
}

/** 장소 이름 찾기 (이름이나 메모에 들어 있는 것, 숙소 먼저) */
export function searchPlaces(places, q, preferCat) {
  const s = q.trim();
  if (!s) return [];
  return places
    .filter((p) => p.name.includes(s) || (p.detail || '').includes(s))
    .sort((a, b) => (b.cat === preferCat) - (a.cat === preferCat) || a.name.length - b.name.length)
    .slice(0, 6);
}
