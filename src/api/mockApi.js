// =====================================================================
// 프로토타입용 가짜 백엔드 (브라우저 localStorage 에 저장)
// 함수 모양을 Supabase 버전과 똑같이 맞춰 두었으므로, 나중에 이 파일만
// supabaseApi.js 로 바꾸면 화면 코드는 그대로 쓸 수 있다.
// 규칙(자정 마감, 사진 필수, 월 1회 주제 변경)은 supabase/schema.sql 과 동일하게 검사한다.
// ※ 실제 서비스에서는 서버가 검사하므로 기기 시계를 바꿔도 우회할 수 없다.
// =====================================================================
import { todayKST, addDays, calcStreak, kstDate } from '../lib/date';
import { placeholderPhoto } from '../lib/image';
import { topicChangeStatus } from './rules';

const KEY = 'daily-mission-db-v1';
const empty = () => ({ users: [], groups: [], members: [], missions: [], checkins: [], penalties: [], results: [], session: null });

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

function makeCode(db) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (db.groups.some((g) => g.inviteCode === code));
  return code;
}

const PHOTO_MODES = ['single', 'start_end'];
const MIN_DURATION_MS = 10 * 60e3; // 시작·끝 사이 최소 10분

function myMissionOrThrow(db, userId, missionId) {
  const m = db.missions.find((x) => x.id === missionId);
  if (!m || m.userId !== userId) throw new ApiError('내 미션에만 인증할 수 있어요');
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
      const mission = db.missions.find((x) => x.groupId === groupId && x.userId === m.userId);
      if (!mission) return null;
      const user = db.users.find((u) => u.id === m.userId);
      const done = new Set(db.checkins.filter((c) => c.missionId === mission.id && c.photo).map((c) => c.checkDate));
      const missionStart = kstDate(new Date(mission.createdAt));
      let d = start > missionStart ? start : missionStart;
      const last = end < yesterday ? end : yesterday;
      let missed = 0;
      while (d <= last) { if (!done.has(d)) missed++; d = addDays(d, 1); }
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

  /** 그룹 현황판: 멤버별 미션, 오늘 인증, 연속 일수 */
  board: (groupId) =>
    run((db) => {
      const today = todayKST();
      return db.members
        .filter((m) => m.groupId === groupId)
        .map((m) => {
          const user = db.users.find((u) => u.id === m.userId);
          const mission = db.missions.find((x) => x.groupId === groupId && x.userId === m.userId) || null;
          // 완료한 날만 (시작만 한 날은 빼서 연속 기록이 끊기게)
          const dates = mission ? db.checkins.filter((c) => c.missionId === mission.id && c.photo).map((c) => c.checkDate) : [];
          const todayCheckin = mission
            ? db.checkins.find((c) => c.missionId === mission.id && c.checkDate === today) || null
            : null;
          return { user, mission, todayCheckin, dates, streak: calcStreak(dates) };
        });
    }, false),

  myMission: (userId, groupId) =>
    run((db) => db.missions.find((x) => x.groupId === groupId && x.userId === userId) || null, false),

  /** 미션 만들기, 또는 주제·인증 방식 변경 (변경은 달력 기준 한 달에 한 번) */
  setTopic: (userId, groupId, topic, photoMode = 'single') =>
    run((db) => {
      const t = topic.trim();
      if (!t) throw new ApiError('미션 주제를 입력해 주세요');
      if (t.length > 50) throw new ApiError('주제는 50자 이하로 해 주세요');
      if (!PHOTO_MODES.includes(photoMode)) throw new ApiError('인증 방식을 골라 주세요');
      const m = db.missions.find((x) => x.groupId === groupId && x.userId === userId);
      if (!m) {
        const created = { id: uid(), groupId, userId, topic: t, photoMode, topicChangedAt: null, history: [], createdAt: new Date().toISOString() };
        db.missions.push(created);
        return created;
      }
      if (m.topic === t && (m.photoMode || 'single') === photoMode) return m;
      const status = topicChangeStatus(m);
      if (!status.canChange) {
        throw new ApiError(`주제와 인증 방식은 한 달에 한 번만 바꿀 수 있어요. ${status.nextAvailable}부터 다시 바꿀 수 있어요.`);
      }
      m.history = [...(m.history || []), { topic: m.topic, photoMode: m.photoMode || 'single', until: new Date().toISOString() }];
      m.topic = t;
      m.photoMode = photoMode;
      m.topicChangedAt = new Date().toISOString();
      return m;
    }),

  /** 사진 1장 인증: 사진 필수, 하루 1회, 날짜는 오늘(KST)로 고정 */
  checkIn: (userId, missionId, photo, memo = '') =>
    run((db) => {
      const m = myMissionOrThrow(db, userId, missionId);
      if ((m.photoMode || 'single') !== 'single') throw new ApiError('시작·끝 2장 미션이에요. 시작 사진부터 올려 주세요');
      checkPhoto(photo);
      checkMemo(memo);
      const checkDate = todayKST();
      if (db.checkins.some((c) => c.missionId === missionId && c.checkDate === checkDate)) {
        throw new ApiError('오늘은 이미 인증했어요');
      }
      const now = new Date().toISOString();
      const c = { id: uid(), missionId, userId, checkDate, photo, memo: memo.trim(), createdAt: now, completedAt: now };
      db.checkins.push(c);
      return c;
    }),

  /** 시작·끝 2장 인증의 시작 사진 */
  startCheckIn: (userId, missionId, photo) =>
    run((db) => {
      const m = myMissionOrThrow(db, userId, missionId);
      if (m.photoMode !== 'start_end') throw new ApiError('사진 1장 미션이에요');
      checkPhoto(photo);
      const checkDate = todayKST();
      if (db.checkins.some((c) => c.missionId === missionId && c.checkDate === checkDate)) {
        throw new ApiError('오늘은 이미 시작했어요');
      }
      const now = new Date().toISOString();
      const c = { id: uid(), missionId, userId, checkDate, photo: null, startPhoto: photo, startedAt: now, memo: '', createdAt: now };
      db.checkins.push(c);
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
      return c;
    }),

  /** 그룹 나가기: 그 그룹의 내 미션과 기록을 지운다. 마지막 사람이면 그룹도 지운다 */
  leaveGroup: (userId, groupId) =>
    run((db) => {
      const mine = db.missions.filter((m) => m.groupId === groupId && m.userId === userId).map((m) => m.id);
      db.checkins = db.checkins.filter((c) => !mine.includes(c.missionId));
      db.missions = db.missions.filter((m) => !mine.includes(m.id));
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
      }
      return g;
    }),

  resetAll: () => run(() => { localStorage.removeItem(KEY); }, false),
};
