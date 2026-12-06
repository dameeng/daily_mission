// =====================================================================
// 프로토타입용 가짜 백엔드 (브라우저 localStorage 에 저장)
// 함수 모양을 Supabase 버전과 똑같이 맞춰 두었으므로, 나중에 이 파일만
// supabaseApi.js 로 바꾸면 화면 코드는 그대로 쓸 수 있다.
// 규칙(자정 마감, 사진 필수, 월 1회 주제 변경)은 supabase/schema.sql 과 동일하게 검사한다.
// ※ 실제 서비스에서는 서버가 검사하므로 기기 시계를 바꿔도 우회할 수 없다.
// =====================================================================
import { todayKST, addDays, kstDate } from '../lib/date';
import { placeholderPhoto } from '../lib/image';
import { topicChangeStatus } from './rules';

const KEY = 'woorikkiri-db-v1';
const empty = () => ({
  users: [], groups: [], members: [], missions: [], checkins: [], penalties: [], results: [], holidays: [],
  comments: [], reactions: [], rejections: [], flags: [], notifications: [], tripPicks: [], session: null,
});
const EMOJIS = ['❤️', '👏', '🔥', '💪'];

export class ApiError extends Error {}

function load() {
  try {
    return { ...empty(), ...(JSON.parse(localStorage.getItem(KEY)) || {}) };
  } catch {
    return empty();
  }
}

function save(db) {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {
    throw new ApiError('저장 공간이 가득 찼어요 (프로토타입 한계). 설정에서 데이터를 초기화해 주세요.');
  }
}

const uid = () => crypto.randomUUID();
const wait = (v) => new Promise((r) => setTimeout(() => r(v), 100));

function run(fn, write = true) {
  try {
    const db = load();
    const result = fn(db);
    if (write) save(db);
    return wait(result);
  } catch (e) {
    return Promise.reject(e);
  }
}

// ----- 제주 여행 도우미 -----
const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
function tripName(db, tripId, userId) {
  const t = (db.tripMembers || []).find((m) => m.tripId === tripId && m.userId === userId);
  return t?.name || db.users.find((u) => u.id === userId)?.nickname || '누군가';
}
function tripSystem(db, tripId, userId, body) {
  db.tripMessages = db.tripMessages || [];
  db.tripMessages.push({ id: nextMsgId(db), tripId, userId, kind: 'system', body, placeId: null, createdAt: new Date().toISOString() });
}
const nextMsgId = (db) => Math.max(0, ...(db.tripMessages || []).map((m) => m.id)) + 1;

// 프로토타입 장소 검색용 예시 (실제 서비스는 카카오 검색)
const MOCK_PLACES = [
  { kakaoId: '11', name: '경복궁', cat: 'tour', category: '궁궐', address: '서울 종로구 사직로 161', lat: 37.5796, lng: 126.977 },
  { kakaoId: '12', name: '해운대해수욕장', cat: 'nature', category: '해수욕장', address: '부산 해운대구 우동', lat: 35.1587, lng: 129.1604 },
  { kakaoId: '13', name: '성심당 본점', cat: 'cafe', category: '제과,베이커리', address: '대전 중구 대종로480번길 15', lat: 36.3276, lng: 127.4273 },
  { kakaoId: '14', name: '전주한옥마을', cat: 'tour', category: '관광명소', address: '전북 전주시 완산구 기린대로 99', lat: 35.8147, lng: 127.1526 },
  { kakaoId: '15', name: '안목해변', cat: 'nature', category: '해수욕장', address: '강원 강릉시 견소동', lat: 37.7718, lng: 128.9476 },
  { kakaoId: '16', name: '불국사', cat: 'tour', category: '절', address: '경북 경주시 불국로 385', lat: 35.7901, lng: 129.3321 },
  { kakaoId: '17', name: '여수 낭만포차거리', cat: 'bar', category: '술집', address: '전남 여수시 하멜로 102', lat: 34.7397, lng: 127.7365 },
  { kakaoId: '18', name: '해운대 암소갈비집', cat: 'food', category: '육류,고기', address: '부산 해운대구 중동2로10번길 32-10', lat: 35.1631, lng: 129.1636 },
];

function makeCode(db) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (db.groups.some((g) => g.inviteCode === code));
  return code;
}

const PHOTO_MODES = ['single', 'start_end', 'multi'];
const MAX_MISSIONS = 3;
const MAX_MULTI_PHOTOS = 4; // 여러 장 인증: 하루 최대

function checkMinPhotos(n) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_MULTI_PHOTOS) throw new ApiError(`최소 장수는 1~${MAX_MULTI_PHOTOS}장 중에서 골라 주세요`);
  return n;
}

/** 여러 장 인증의 완료 상태 다시 계산: 최소 장수를 채우면 첫 사진이 대표 사진(=완료) */
function refreshMulti(db, c) {
  const m = db.missions.find((x) => x.id === c.missionId);
  const min = m?.minPhotos || 1;
  if (c.photos.length === 0) {
    db.checkins = db.checkins.filter((x) => x.id !== c.id);
    return null;
  }
  if (c.photos.length >= min) {
    if (!c.photo) notify(db, 'done', c);
    c.photo = c.photos[0].photo;
    c.completedAt = c.completedAt || new Date().toISOString();
  } else {
    c.photo = null;
    c.completedAt = null;
  }
  return c;
}

/**
 * 알림 만들기 (schema.sql 의 notify_checkin / notify_comment 와 같은 규칙)
 *   start: 친구가 시작 사진을 올림 / done: 친구가 미션 인증 완료 / comment: 내 사진에 댓글
 */
function notify(db, kind, checkin, comment) {
  const m = db.missions.find((x) => x.id === checkin.missionId);
  if (!m) return;
  if (kind !== 'comment' && db.notifications.some((n) => n.checkinId === checkin.id && n.kind === kind)) return;
  const actorId = kind === 'comment' ? comment.userId : checkin.userId;
  const name = db.users.find((u) => u.id === actorId)?.nickname || '누군가';
  const short = comment && (comment.body.length > 40 ? comment.body.slice(0, 40) + '…' : comment.body);
  const body = {
    start: `${name}님이 '${m.topic}'을(를) 시작했어요 🏃`,
    done: `${name}님이 '${m.topic}' 인증을 완료했어요 ✅`,
    comment: `${name}님이 내 '${m.topic}' 사진에 댓글: ${short}`,
  }[kind];
  const to = kind === 'comment'
    ? (checkin.userId === actorId ? [] : [checkin.userId])
    : db.members.filter((x) => x.groupId === m.groupId && x.userId !== actorId).map((x) => x.userId);
  const now = new Date().toISOString();
  to.forEach((recipient) =>
    db.notifications.push({ id: uid(), groupId: m.groupId, recipient, actor: actorId, kind, checkinId: checkin.id, body, createdAt: now, read: false })
  );
  db.notifications = db.notifications.slice(-300); // 프로토타입 저장 공간 아끼기
}

/** 오늘 내 여러 장 인증 (사진 고치기용) */
function myTodayMulti(db, userId, checkinId) {
  const c = db.checkins.find((x) => x.id === checkinId);
  if (!c || c.userId !== userId || !c.multi) throw new ApiError('내 여러 장 인증만 고칠 수 있어요');
  if (c.checkDate !== todayKST()) throw new ApiError('지난날 사진은 고칠 수 없어요');
  return c;
}

/** 그 날짜가 속한 주의 월요일 (월~일 기준) */
function weekStart(ymd) {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0=일
  return addDays(ymd, -((dow + 6) % 7));
}

/** 무효 처리·의심 표시는 오늘 포함 최근 7일 안의 날짜만 */
function checkJudgeWindow(day, msg) {
  const today = todayKST();
  if (!day || day > today || day < addDays(today, -7)) throw new ApiError(msg);
}

function checkTopic(topic, photoMode) {
  const t = topic.trim();
  if (!t) throw new ApiError('미션 주제를 입력해 주세요');
  if (t.length > 50) throw new ApiError('주제는 50자 이하로 해 주세요');
  if (!PHOTO_MODES.includes(photoMode)) throw new ApiError('인증 방식을 골라 주세요');
  return t;
}

/** 휴일인 날에는 인증할 수 없다 */
function checkNotHoliday(db, mission, userId) {
  const today = todayKST();
  if (db.holidays.some((h) => h.groupId === mission.groupId && h.userId === userId && h.date === today)) {
    throw new ApiError('오늘은 휴일이에요. 휴일을 취소하면 인증할 수 있어요');
  }
}
const MIN_DURATION_MS = 10 * 60e3; // 시작·끝 사이 최소 10분

function myMissionOrThrow(db, userId, missionId) {
  const m = db.missions.find((x) => x.id === missionId);
  if (!m || m.userId !== userId || m.deletedAt) throw new ApiError('내 미션에만 인증할 수 있어요');
  checkNotHoliday(db, m, userId);
  return m;
}
function checkPhoto(photo) {
  if (!photo || !photo.startsWith('data:image')) throw new ApiError('인증 사진은 필수예요');
}
/** 서버 missed_counts 함수와 같은 계산: 미션 시작일 이후 ~ 어제까지 중 완료 못 한 날 수 */
function mockMissedCounts(db, groupId, start, end) {
  if (!start || !end || start > end) throw new ApiError('기간을 다시 골라 주세요');
  const yesterday = addDays(todayKST(), -1);
  return db.members
    .filter((m) => m.groupId === groupId)
    .map((m) => {
      const missions = db.missions.filter((x) => x.groupId === groupId && x.userId === m.userId);
      if (missions.length === 0) return null;
      const user = db.users.find((u) => u.id === m.userId);
      const holidays = new Set(db.holidays.filter((h) => h.groupId === groupId && h.userId === m.userId).map((h) => h.date));
      const rejected = new Set(db.rejections.filter((r) => r.groupId === groupId && r.userId === m.userId).map((r) => r.day));
      const done = Object.fromEntries(
        missions.map((x) => [x.id, new Set(db.checkins.filter((c) => c.missionId === x.id && c.photo).map((c) => c.checkDate))])
      );
      const last = end < yesterday ? end : yesterday;
      let missed = 0;
      // 그날 해야 했던 미션 중 하나라도 완료가 아니면 놓친 날 (휴일 제외)
      for (let d = start; d <= last; d = addDays(d, 1)) {
        if (holidays.has(d)) continue;
        const required = missions.filter((x) => {
          const s = kstDate(new Date(x.createdAt));
          const e = x.deletedAt ? kstDate(new Date(x.deletedAt)) : null;
          return s <= d && (!e || e > d);
        });
        if (required.length && (rejected.has(d) || required.some((x) => !done[x.id].has(d)))) missed++;
      }
      return { userId: m.userId, name: user.nickname, missed };
    })
    .filter(Boolean);
}

/** userId 가 방장인 그룹은 가장 먼저 들어온 남은 멤버에게 방장을 넘긴다 */
function passOwnership(db, userId) {
  for (const g of db.groups.filter((x) => x.ownerId === userId)) {
    const next = db.members.find((m) => m.groupId === g.id && m.userId !== userId);
    if (next) g.ownerId = next.userId;
  }
}
function checkMemo(memo) {
  if (memo.length > 100) throw new ApiError('메모는 100자 이하로 해 주세요');
}

export const api = {
  mode: 'mock',

  // 프로토타입은 페이지 이동 없이 로그인하므로 구독할 이벤트가 없다
  onAuthChange: () => () => {},

  updateNickname: (userId, nickname) =>
    run((db) => {
      const u = db.users.find((x) => x.id === userId);
      u.nickname = nickname.trim();
      return u;
    }),

  currentUser: () =>
    run((db) => db.users.find((u) => u.id === db.session) || null, false),

  login: (nickname) =>
    run((db) => {
      const n = nickname.trim();
      if (!n) throw new ApiError('닉네임을 입력해 주세요');
      if (n.length > 20) throw new ApiError('닉네임은 20자 이하로 해 주세요');
      let u = db.users.find((x) => x.nickname === n);
      if (!u) {
        u = { id: uid(), nickname: n, createdAt: new Date().toISOString() };
        db.users.push(u);
      }
      db.session = u.id;
      return u;
    }),

  logout: () => run((db) => { db.session = null; }),

  listUsers: () => run((db) => db.users, false),

  myGroups: (userId) =>
    run(
      (db) =>
        db.members
          .filter((m) => m.userId === userId)
          .map((m) => db.groups.find((g) => g.id === m.groupId))
          .filter(Boolean),
      false
    ),

  createGroup: (userId, name) =>
    run((db) => {
      const n = name.trim();
      if (!n) throw new ApiError('그룹 이름을 입력해 주세요');
      const g = { id: uid(), name: n, inviteCode: makeCode(db), ownerId: userId, createdAt: new Date().toISOString() };
      db.groups.push(g);
      db.members.push({ groupId: g.id, userId, joinedAt: new Date().toISOString() });
      return g;
    }),

  joinGroup: (userId, code) =>
    run((db) => {
      const g = db.groups.find((x) => x.inviteCode === code.trim().toUpperCase());
      if (!g) throw new ApiError('초대코드를 찾을 수 없어요');
      if (!db.members.some((m) => m.groupId === g.id && m.userId === userId)) {
        db.members.push({ groupId: g.id, userId, joinedAt: new Date().toISOString() });
      }
      return g;
    }),

  /**
   * 그룹 현황판 원본 데이터 (화면에서 lib/day.js 의 enrichMember 로 하루 상태·연속 일수를 계산)
   * 멤버마다: 미션 전부(지운 것 포함), 미션별 완료 날짜, 오늘 인증, 휴일 날짜
   */
  board: (groupId) =>
    run((db) => {
      const today = todayKST();
      return db.members
        .filter((m) => m.groupId === groupId)
        .map((m) => {
          const user = db.users.find((u) => u.id === m.userId);
          const missions = db.missions
            .filter((x) => x.groupId === groupId && x.userId === m.userId)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          const ids = new Set(missions.map((x) => x.id));
          const mine = db.checkins.filter((c) => ids.has(c.missionId));
          const done = Object.fromEntries(
            missions.map((x) => [x.id, mine.filter((c) => c.missionId === x.id && c.photo).map((c) => c.checkDate)])
          );
          const todayCheckins = Object.fromEntries(mine.filter((c) => c.checkDate === today).map((c) => [c.missionId, c]));
          const holidays = db.holidays.filter((h) => h.groupId === groupId && h.userId === m.userId).map((h) => h.date);
          const rejections = db.rejections
            .filter((r) => r.groupId === groupId && r.userId === m.userId)
            .map((r) => ({ day: r.day, reason: r.reason, rejectedBy: r.rejectedBy, createdAt: r.createdAt }));
          const flags = db.flags
            .filter((f) => f.groupId === groupId && f.userId === m.userId)
            .map((f) => ({ day: f.day, flaggedBy: f.flaggedBy }));
          return { user, missions, done, todayCheckins, holidays, rejections, flags };
        });
    }, false),

  /** 미션 추가 (지운 미션 빼고 최대 3개, 추가한 날부터 집계) */
  addMission: (userId, groupId, topic, photoMode = 'single', minPhotos = 1) =>
    run((db) => {
      const t = checkTopic(topic, photoMode);
      checkMinPhotos(minPhotos);
      const active = db.missions.filter((x) => x.groupId === groupId && x.userId === userId && !x.deletedAt);
      if (active.length >= MAX_MISSIONS) throw new ApiError(`미션은 최대 ${MAX_MISSIONS}개까지 만들 수 있어요`);
      const m = { id: uid(), groupId, userId, topic: t, photoMode, minPhotos, topicChangedAt: null, deletedAt: null, history: [], createdAt: new Date().toISOString() };
      db.missions.push(m);
      return m;
    }),

  /**
   * 미션 고치기
   *  - 인증 방식: 언제든지 (오늘 진행 중인 시작·끝 인증이 있으면 끝낸 뒤에)
   *  - 주제: 미션마다 달력 기준 한 달에 한 번
   */
  updateMission: (userId, missionId, topic, photoMode, minPhotos) =>
    run((db) => {
      const t = checkTopic(topic, photoMode);
      const m = db.missions.find((x) => x.id === missionId);
      if (!m || m.userId !== userId) throw new ApiError('내 미션만 바꿀 수 있어요');
      if (m.deletedAt) throw new ApiError('지운 미션은 바꿀 수 없어요');
      const today = todayKST();
      const modeChanged = (m.photoMode || 'single') !== photoMode;
      const topicChanged = m.topic !== t;
      if (modeChanged) {
        if (db.checkins.some((c) => c.missionId === m.id && c.checkDate === today && !c.photo)) {
          throw new ApiError('오늘 아직 완료 전인 인증이 있어요. 완료한 뒤에 인증 방식을 바꿔 주세요');
        }
      }
      if (minPhotos !== undefined && minPhotos !== (m.minPhotos || 1)) {
        m.minPhotos = checkMinPhotos(minPhotos);
        const tc = db.checkins.find((c) => c.missionId === m.id && c.checkDate === today && c.multi);
        if (tc) refreshMulti(db, tc);
      }
      if (topicChanged) {
        const status = topicChangeStatus(m);
        if (!status.canChange) {
          throw new ApiError(`이 미션의 주제는 이번 달에 이미 바꿨어요. ${status.nextAvailable}부터 다시 바꿀 수 있어요.`);
        }
        m.history = [...(m.history || []), { topic: m.topic, photoMode: m.photoMode || 'single', until: new Date().toISOString() }];
        m.topicChangedAt = new Date().toISOString();
        m.topic = t;
      }
      m.photoMode = photoMode;
      return m;
    }),

  /** 미션 지우기: 지운 날짜만 적고 지난 기록은 남긴다 */
  deleteMission: (userId, missionId) =>
    run((db) => {
      const m = db.missions.find((x) => x.id === missionId);
      if (!m || m.userId !== userId || m.deletedAt) throw new ApiError('내 미션만 지울 수 있어요');
      m.deletedAt = new Date().toISOString();
    }),

  /** 여러 장 인증: 사진 한 장 추가 (하루 최대 4장, 사진마다 메모) */
  addMultiPhoto: (userId, missionId, photo, memo = '') =>
    run((db) => {
      const m = myMissionOrThrow(db, userId, missionId);
      if (m.photoMode !== 'multi') throw new ApiError('여러 장 인증 미션이 아니에요');
      checkPhoto(photo);
      checkMemo(memo);
      const today = todayKST();
      let c = db.checkins.find((x) => x.missionId === missionId && x.checkDate === today);
      if (!c) {
        c = { id: uid(), missionId, userId, checkDate: today, multi: true, photos: [], photo: null, memo: '', createdAt: new Date().toISOString() };
        db.checkins.push(c);
      }
      if (c.photos.length >= MAX_MULTI_PHOTOS) throw new ApiError(`사진은 하루 ${MAX_MULTI_PHOTOS}장까지 올릴 수 있어요`);
      c.photos.push({ id: uid(), photo, memo: memo.trim(), createdAt: new Date().toISOString() });
      return refreshMulti(db, c);
    }),

  /** 여러 장 인증: 사진 메모 고치기 (오늘만) */
  updateMultiPhotoMemo: (userId, checkinId, photoId, memo = '') =>
    run((db) => {
      checkMemo(memo);
      const c = myTodayMulti(db, userId, checkinId);
      const p = c.photos.find((x) => x.id === photoId);
      if (!p) throw new ApiError('사진을 찾을 수 없어요');
      p.memo = memo.trim();
    }),

  /** 여러 장 인증: 사진 지우기 (오늘만). 다 지우면 그날 인증도 없어진다 */
  deleteMultiPhoto: (userId, checkinId, photoId) =>
    run((db) => {
      const c = myTodayMulti(db, userId, checkinId);
      c.photos = c.photos.filter((x) => x.id !== photoId);
      return refreshMulti(db, c);
    }),

  /** 내 인증 메모 고치기 (언제든지, 사진·날짜는 그대로) */
  updateCheckinMemo: (userId, checkinId, memo = '') =>
    run((db) => {
      checkMemo(memo);
      const c = db.checkins.find((x) => x.id === checkinId);
      if (!c || c.userId !== userId) throw new ApiError('내 인증의 메모만 고칠 수 있어요');
      c.memo = memo.trim();
    }),

  // ----- 무효 처리 · 의심 표시 -----
  /** 방장이 멤버의 그날 전체를 무효 처리 (최근 7일, 사유는 선택) */
  rejectDay: (userId, groupId, targetId, day, reason = '') =>
    run((db) => {
      const g = db.groups.find((x) => x.id === groupId);
      if (!g || g.ownerId !== userId) throw new ApiError('방장만 무효 처리할 수 있어요');
      if (!db.members.some((m) => m.groupId === groupId && m.userId === targetId)) throw new ApiError('이 그룹의 멤버가 아니에요');
      checkJudgeWindow(day, '최근 7일 안의 날짜만 무효 처리할 수 있어요');
      if (db.holidays.some((h) => h.groupId === groupId && h.userId === targetId && h.date === day)) throw new ApiError('휴일인 날은 무효 처리할 수 없어요');
      if (reason.length > 100) throw new ApiError('사유는 100자 이하로 해 주세요');
      db.rejections = db.rejections.filter((r) => !(r.groupId === groupId && r.userId === targetId && r.day === day));
      db.rejections.push({ groupId, userId: targetId, day, rejectedBy: userId, reason: reason.trim() || null, createdAt: new Date().toISOString() });
    }),

  cancelReject: (userId, groupId, targetId, day) =>
    run((db) => {
      const g = db.groups.find((x) => x.id === groupId);
      if (!g || g.ownerId !== userId) throw new ApiError('방장만 무효를 취소할 수 있어요');
      checkJudgeWindow(day, '최근 7일 안의 날짜만 취소할 수 있어요');
      db.rejections = db.rejections.filter((r) => !(r.groupId === groupId && r.userId === targetId && r.day === day));
    }),

  /** 의심 표시 누르기 / 다시 누르면 취소 (본인 제외, 최근 7일) */
  toggleFlag: (userId, groupId, targetId, day) =>
    run((db) => {
      if (!db.members.some((m) => m.groupId === groupId && m.userId === userId)) throw new ApiError('그룹 멤버만 쓸 수 있어요');
      if (targetId === userId) throw new ApiError('내 인증에는 의심 표시를 할 수 없어요');
      checkJudgeWindow(day, '최근 7일 안의 날짜만 의심 표시를 할 수 있어요');
      const i = db.flags.findIndex((f) => f.groupId === groupId && f.userId === targetId && f.day === day && f.flaggedBy === userId);
      if (i >= 0) db.flags.splice(i, 1);
      else db.flags.push({ groupId, userId: targetId, day, flaggedBy: userId, createdAt: new Date().toISOString() });
    }),

  /** 오늘을 휴일로 (한 주 월~일에 한 번, 당일만, 오늘 인증한 게 없을 때) */
  useHoliday: (userId, groupId) =>
    run((db) => {
      const today = todayKST();
      const mine = db.missions.filter((x) => x.groupId === groupId && x.userId === userId);
      if (!mine.some((x) => !x.deletedAt)) throw new ApiError('미션이 있어야 휴일을 쓸 수 있어요');
      const hs = db.holidays.filter((h) => h.groupId === groupId && h.userId === userId);
      if (hs.some((h) => h.date === today)) throw new ApiError('오늘은 이미 휴일이에요');
      const ids = new Set(mine.map((x) => x.id));
      if (db.checkins.some((c) => ids.has(c.missionId) && c.checkDate === today)) throw new ApiError('오늘 이미 인증해서 휴일을 쓸 수 없어요');
      const week = weekStart(today);
      if (hs.some((h) => weekStart(h.date) === week)) throw new ApiError('이번 주(월~일)에는 이미 휴일을 썼어요');
      db.holidays.push({ groupId, userId, date: today, createdAt: new Date().toISOString() });
      return today;
    }),

  /** 오늘 쓴 휴일 취소 */
  cancelHoliday: (userId, groupId) =>
    run((db) => {
      const today = todayKST();
      const before = db.holidays.length;
      db.holidays = db.holidays.filter((h) => !(h.groupId === groupId && h.userId === userId && h.date === today));
      if (db.holidays.length === before) throw new ApiError('오늘 쓴 휴일이 없어요');
    }),

  // ----- 댓글 · 응원 -----
  comments: (checkinId) =>
    run(
      (db) =>
        db.comments
          .filter((c) => c.checkinId === checkinId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((c) => ({ ...c, nickname: db.users.find((u) => u.id === c.userId)?.nickname || '알 수 없음' })),
      false
    ),

  addComment: (userId, checkinId, body) =>
    run((db) => {
      const b = body.trim();
      if (!b) throw new ApiError('댓글을 입력해 주세요');
      if (b.length > 200) throw new ApiError('댓글은 200자 이하로 해 주세요');
      const comment = { id: uid(), checkinId, userId, body: b, createdAt: new Date().toISOString() };
      db.comments.push(comment);
      const ch = db.checkins.find((x) => x.id === checkinId);
      if (ch) notify(db, 'comment', ch, comment);
    }),

  // ----- 제주 여행방 (미션 그룹과 따로, 초대코드로 참여) -----
  myTrips: () =>
    run((db) => {
      const mine = new Set((db.tripMembers || []).filter((m) => m.userId === db.session).map((m) => m.tripId));
      return (db.trips || []).filter((t) => mine.has(t.id)).map((t) => ({
        ...t, memberCount: db.tripMembers.filter((m) => m.tripId === t.id).length,
      }));
    }, false),

  createTrip: (userId, name, startDate, endDate) =>
    run((db) => {
      const n = name.trim();
      if (!n) throw new ApiError('여행방 이름을 입력해 주세요');
      if (!startDate || !endDate) throw new ApiError('여행 날짜를 정해 주세요');
      if (endDate < startDate) throw new ApiError('끝나는 날이 시작하는 날보다 빨라요');
      if ((new Date(endDate) - new Date(startDate)) / 86400e3 > 30) throw new ApiError('여행은 31일까지 정할 수 있어요');
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code;
      do code = Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      while ((db.trips || []).some((t) => t.inviteCode === code));
      const t = { id: uid(), name: n.slice(0, 30), inviteCode: code, ownerId: userId, kind: 'free', startDate, endDate };
      db.trips = [...(db.trips || []), t];
      db.tripMembers = [...(db.tripMembers || []), { tripId: t.id, userId, name: null, arriveAt: null, leaveAt: null }];
      return t;
    }),

  joinTrip: (userId, code) =>
    run((db) => {
      const t = (db.trips || []).find((x) => x.inviteCode === code.trim().toUpperCase());
      if (!t) throw new ApiError('여행 초대코드를 찾을 수 없어요');
      if (!(db.tripMembers || []).some((m) => m.tripId === t.id && m.userId === userId)) {
        db.tripMembers = [...(db.tripMembers || []), { tripId: t.id, userId, name: null, arriveAt: null, leaveAt: null }];
        tripSystem(db, t.id, userId, `${tripName(db, t.id, userId)}님이 여행방에 들어왔어요`);
      }
      if (!t.ownerId) t.ownerId = userId; // 방장이 없는 방(고정 방)은 처음 들어온 사람이 방장
      return { ...t };
    }),

  leaveTrip: (userId, tripId) =>
    run((db) => {
      if (!(db.tripMembers || []).some((m) => m.tripId === tripId && m.userId === userId)) return;
      tripSystem(db, tripId, userId, `${tripName(db, tripId, userId)}님이 여행방을 나갔어요`);
      db.tripPicks = db.tripPicks.filter((p) => !(p.tripId === tripId && p.userId === userId));
      db.tripMembers = db.tripMembers.filter((m) => !(m.tripId === tripId && m.userId === userId));
      // 모두 나가도 방은 남긴다. 방장이 나가면 다음 사람(없으면 비움)
      const left = db.tripMembers.filter((m) => m.tripId === tripId);
      db.trips = db.trips.map((t) => (t.id === tripId && t.ownerId === userId ? { ...t, ownerId: left[0]?.userId || null } : t));
    }),

  renameTrip: (userId, tripId, name) =>
    run((db) => {
      const t = (db.trips || []).find((x) => x.id === tripId);
      if (t?.ownerId !== userId) throw new ApiError('방장만 여행방 이름을 바꿀 수 있어요');
      const n = name.trim();
      if (!n) throw new ApiError('여행방 이름을 입력해 주세요');
      t.name = n.slice(0, 30);
      return { ...t };
    }),

  transferTripOwner: (userId, tripId, toUserId) =>
    run((db) => {
      const t = (db.trips || []).find((x) => x.id === tripId);
      if (t?.ownerId !== userId) throw new ApiError('방장만 방장을 넘길 수 있어요');
      if (!db.tripMembers.some((m) => m.tripId === tripId && m.userId === toUserId)) throw new ApiError('이 여행방 사람에게만 넘길 수 있어요');
      t.ownerId = toUserId;
      return { ...t };
    }),

  kickTripMember: (userId, tripId, targetId) =>
    run((db) => {
      const t = (db.trips || []).find((x) => x.id === tripId);
      if (t?.ownerId !== userId) throw new ApiError('방장만 내보낼 수 있어요');
      if (targetId === userId) throw new ApiError('나 자신은 내보낼 수 없어요. 여행방 나가기를 이용해 주세요');
      tripSystem(db, tripId, userId, `${tripName(db, tripId, targetId)}님이 여행방에서 나갔어요`);
      db.tripPicks = db.tripPicks.filter((p) => !(p.tripId === tripId && p.userId === targetId));
      db.tripMembers = db.tripMembers.filter((m) => !(m.tripId === tripId && m.userId === targetId));
    }),

  /** 여행방에 직접 추가한 장소 (전국 여행방) */
  tripPlaces: (tripId) => run((db) => (db.tripPlaces || []).filter((p) => p.tripId === tripId), false),

  addTripPlace: (tripId, p) =>
    run((db) => {
      const name = p.name?.trim();
      if (!name) throw new ApiError('장소 이름을 입력해 주세요');
      const row = {
        id: 'u' + uid().replace(/-/g, ''), tripId, name: name.slice(0, 60), cat: p.cat || 'tour', address: p.address || null,
        lat: p.lat, lng: p.lng, kakaoId: p.kakaoId || null, detail: p.memo?.trim() || null, createdBy: db.session, custom: true,
      };
      db.tripPlaces = [...(db.tripPlaces || []), row];
      return row;
    }),

  deleteTripPlace: (id) =>
    run((db) => {
      const p = (db.tripPlaces || []).find((x) => x.id === id);
      if (!p) return;
      db.tripPlaces = db.tripPlaces.filter((x) => x.id !== id);
      db.tripPicks = db.tripPicks.filter((x) => !(x.tripId === p.tripId && x.placeId === id));
      db.tripEvents = (db.tripEvents || []).map((e) => (e.tripId === p.tripId && e.placeId === id ? { ...e, placeId: null } : e));
    }),

  /** 프로토타입은 카카오 대신 몇 군데 예시 장소에서 찾는다 (없으면 지도 가운데 근처에 가짜 결과) */
  searchKakao: (q, near) =>
    wait(null).then(() => {
      const s = q.trim();
      if (!s) throw new ApiError('검색어를 넣어 주세요');
      const hits = MOCK_PLACES.filter((p) => p.name.includes(s) || p.address.includes(s));
      if (hits.length) return hits;
      const c = near || { lat: 37.5665, lng: 126.978 };
      return [1, 2, 3].map((i) => ({
        kakaoId: String(9000 + i), name: `${s} ${['본점', '2호점', '역점'][i - 1]}`, cat: 'food', category: '음식점',
        address: '프로토타입 예시 주소', lat: c.lat + i * 0.004, lng: c.lng + i * 0.004,
      }));
    }),

  tripPicks: (tripId) =>
    run((db) => db.tripPicks.filter((p) => p.tripId === tripId).map(({ userId, placeId, level }) => ({ userId, placeId, level })), false),

  setTripPick: (userId, tripId, placeId, level) =>
    run((db) => {
      if (level && !['must', 'good', 'maybe'].includes(level)) throw new ApiError('고르기 단계가 올바르지 않아요');
      db.tripPicks = db.tripPicks.filter((p) => !(p.tripId === tripId && p.userId === userId && p.placeId === placeId));
      if (level) db.tripPicks.push({ tripId, userId, placeId, level });
    }),

  tripMembers: (tripId) =>
    run((db) => (db.tripMembers || []).filter((m) => m.tripId === tripId).map(({ tripId: _t, ...m }) => ({
      ...m, nickname: db.users.find((u) => u.id === m.userId)?.nickname || '알 수 없음',
    })), false),

  saveTripMember: (userId, tripId, { name, arriveAt, leaveAt }) =>
    run((db) => {
      const n = name?.trim() || null;
      if (n && n.length > 10) throw new ApiError('이름은 10자까지 쓸 수 있어요');
      if (arriveAt && leaveAt && arriveAt > leaveAt) throw new ApiError('떠나는 시각이 도착보다 빨라요');
      const old = (db.tripMembers || []).find((m) => m.tripId === tripId && m.userId === userId);
      if (!old) throw new ApiError('이 여행방 사람이 아니에요');
      db.tripMembers = db.tripMembers.map((m) => (m === old ? { ...m, name: n, arriveAt: arriveAt || null, leaveAt: leaveAt || null } : m));
      if (arriveAt && leaveAt && (old.arriveAt !== arriveAt || old.leaveAt !== leaveAt)) {
        tripSystem(db, tripId, userId, `${tripName(db, tripId, userId)}님이 여행 날짜를 ${md(arriveAt)} ${arriveAt.slice(11)} ~ ${md(leaveAt)} ${leaveAt.slice(11)}로 정했어요`);
      }
    }),

  tripEvents: (tripId) =>
    run((db) => (db.tripEvents || []).filter((e) => e.tripId === tripId).sort((a, b) => a.startAt.localeCompare(b.startAt)), false),

  saveTripEvent: (tripId, ev) =>
    run((db) => {
      const title = ev.title?.trim();
      if (!title) throw new ApiError('이름을 입력해 주세요');
      if (title.length > 40) throw new ApiError('이름은 40자까지 쓸 수 있어요');
      if (ev.startAt > ev.endAt) throw new ApiError('끝나는 시각이 시작보다 빨라요');
      const me = db.session;
      db.tripEvents = db.tripEvents || [];
      const row = { ...ev, title, memo: ev.memo?.trim() || null, tripId };
      if (ev.id) {
        db.tripEvents = db.tripEvents.map((e) => (e.id === ev.id ? { ...e, ...row } : e));
      } else {
        row.id = uid();
        row.createdBy = me;
        db.tripEvents.push(row);
      }
      tripSystem(db, tripId, me, `${tripName(db, tripId, me)}님이 ${md(row.startAt)} ${row.kind === 'stay' ? '숙소' : '일정'} "${title}"을(를) ${ev.id ? '바꿨어요' : '추가했어요'}`);
    }),

  deleteTripEvent: (id) =>
    run((db) => {
      const e = (db.tripEvents || []).find((x) => x.id === id);
      if (!e) return;
      db.tripEvents = db.tripEvents.filter((x) => x.id !== id);
      tripSystem(db, e.tripId, db.session, `${tripName(db, e.tripId, db.session)}님이 ${md(e.startAt)} ${e.kind === 'stay' ? '숙소' : '일정'} "${e.title}"을(를) 지웠어요`);
    }),

  tripMessages: (tripId) => run((db) => (db.tripMessages || []).filter((m) => m.tripId === tripId).slice(-200), false),

  sendTripMessage: (userId, tripId, body, placeId) =>
    run((db) => {
      const b = body.trim();
      if (!b) throw new ApiError('메시지를 입력해 주세요');
      db.tripMessages = db.tripMessages || [];
      db.tripMessages.push({ id: nextMsgId(db), tripId, userId, kind: 'text', body: b.slice(0, 1000), placeId: placeId || null, createdAt: new Date().toISOString() });
    }),

  /** 프로토타입은 실시간 대신 2초마다 새 메시지를 확인한다 (다른 탭에서 사용자를 바꿔 보낸 것도 보이게) */
  subscribeTripMessages: (tripId, onNew) => {
    let last = Math.max(0, ...(load().tripMessages || []).filter((m) => m.tripId === tripId).map((m) => m.id));
    const t = setInterval(() => {
      (load().tripMessages || []).filter((m) => m.tripId === tripId && m.id > last).forEach((m) => { last = m.id; onNew(m); });
    }, 2000);
    return () => clearInterval(t);
  },

  // ----- 알림 -----
  notifications: (userId, groupId) =>
    run(
      (db) =>
        db.notifications
          .filter((n) => n.recipient === userId && n.groupId === groupId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 50),
      false
    ),

  markNotificationsRead: (userId, groupId) =>
    run((db) => {
      db.notifications.forEach((n) => { if (n.recipient === userId && n.groupId === groupId) n.read = true; });
    }),

  // 프로토타입에서는 휴대폰 푸시를 보낼 서버가 없다
  pushPublicKey: () => Promise.reject(new ApiError('프로토타입에서는 휴대폰 푸시를 쓸 수 없어요')),
  savePushSubscription: () => Promise.reject(new ApiError('프로토타입에서는 휴대폰 푸시를 쓸 수 없어요')),
  deletePushSubscription: () => wait(),
  pushPrefs: () => wait(null),

  /** 내가 쓴 댓글, 또는 내 사진에 달린 댓글만 지울 수 있다 */
  deleteComment: (userId, commentId) =>
    run((db) => {
      const c = db.comments.find((x) => x.id === commentId);
      const ch = c && db.checkins.find((x) => x.id === c.checkinId);
      if (!c || (c.userId !== userId && ch?.userId !== userId)) throw new ApiError('지울 수 없는 댓글이에요');
      db.comments = db.comments.filter((x) => x.id !== commentId);
    }),

  reactions: (checkinId) => run((db) => db.reactions.filter((r) => r.checkinId === checkinId), false),

  /** 응원 이모지 누르기 / 다시 누르면 취소 */
  toggleReaction: (userId, checkinId, emoji) =>
    run((db) => {
      if (!EMOJIS.includes(emoji)) throw new ApiError('응원 이모지를 골라 주세요');
      const i = db.reactions.findIndex((r) => r.checkinId === checkinId && r.userId === userId && r.emoji === emoji);
      if (i >= 0) db.reactions.splice(i, 1);
      else db.reactions.push({ checkinId, userId, emoji, createdAt: new Date().toISOString() });
    }),

  /** 사진별 댓글 수와 응원 수 */
  socialCounts: (checkinIds) =>
    run(
      (db) =>
        Object.fromEntries(
          checkinIds.map((id) => [
            id,
            { comments: db.comments.filter((c) => c.checkinId === id).length, reactions: db.reactions.filter((r) => r.checkinId === id).length },
          ])
        ),
      false
    ),

  /** 내 사진에 since 이후 다른 사람이 단 댓글 (오늘 탭 "새 댓글" 표시용) */
  newComments: (userId, groupId, since) =>
    run((db) => {
      const missions = db.missions.filter((m) => m.groupId === groupId && m.userId === userId);
      const mine = db.checkins.filter((c) => missions.some((m) => m.id === c.missionId));
      return db.comments
        .filter((c) => c.userId !== userId && c.createdAt > since && mine.some((ch) => ch.id === c.checkinId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((c) => {
          const checkin = mine.find((ch) => ch.id === c.checkinId);
          return {
            ...c,
            nickname: db.users.find((u) => u.id === c.userId)?.nickname || '알 수 없음',
            checkin,
            topic: missions.find((m) => m.id === checkin.missionId)?.topic || '',
          };
        });
    }, false),

  /** 한 사람의 이 그룹 인증 전부 (지운 미션 포함, 사진 포함) */
  memberCheckins: (groupId, userId) =>
    run((db) => {
      const ids = new Set(db.missions.filter((x) => x.groupId === groupId && x.userId === userId).map((x) => x.id));
      return db.checkins.filter((c) => ids.has(c.missionId));
    }, false),

  /** 사진 1장 인증: 사진 필수, 하루 1회, 날짜는 오늘(KST)로 고정 */
  checkIn: (userId, missionId, photo, memo = '') =>
    run((db) => {
      const m = myMissionOrThrow(db, userId, missionId);
      if ((m.photoMode || 'single') !== 'single') throw new ApiError('사진 1장 미션이 아니에요. 미션의 인증 방식을 확인해 주세요');
      checkPhoto(photo);
      checkMemo(memo);
      const checkDate = todayKST();
      if (db.checkins.some((c) => c.missionId === missionId && c.checkDate === checkDate)) {
        throw new ApiError('오늘은 이미 인증했어요');
      }
      const now = new Date().toISOString();
      const c = { id: uid(), missionId, userId, checkDate, photo, memo: memo.trim(), createdAt: now, completedAt: now };
      db.checkins.push(c);
      notify(db, 'done', c);
      return c;
    }),

  /** 시작·끝 2장 인증의 시작 사진 */
  startCheckIn: (userId, missionId, photo, memo = '') =>
    run((db) => {
      const m = myMissionOrThrow(db, userId, missionId);
      if (m.photoMode !== 'start_end') throw new ApiError('시작·끝 2장 미션이 아니에요');
      checkPhoto(photo);
      checkMemo(memo);
      const checkDate = todayKST();
      if (db.checkins.some((c) => c.missionId === missionId && c.checkDate === checkDate)) {
        throw new ApiError('오늘은 이미 시작했어요');
      }
      const now = new Date().toISOString();
      // 시작할 때 "무슨 운동을 하는지" 메모를 남길 수 있다. 끝 사진을 올릴 때 이어서 고칠 수 있다
      const c = { id: uid(), missionId, userId, checkDate, photo: null, startPhoto: photo, startedAt: now, memo: memo.trim(), createdAt: now };
      db.checkins.push(c);
      notify(db, 'start', c);
      return c;
    }),

  /** 시작·끝 2장 인증의 끝 사진: 같은 날, 시작하고 10분 뒤부터 */
  finishCheckIn: (userId, checkinId, photo, memo = '') =>
    run((db) => {
      const c = db.checkins.find((x) => x.id === checkinId);
      if (!c || c.userId !== userId) throw new ApiError('내 인증만 바꿀 수 있어요');
      if (c.photo) throw new ApiError('이미 완료한 인증이에요');
      if (c.checkDate !== todayKST()) throw new ApiError('자정이 지나서 끝 사진을 올릴 수 없어요');
      if (Date.now() - new Date(c.startedAt).getTime() < MIN_DURATION_MS) {
        throw new ApiError('시작하고 10분이 지나야 끝 사진을 올릴 수 있어요');
      }
      checkPhoto(photo);
      checkMemo(memo);
      c.photo = photo;
      c.memo = memo.trim();
      c.completedAt = new Date().toISOString();
      notify(db, 'done', c);
      return c;
    }),

  /** 그룹 나가기: 그 그룹의 내 미션과 기록을 지운다. 마지막 사람이면 그룹도 지운다 */
  leaveGroup: (userId, groupId) =>
    run((db) => {
      const mine = db.missions.filter((m) => m.groupId === groupId && m.userId === userId).map((m) => m.id);
      db.checkins = db.checkins.filter((c) => !mine.includes(c.missionId));
      db.missions = db.missions.filter((m) => !mine.includes(m.id));
      db.rejections = db.rejections.filter((r) => !(r.groupId === groupId && r.userId === userId));
      db.flags = db.flags.filter((f) => !(f.groupId === groupId && (f.userId === userId || f.flaggedBy === userId)));
      db.members = db.members.filter((m) => !(m.groupId === groupId && m.userId === userId));
      if (!db.members.some((m) => m.groupId === groupId)) db.groups = db.groups.filter((g) => g.id !== groupId);
      else passOwnership(db, userId);
    }),

  /** 방장이 멤버 내보내기: 그 멤버의 이 그룹 미션과 기록도 지운다 */
  kickMember: (userId, groupId, targetId) =>
    run((db) => {
      const g = db.groups.find((x) => x.id === groupId);
      if (!g || g.ownerId !== userId) throw new ApiError('방장만 멤버를 내보낼 수 있어요');
      if (targetId === userId) throw new ApiError('나 자신은 내보낼 수 없어요. 그룹 나가기를 이용해 주세요');
      const mine = db.missions.filter((m) => m.groupId === groupId && m.userId === targetId).map((m) => m.id);
      db.checkins = db.checkins.filter((c) => !mine.includes(c.missionId));
      db.missions = db.missions.filter((m) => !mine.includes(m.id));
      db.rejections = db.rejections.filter((r) => !(r.groupId === groupId && r.userId === targetId));
      db.flags = db.flags.filter((f) => !(f.groupId === groupId && (f.userId === targetId || f.flaggedBy === targetId)));
      db.members = db.members.filter((m) => !(m.groupId === groupId && m.userId === targetId));
    }),

  /** 방장 넘기기 */
  transferOwner: (userId, groupId, targetId) =>
    run((db) => {
      const g = db.groups.find((x) => x.id === groupId);
      if (!g || g.ownerId !== userId) throw new ApiError('방장만 방장을 넘길 수 있어요');
      if (!db.members.some((m) => m.groupId === groupId && m.userId === targetId)) throw new ApiError('이 그룹의 멤버에게만 넘길 수 있어요');
      g.ownerId = targetId;
      return g;
    }),

  // ----- 벌칙 룰렛 -----
  penalties: (groupId) => run((db) => db.penalties.filter((p) => p.groupId === groupId), false),

  addPenalty: (userId, groupId, title) =>
    run((db) => {
      const t = title.trim();
      if (!t) throw new ApiError('벌칙을 입력해 주세요');
      if (t.length > 30) throw new ApiError('벌칙은 30자 이하로 해 주세요');
      const p = { id: uid(), groupId, title: t, createdBy: userId, createdAt: new Date().toISOString() };
      db.penalties.push(p);
      return p;
    }),

  deletePenalty: (_userId, penaltyId) =>
    run((db) => { db.penalties = db.penalties.filter((p) => p.id !== penaltyId); }),

  /** 기간 안에서 멤버별 놓친 날 수 (미션 시작일 이후, 어제까지) */
  missedCounts: (groupId, start, end) =>
    run((db) => mockMissedCounts(db, groupId, start, end), false),

  /** 룰렛 돌리기 (방장만): 사람을 뽑고 벌칙을 뽑아 기록 */
  spinRoulette: (userId, groupId, start, end, mode) =>
    run((db) => {
      const g = db.groups.find((x) => x.id === groupId);
      if (!g || g.ownerId !== userId) throw new ApiError('룰렛은 방장만 돌릴 수 있어요');
      const cands = mockMissedCounts(db, groupId, start, end);
      const max = Math.max(0, ...cands.map((c) => c.missed));
      const base = { id: uid(), groupId, periodStart: start, periodEnd: end, mode, spunBy: userId, createdAt: new Date().toISOString() };
      if (max === 0) {
        const r = { ...base, loserId: null, loserName: null, penaltyTitle: null, candidates: cands };
        db.results.push(r);
        return r;   // 모두 성공
      }
      const pens = db.penalties.filter((p) => p.groupId === groupId);
      if (pens.length === 0) throw new ApiError('벌칙을 먼저 하나 이상 등록해 주세요');
      const pool = cands
        .filter((c) => c.missed > 0 && (mode !== 'most' || c.missed === max))
        .map((c) => ({ ...c, weight: mode === 'most' ? 1 : c.missed }));
      const total = pool.reduce((s, c) => s + c.weight, 0);
      let r = Math.floor(Math.random() * total);
      const pick = pool.find((c) => (r -= c.weight) < 0);
      const pen = pens[Math.floor(Math.random() * pens.length)];
      const result = { ...base, loserId: pick.userId, loserName: pick.name, penaltyTitle: pen.title, candidates: pool };
      db.results.push(result);
      return result;
    }),

  rouletteHistory: (groupId) =>
    run((db) => db.results.filter((r) => r.groupId === groupId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), false),

  /** 그룹 정보 다시 불러오기 (방장이 바뀌었을 때) */
  getGroup: (groupId) => run((db) => db.groups.find((g) => g.id === groupId) || null, false),

  /** 회원 탈퇴: 내 기록을 모두 지운다 */
  deleteAccount: (userId) =>
    run((db) => {
      const groupIds = db.members.filter((m) => m.userId === userId).map((m) => m.groupId);
      const mine = db.missions.filter((m) => m.userId === userId).map((m) => m.id);
      db.checkins = db.checkins.filter((c) => !mine.includes(c.missionId));
      db.missions = db.missions.filter((m) => m.userId !== userId);
      db.members = db.members.filter((m) => m.userId !== userId);
      db.groups = db.groups.filter((g) => !groupIds.includes(g.id) || db.members.some((m) => m.groupId === g.id));
      passOwnership(db, userId);
      db.users = db.users.filter((u) => u.id !== userId);
      db.session = null;
    }),

  /** 그룹 전체의 특정 날짜 인증 (사진 포함) */
  groupDay: (groupId, date) =>
    run((db) => {
      const ids = new Set(db.missions.filter((m) => m.groupId === groupId).map((m) => m.id));
      return db.checkins.filter((c) => ids.has(c.missionId) && c.checkDate === date);
    }, false),

  checkins: (missionId) =>
    run((db) => db.checkins.filter((c) => c.missionId === missionId), false),

  /** 화면 확인용 데모: 친구 3명과 지난 3주 기록을 만들어 현재 사용자를 그룹에 넣는다 */
  seedDemo: (userId) =>
    run((db) => {
      const g = { id: uid(), name: '갓생 크루', inviteCode: makeCode(db), ownerId: userId, createdAt: new Date().toISOString() };
      db.groups.push(g);
      db.members.push({ groupId: g.id, userId, joinedAt: new Date().toISOString() });
      for (const title of ['☕ 커피 사기', '🍗 치킨 쏘기', '🧹 청소 당번', '🎤 노래 한 곡']) {
        db.penalties.push({ id: uid(), groupId: g.id, title, createdBy: userId, createdAt: new Date().toISOString() });
      }
      const friends = [
        { nickname: '민지', topic: '물 2L 마시기', color: '#0984e3', emoji: '💧', rate: 0.9, today: true },
        { nickname: '준호', topic: '헬스장 가기', color: '#d63031', emoji: '💪', rate: 0.7, today: false, startEnd: true },
        { nickname: '서연', topic: '영어 단어 30개', color: '#00b894', emoji: '📚', rate: 0.8, today: true },
      ];
      const today = todayKST();
      for (const f of friends) {
        let u = db.users.find((x) => x.nickname === f.nickname);
        if (!u) {
          u = { id: uid(), nickname: f.nickname, createdAt: new Date().toISOString() };
          db.users.push(u);
        }
        db.members.push({ groupId: g.id, userId: u.id, joinedAt: new Date().toISOString() });
        // 3주 전에 시작한 미션으로 만들어, 달력에 놓친 날도 보이게 한다
        const startedAt = new Date(Date.now() - 21 * 86400e3).toISOString();
        const photoMode = f.startEnd ? 'start_end' : 'single';
        const m = { id: uid(), groupId: g.id, userId: u.id, topic: f.topic, photoMode, topicChangedAt: null, history: [], createdAt: startedAt };
        db.missions.push(m);
        const photo = placeholderPhoto(f.color, f.emoji);
        const startPhoto = f.startEnd ? placeholderPhoto('#636e72', '▶') : null;
        for (let i = 21; i >= 0; i--) {
          const d = addDays(today, -i);
          const base = { id: uid(), missionId: m.id, userId: u.id, checkDate: d, memo: '', createdAt: new Date().toISOString() };
          if (f.startEnd) {
            // 오늘은 운동 중(시작만), 지난날은 완료 / 시작만 함 / 안 함이 섞이게
            const r = i === 0 ? 'start' : Math.random();
            if (r === 'start' || r < 0.1) {
              db.checkins.push({ ...base, photo: null, startPhoto, startedAt: new Date(Date.now() - i * 86400e3 - 25 * 60e3).toISOString() });
            } else if (r < 0.1 + f.rate) {
              const start = new Date(Date.now() - i * 86400e3 - 80 * 60e3);
              const mins = 40 + Math.floor(Math.random() * 50);
              db.checkins.push({ ...base, photo, startPhoto, startedAt: start.toISOString(), completedAt: new Date(start.getTime() + mins * 60e3).toISOString() });
            }
          } else {
            const done = i === 0 ? f.today : Math.random() < f.rate;
            if (done) db.checkins.push({ ...base, photo });
          }
        }
        // 서연은 일주일 전에 미션을 하나 더 추가 (미션 여러 개 확인용)
        if (f.nickname === '서연') {
          const m2 = {
            id: uid(), groupId: g.id, userId: u.id, topic: '독서 20분', photoMode: 'single', topicChangedAt: null, history: [],
            createdAt: new Date(Date.now() - 7 * 86400e3).toISOString(),
          };
          db.missions.push(m2);
          const book = placeholderPhoto('#6c5ce7', '📖');
          for (let i = 7; i >= 0; i--) {
            if (i === 0 || Math.random() < 0.75) {
              db.checkins.push({ id: uid(), missionId: m2.id, userId: u.id, checkDate: addDays(today, -i), photo: book, memo: '', createdAt: new Date().toISOString() });
            }
          }
        }
        // 친구들끼리 댓글과 응원 몇 개 (오늘 인증 사진에)
        const todayC = db.checkins.find((c) => c.missionId === m.id && c.checkDate === today && c.photo);
        if (todayC) {
          const others = db.users.filter((x) => x.id !== u.id && ['민지', '준호', '서연'].includes(x.nickname));
          const lines = ['오 오늘도 했네 👍', '대박 꾸준하다', '나도 해야지…'];
          others.slice(0, 2).forEach((o, i) => {
            db.comments.push({ id: uid(), checkinId: todayC.id, userId: o.id, body: lines[i], createdAt: new Date(Date.now() - (i + 1) * 7 * 60e3).toISOString() });
            db.reactions.push({ checkinId: todayC.id, userId: o.id, emoji: EMOJIS[i], createdAt: new Date().toISOString() });
          });
        }
        // 민지는 3일 전에 휴일을 썼다 (그날 인증 기록은 없음)
        if (f.nickname === '민지') {
          const hd = addDays(today, -3);
          db.checkins = db.checkins.filter((c) => !(c.missionId === m.id && c.checkDate === hd));
          db.holidays.push({ groupId: g.id, userId: u.id, date: hd, createdAt: new Date().toISOString() });
        }
      }
      // 제주 여행방: 나·민지·준호가 들어간 방 하나, 그리고 실제 서비스처럼 미리 만들어 둔 고정 방(코드 JEJUDEMO, 서연만 있음)
      const nick = (n) => db.users.find((x) => x.nickname === n)?.id;
      const tm = (tripId, userId) => ({ tripId, userId, name: null, arriveAt: null, leaveAt: null });
      const jeju = { kind: 'jeju', startDate: '2026-12-30', endDate: '2027-01-05' };
      const t1 = { id: uid(), name: '우리 제주 여행', inviteCode: makeCode(db) + 'JJ', ownerId: userId, ...jeju };
      const t2 = { id: uid(), name: '🍊 제주 여행', inviteCode: 'JEJUDEMO', ownerId: nick('서연'), ...jeju };
      db.trips = [...(db.trips || []).filter((t) => t.inviteCode !== 'JEJUDEMO'), t1, t2];
      db.tripMembers = [...(db.tripMembers || []), tm(t1.id, userId), tm(t1.id, nick('민지')), tm(t1.id, nick('준호')), tm(t2.id, nick('서연'))];
      return g;
    }),

  resetAll: () => run(() => { localStorage.removeItem(KEY); }, false),
};
