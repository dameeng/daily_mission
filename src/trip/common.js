// 제주 여행 화면들이 같이 쓰는 값과 도우미
export const TRIP_DATES = '12/30 ~ 1/5';
// 여행 날짜 (마지막 날은 떠나는 날이라 숙소가 없다)
export const TRIP_DAYS = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'];
export const FIRST = `${TRIP_DAYS[0]}T00:00`;
export const LAST = `${TRIP_DAYS[TRIP_DAYS.length - 1]}T23:59`;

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

// 자주 쓰는 고정 일정: 누르면 이름·날짜·시간·위치가 채워진다
export const PRESETS = [
  { key: 'halla', label: '⛰ 한라산 일출', title: '한라산 성판악 일출 산행', day: '2027-01-01', start: '03:00', end: '12:00', lat: 33.3849, lng: 126.6196, dayLoad: 'light' },
  { key: 'arrive', label: '🛬 공항 도착', title: '제주공항 도착', day: TRIP_DAYS[0], start: '14:00', end: '15:00', lat: 33.5113, lng: 126.493 },
  { key: 'leave', label: '🛫 공항 출발', title: '제주공항 출발', day: TRIP_DAYS[TRIP_DAYS.length - 1], start: '18:00', end: '19:00', lat: 33.5113, lng: 126.493 },
  { key: 'car', label: '🚗 렌터카', title: '렌터카 받기', day: TRIP_DAYS[0], start: '15:00', end: '16:00', lat: 33.5052, lng: 126.4869 },
];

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
