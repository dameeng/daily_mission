// =====================================================================
// 프로토타입용 가짜 백엔드 (브라우저 localStorage 에 저장)
// 함수 모양을 Supabase 버전과 똑같이 맞춰 두었으므로, 나중에 이 파일만
// supabaseApi.js 로 바꾸면 화면 코드는 그대로 쓸 수 있다.
// 규칙(자정 마감, 사진 필수, 월 1회 주제 변경)은 supabase/schema.sql 과 동일하게 검사한다.
// ※ 실제 서비스에서는 서버가 검사하므로 기기 시계를 바꿔도 우회할 수 없다.
// =====================================================================
import { todayKST, addDays, calcStreak } from '../lib/date';
import { placeholderPhoto } from '../lib/image';
import { topicChangeStatus } from './rules';

const KEY = 'daily-mission-db-v1';
const empty = () => ({ users: [], groups: [], members: [], missions: [], checkins: [], session: null });

export class ApiError extends Error {}

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || empty();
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
          const dates = mission ? db.checkins.filter((c) => c.missionId === mission.id).map((c) => c.checkDate) : [];
          const todayCheckin = mission
            ? db.checkins.find((c) => c.missionId === mission.id && c.checkDate === today) || null
            : null;
          return { user, mission, todayCheckin, dates, streak: calcStreak(dates) };
        });
    }, false),

  myMission: (userId, groupId) =>
    run((db) => db.missions.find((x) => x.groupId === groupId && x.userId === userId) || null, false),

  /** 미션 만들기 또는 주제 변경 (변경은 달력 기준 한 달에 한 번) */
  setTopic: (userId, groupId, topic) =>
    run((db) => {
      const t = topic.trim();
      if (!t) throw new ApiError('미션 주제를 입력해 주세요');
      if (t.length > 50) throw new ApiError('주제는 50자 이하로 해 주세요');
      const m = db.missions.find((x) => x.groupId === groupId && x.userId === userId);
      if (!m) {
        const created = { id: uid(), groupId, userId, topic: t, topicChangedAt: null, history: [], createdAt: new Date().toISOString() };
        db.missions.push(created);
        return created;
      }
      if (m.topic === t) return m;
      const status = topicChangeStatus(m);
      if (!status.canChange) {
        throw new ApiError(`주제는 한 달에 한 번만 바꿀 수 있어요. ${status.nextAvailable}부터 다시 바꿀 수 있어요.`);
      }
      m.history = [...(m.history || []), { topic: m.topic, until: new Date().toISOString() }];
      m.topic = t;
      m.topicChangedAt = new Date().toISOString();
      return m;
    }),

  /** 오늘 인증: 사진 필수, 하루 1회, 날짜는 오늘(KST)로 고정 */
  checkIn: (userId, missionId, photo, memo = '') =>
    run((db) => {
      const m = db.missions.find((x) => x.id === missionId);
      if (!m || m.userId !== userId) throw new ApiError('내 미션에만 인증할 수 있어요');
      if (!photo || !photo.startsWith('data:image')) throw new ApiError('인증 사진은 필수예요');
      if (memo.length > 100) throw new ApiError('메모는 100자 이하로 해 주세요');
      const checkDate = todayKST();
      if (db.checkins.some((c) => c.missionId === missionId && c.checkDate === checkDate)) {
        throw new ApiError('오늘은 이미 인증했어요');
      }
      const c = { id: uid(), missionId, userId, checkDate, photo, memo: memo.trim(), createdAt: new Date().toISOString() };
      db.checkins.push(c);
      return c;
    }),

  checkins: (missionId) =>
    run((db) => db.checkins.filter((c) => c.missionId === missionId), false),

  /** 화면 확인용 데모: 친구 3명과 지난 3주 기록을 만들어 현재 사용자를 그룹에 넣는다 */
  seedDemo: (userId) =>
    run((db) => {
      const g = { id: uid(), name: '갓생 크루', inviteCode: makeCode(db), ownerId: userId, createdAt: new Date().toISOString() };
      db.groups.push(g);
      db.members.push({ groupId: g.id, userId, joinedAt: new Date().toISOString() });
      const friends = [
        { nickname: '민지', topic: '물 2L 마시기', color: '#0984e3', emoji: '💧', rate: 0.9, today: true },
        { nickname: '준호', topic: '헬스장 가기', color: '#d63031', emoji: '💪', rate: 0.7, today: false },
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
        const m = { id: uid(), groupId: g.id, userId: u.id, topic: f.topic, topicChangedAt: null, history: [], createdAt: startedAt };
        db.missions.push(m);
        const photo = placeholderPhoto(f.color, f.emoji);
        for (let i = 21; i >= 0; i--) {
          const d = addDays(today, -i);
          const done = i === 0 ? f.today : Math.random() < f.rate;
          if (done) db.checkins.push({ id: uid(), missionId: m.id, userId: u.id, checkDate: d, photo, memo: '', createdAt: new Date().toISOString() });
        }
      }
      return g;
    }),

  resetAll: () => run(() => { localStorage.removeItem(KEY); }, false),
};
