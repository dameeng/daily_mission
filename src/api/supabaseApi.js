// =====================================================================
// 실제 백엔드 (Supabase). mockApi.js 와 함수 이름·반환 모양이 같다.
// 규칙(자정 마감, 사진 필수, 하루 1회, 월 1회 주제 변경)은 supabase/schema.sql 의
// 제약조건과 트리거가 서버에서 검사한다. 여기서는 결과를 화면용 모양으로 바꿀 뿐이다.
// =====================================================================
import { createClient } from '@supabase/supabase-js';
import { todayKST, addDays, calcStreak } from '../lib/date';

const BUCKET = 'checkin-photos';
const NEW_MEMBER = '새 멤버'; // schema.sql 의 handle_new_user 기본 닉네임

const URL_ = import.meta.env.VITE_SUPABASE_URL;
const KEY_ = import.meta.env.VITE_SUPABASE_ANON_KEY;
// 설정이 없을 때(프로토타입 모드)는 클라이언트를 만들지 않는다
export const supabase = URL_ && KEY_ ? createClient(URL_, KEY_) : null;

export class ApiError extends Error {}

// 로그인 후 돌아올 주소. 배포 사이트에서는 https://dameeng.github.io/daily_mission/ 이 된다
const appUrl = () => location.origin + import.meta.env.BASE_URL;

/** Supabase 오류를 사용자에게 보여줄 한국어 메시지로 바꾼다 */
function check({ data, error }) {
  if (!error) return data;
  if (error.code === '23505') throw new ApiError('오늘은 이미 인증했어요');
  if (error.code === 'P0001') throw new ApiError(error.message); // 트리거의 raise exception
  if (error.message?.includes('Failed to fetch')) throw new ApiError('인터넷 연결을 확인해 주세요');
  throw new ApiError(error.message || '문제가 생겼어요');
}

async function myId() {
  const { data } = await supabase.auth.getSession();
  const id = data.session?.user.id;
  if (!id) throw new ApiError('다시 로그인해 주세요');
  return id;
}

const toUser = (p) => ({ id: p.id, nickname: p.nickname, needsNickname: p.nickname === NEW_MEMBER });
const toGroup = (g) => ({ id: g.id, name: g.name, inviteCode: g.invite_code, ownerId: g.owner_id, createdAt: g.created_at });
const toMission = (m) => ({
  id: m.id,
  groupId: m.group_id,
  userId: m.user_id,
  topic: m.topic,
  topicChangedAt: m.topic_changed_at,
  createdAt: m.created_at,
  history: (m.mission_topic_history || [])
    .sort((a, b) => a.until.localeCompare(b.until))
    .map((h) => ({ topic: h.topic, until: h.until })),
});

/** 비공개 저장소 사진 경로들을 1시간짜리 보기 주소로 바꾼다 */
async function signPhotos(paths) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return {};
  const data = check(await supabase.storage.from(BUCKET).createSignedUrls(unique, 3600));
  return Object.fromEntries(data.filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
}

const toCheckin = (c, urls) => ({
  id: c.id,
  missionId: c.mission_id,
  userId: c.user_id,
  checkDate: c.check_date,
  photo: urls[c.photo_path] || '',
  memo: c.memo || '',
  createdAt: c.created_at,
});

function checkEmail(email) {
  const e = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new ApiError('이메일 주소를 확인해 주세요');
  return e;
}

function checkPassword(password) {
  if (!password || password.length < 6) throw new ApiError('비밀번호는 6자 이상으로 정해 주세요');
}

export const api = {
  mode: 'supabase',

  // ----- 로그인 -----
  // 이메일 + 비밀번호 방식. 메일 링크를 누르지 않고 앱 안에서 바로 로그인되므로
  // 아이폰 홈 화면 앱(PWA)에서도 동작한다. 메일 확인 링크는 노트북 등 아무 기기에서 눌러도 된다.

  /** 회원가입. 메일 확인이 켜져 있으면 { needsConfirm: true } 를 돌려준다 */
  signUp: async (email, password) => {
    const e = checkEmail(email);
    checkPassword(password);
    const res = await supabase.auth.signUp({ email: e, password, options: { emailRedirectTo: appUrl() } });
    if (res.error) {
      if (/already registered|already exists/i.test(res.error.message)) throw new ApiError('이미 가입된 이메일이에요. 로그인해 주세요');
      check(res);
    }
    // 이미 가입된 이메일이면 Supabase 는 보안상 오류 대신 빈 identities 를 돌려준다
    if (res.data.user && res.data.user.identities?.length === 0) throw new ApiError('이미 가입된 이메일이에요. 로그인해 주세요');
    return { needsConfirm: !res.data.session };
  },

  signIn: async (email, password) => {
    const e = checkEmail(email);
    if (!password) throw new ApiError('비밀번호를 입력해 주세요');
    const res = await supabase.auth.signInWithPassword({ email: e, password });
    if (res.error) {
      if (/not confirmed/i.test(res.error.message)) throw new ApiError('아직 메일 확인을 안 했어요. 메일함의 확인 링크를 눌러 주세요 (노트북에서 눌러도 돼요)');
      if (/invalid login credentials/i.test(res.error.message)) throw new ApiError('이메일 또는 비밀번호가 맞지 않아요');
      check(res);
    }
  },

  /** 확인 메일 다시 보내기 */
  resendConfirm: async (email) => {
    check(await supabase.auth.resend({ type: 'signup', email: checkEmail(email), options: { emailRedirectTo: appUrl() } }));
  },

  /** 비밀번호 재설정 메일. 링크를 누른 기기에서 새 비밀번호를 정한다 */
  sendPasswordReset: async (email) => {
    check(await supabase.auth.resetPasswordForEmail(checkEmail(email), { redirectTo: appUrl() }));
  },

  updatePassword: async (password) => {
    checkPassword(password);
    check(await supabase.auth.updateUser({ password }));
  },

  signInWithProvider: async (provider) => {
    check(await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: appUrl() } }));
  },

  /** 로그인 상태가 바뀌면 cb 호출. 해제 함수를 돌려준다 */
  onAuthChange: (cb) => {
    // onAuthStateChange 콜백 안에서 바로 Supabase 를 호출하면 멈출 수 있어 한 박자 미룬다
    // event 가 'PASSWORD_RECOVERY' 면 비밀번호 재설정 링크로 들어온 것
    const { data } = supabase.auth.onAuthStateChange((event) => setTimeout(() => cb(event), 0));
    return () => data.subscription.unsubscribe();
  },

  currentUser: async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return null;
    const p = check(await supabase.from('profiles').select('id, nickname').eq('id', data.session.user.id).maybeSingle());
    return p ? toUser(p) : null;
  },

  updateNickname: async (userId, nickname) => {
    const n = nickname.trim();
    if (!n) throw new ApiError('닉네임을 입력해 주세요');
    if (n.length > 20) throw new ApiError('닉네임은 20자 이하로 해 주세요');
    if (n === NEW_MEMBER) throw new ApiError('다른 닉네임을 정해 주세요');
    const p = check(await supabase.from('profiles').update({ nickname: n }).eq('id', userId).select('id, nickname').single());
    return toUser(p);
  },

  logout: async () => {
    await supabase.auth.signOut();
  },

  // ----- 그룹 -----
  myGroups: async () => {
    // RLS 때문에 내가 속한 그룹만 돌아온다
    const rows = check(await supabase.from('groups').select('*').order('created_at'));
    return rows.map(toGroup);
  },

  createGroup: async (_userId, name) => {
    const n = name.trim();
    if (!n) throw new ApiError('그룹 이름을 입력해 주세요');
    return toGroup(check(await supabase.rpc('create_group', { p_name: n })));
  },

  joinGroup: async (_userId, code) => {
    if (!code.trim()) throw new ApiError('초대코드를 입력해 주세요');
    return toGroup(check(await supabase.rpc('join_group', { p_code: code })));
  },

  // ----- 현황판 -----
  board: async (groupId) => {
    const today = todayKST();
    const [members, missions] = await Promise.all([
      supabase.from('group_members').select('user_id, joined_at, profiles(id, nickname)').eq('group_id', groupId).order('joined_at').then(check),
      supabase.from('missions').select('*, mission_topic_history(topic, until)').eq('group_id', groupId).then(check),
    ]);

    const missionIds = missions.map((m) => m.id);
    const checkins = missionIds.length
      ? check(
          await supabase
            .from('checkins')
            .select('id, mission_id, user_id, check_date, photo_path, memo, created_at')
            .in('mission_id', missionIds)
            .gte('check_date', addDays(today, -400))
        )
      : [];

    const todays = checkins.filter((c) => c.check_date === today);
    const urls = await signPhotos(todays.map((c) => c.photo_path));

    return members.map((row) => {
      const m = missions.find((x) => x.user_id === row.user_id);
      const mine = m ? checkins.filter((c) => c.mission_id === m.id) : [];
      const t = todays.find((c) => c.mission_id === m?.id);
      return {
        user: toUser(row.profiles),
        mission: m ? toMission(m) : null,
        todayCheckin: t ? toCheckin(t, urls) : null,
        dates: mine.map((c) => c.check_date),
        streak: calcStreak(mine.map((c) => c.check_date)),
      };
    });
  },

  // ----- 미션 -----
  setTopic: async (userId, groupId, topic) => {
    const t = topic.trim();
    if (!t) throw new ApiError('미션 주제를 입력해 주세요');
    if (t.length > 50) throw new ApiError('주제는 50자 이하로 해 주세요');
    const existing = check(await supabase.from('missions').select('id').eq('group_id', groupId).eq('user_id', userId).maybeSingle());
    const q = existing
      ? supabase.from('missions').update({ topic: t }).eq('id', existing.id)
      : supabase.from('missions').insert({ group_id: groupId, user_id: userId, topic: t });
    return toMission(check(await q.select('*, mission_topic_history(topic, until)').single()));
  },

  // ----- 인증 -----
  checkIn: async (_userId, missionId, photo, memo = '') => {
    if (!photo || !photo.startsWith('data:image')) throw new ApiError('인증 사진은 필수예요');
    const uid = await myId();
    const blob = await (await fetch(photo)).blob();
    const path = `${uid}/${todayKST()}-${crypto.randomUUID().slice(0, 8)}.jpg`;
    check(await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' }));

    // 날짜와 user_id 는 서버 트리거가 정한다
    const res = await supabase
      .from('checkins')
      .insert({ mission_id: missionId, photo_path: path, memo: memo.trim() || null })
      .select()
      .single();
    if (res.error) {
      await supabase.storage.from(BUCKET).remove([path]); // 올렸던 사진 정리
      check(res);
    }
    return toCheckin(res.data, {});
  },

  checkins: async (missionId) => {
    const rows = check(
      await supabase
        .from('checkins')
        .select('id, mission_id, user_id, check_date, photo_path, memo, created_at')
        .eq('mission_id', missionId)
        .order('check_date')
    );
    const urls = await signPhotos(rows.map((c) => c.photo_path));
    return rows.map((c) => toCheckin(c, urls));
  },
};
