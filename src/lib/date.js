// 모든 날짜는 한국 시간(KST) 기준 'YYYY-MM-DD' 문자열로 다룬다.
const fmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export const kstDate = (d = new Date()) => fmt.format(d);
export const todayKST = () => kstDate();
export const monthKST = (d = new Date()) => kstDate(d).slice(0, 7);

export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 다음 KST 자정까지 남은 밀리초 */
export function msUntilMidnightKST() {
  const kstNow = Date.now() + 9 * 3600e3;
  const next = (Math.floor(kstNow / 86400e3) + 1) * 86400e3;
  return next - kstNow;
}

export function formatCountdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** 'YYYY-MM' 의 다음 달 1일 → 'M월 1일' */
export function nextMonthLabel(ym) {
  const [, m] = ym.split('-').map(Number);
  return `${(m % 12) + 1}월 1일`;
}

/** 미션 시작일 (KST 'YYYY-MM-DD') */
export const missionStartDate = (mission) => kstDate(new Date(mission.createdAt));

/**
 * 하루의 상태
 *  done: 인증함 / missed: 지난날인데 안 함 / pending: 오늘인데 아직 / none: 미션 시작 전이거나 미래
 */
export function dayStatus(date, doneSet, startDate, today = todayKST()) {
  if (doneSet.has(date)) return 'done';
  if (date > today || date < startDate) return 'none';
  if (date === today) return 'pending';
  return 'missed';
}

/** 연속 달성 일수: 오늘 했으면 오늘부터, 아직이면 어제부터 거꾸로 센다 */
export function calcStreak(dates) {
  const set = new Set(dates);
  let d = todayKST();
  if (!set.has(d)) d = addDays(d, -1);
  let n = 0;
  while (set.has(d)) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}
