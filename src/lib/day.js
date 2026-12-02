// =====================================================================
// 한 사람의 "하루 상태" 계산 (미션 여러 개 + 휴일)
//   - 그날 해야 하는 미션 = 그날 이전에 만들었고, 그날 이후에 지운(또는 안 지운) 미션
//   - 전부 완료 → done / 휴일 → holiday / 오늘인데 아직 → pending
//   - 지난날 일부만 → partial (놓친 날로 침) / 하나도 안 함 → missed
//   - 방장이 무효 처리 → rejected (놓친 날로 침, 연속 기록 끊김)
//   - 연속 일수: 완료한 날을 센다. 휴일은 세지 않지만 끊기지도 않는다
// 서버의 missed_counts 함수와 같은 규칙이다.
// =====================================================================
import { todayKST, addDays, kstDate } from './date';

export const missionStart = (m) => kstDate(new Date(m.createdAt));
export const missionEnd = (m) => (m.deletedAt ? kstDate(new Date(m.deletedAt)) : null); // 이 날부터는 안 셈
export const activeOn = (m, d) => missionStart(m) <= d && (!m.deletedAt || missionEnd(m) > d);

/** 그 날짜가 속한 주의 월요일 (월~일 기준) */
export function weekStart(ymd) {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0=일
  return addDays(ymd, -((dow + 6) % 7));
}

export function memberDay(member, d, today = todayKST()) {
  const required = member.missions.filter((m) => activeOn(m, d));
  if (d > today) return { status: 'none', required, doneCount: 0 };
  if (member.holidaySet.has(d)) return { status: 'holiday', required, doneCount: 0 };
  if (required.length === 0) return { status: 'none', required, doneCount: 0 };
  const doneCount = required.filter((m) => member.doneSets[m.id]?.has(d)).length;
  // 방장이 무효 처리한 날은 인증과 상관없이 놓친 날
  if (member.rejectionByDay[d]) return { status: 'rejected', required, doneCount, rejection: member.rejectionByDay[d] };
  let status;
  if (doneCount === required.length) status = 'done';
  else if (d === today) status = 'pending';
  else status = doneCount > 0 ? 'partial' : 'missed';
  return { status, required, doneCount };
}

function streakOf(member, today) {
  let d = today;
  const first = memberDay(member, today, today).status;
  if (first !== 'done' && first !== 'holiday') d = addDays(today, -1);
  let n = 0;
  for (let i = 0; i < 400; i++, d = addDays(d, -1)) {
    const st = memberDay(member, d, today).status;
    if (st === 'done') n++;
    else if (st !== 'holiday') break;
  }
  return n;
}

/** 현황판 원본 데이터에 계산 결과를 붙인다 */
export function enrichMember(raw, today = todayKST()) {
  const doneSets = Object.fromEntries(Object.entries(raw.done || {}).map(([k, v]) => [k, new Set(v)]));
  const holidaySet = new Set(raw.holidays || []);
  const rejectionByDay = Object.fromEntries((raw.rejections || []).map((r) => [r.day, r]));
  const flagsByDay = {};
  for (const f of raw.flags || []) (flagsByDay[f.day] ||= []).push(f.flaggedBy);
  const member = {
    ...raw,
    doneSets,
    holidaySet,
    rejectionByDay, // 방장이 무효 처리한 날 { day: { reason, rejectedBy, createdAt } }
    flagsByDay, // 의심 표시 { day: [표시한 사람 id] }
    active: raw.missions.filter((m) => !m.deletedAt),
  };
  member.day = (d) => memberDay(member, d, today);
  member.today = member.day(today);
  member.streak = streakOf(member, today);
  member.holidayThisWeek = [...holidaySet].some((h) => weekStart(h) === weekStart(today));
  return member;
}
