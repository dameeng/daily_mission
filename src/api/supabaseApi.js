// =====================================================================
// 실제 백엔드 (Supabase). mockApi.js 와 함수 이름·반환 모양이 같다.
// 규칙(자정 마감, 사진 필수, 하루 1회, 월 1회 주제 변경)은 supabase/schema.sql 의
// 제약조건과 트리거가 서버에서 검사한다. 여기서는 결과를 화면용 모양으로 바꿀 뿐이다.
// =====================================================================
import { createClient } from '@supabase/supabase-js';
import { todayKST, addDays } from '../lib/date';

const BUCKET = 'checkin-photos';
const NEW_MEMBER = '새 멤버'; // schema.sql 의 handle_new_user 기본 닉네임

const URL_ = import.meta.env.VITE_SUPABASE_URL;
const KEY_ = import.meta.env.VITE_SUPABASE_ANON_KEY;
// 설정이 없을 때(프로토타입 모드)는 클라이언트를 만들지 않는다
export const supabase = URL_ && KEY_ ? createClient(URL_, KEY_) : null;

export class ApiError extends Error {}

// 로그인 후 돌아올 주소. 배포 사이트에서는 https://dameeng.github.io/woorikkiri_app/ 이 된다
const appUrl = () => location.origin + import.meta.env.BASE_URL;

/** Supabase 오류를 사용자에게 보여줄 한국어 메시지로 바꾼다 */
function check({ data, error }) {
  if (!error) return data;
  if (error.code === '23505') throw new ApiError('오늘은 이미 인증했어요');
  if (error.code === 'P0001') throw new ApiError(error.message); // 트리거의 raise exception
  if (error.message?.includes('Failed to fetch')) throw new ApiError('인터넷 연결을 확인해 주세요');
  throw new ApiError(error.message || '문제가 생겼어요');
}

const toTripEvent = (r) => ({
  id: r.id, kind: r.kind, title: r.title, startAt: r.start_at.slice(0, 16), endAt: r.end_at.slice(0, 16),
  placeId: r.place_id, lat: r.lat, lng: r.lng, people: r.people || [], dayLoad: r.day_load, memo: r.memo, createdBy: r.created_by,
});
const toTrip = (t) => ({
  id: t.id, name: t.name, inviteCode: t.invite_code, ownerId: t.owner_id,
  kind: t.kind || 'jeju', startDate: t.start_date, endDate: t.end_date,
});
const toTripPlace = (p) => ({
  id: p.id, name: p.name, cat: p.cat, address: p.address, lat: p.lat, lng: p.lng, kakaoId: p.kakao_id,
  detail: p.memo, createdBy: p.created_by, custom: true,
});
const toTripMessage = (r) => ({ id: r.id, userId: r.user_id, kind: r.kind, body: r.body, placeId: r.place_id, createdAt: r.created_at });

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
  photoMode: m.photo_mode || 'single',
  minPhotos: m.min_photos || 1,
  topicChangedAt: m.topic_changed_at,
  deletedAt: m.deleted_at || null,
  createdAt: m.created_at,
  history: (m.mission_topic_history || [])
    .sort((a, b) => a.until.localeCompare(b.until))
    .map((h) => ({ topic: h.topic, photoMode: h.photo_mode, until: h.until })),
});
const MISSION_COLS = '*, mission_topic_history(topic, photo_mode, until)';
const CHECKIN_COLS =
  'id, mission_id, user_id, check_date, photo_path, start_photo_path, started_at, completed_at, memo, created_at, multi, checkin_photos(id, photo_path, memo, created_at)';
const photoPaths = (rows) =>
  rows.flatMap((c) => [c.photo_path, c.start_photo_path, ...(c.checkin_photos || []).map((p) => p.photo_path)]);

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
  photo: c.photo_path ? urls[c.photo_path] || '' : null, // null 이면 아직 완료 전 (시작만 함)
  startPhoto: c.start_photo_path ? urls[c.start_photo_path] || '' : null,
  startedAt: c.started_at,
  completedAt: c.completed_at,
  memo: c.memo || '',
  createdAt: c.created_at,
  multi: !!c.multi,
  // 여러 장 인증의 사진들 (올린 순서)
  photos: (c.checkin_photos || [])
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((p) => ({ id: p.id, photo: urls[p.photo_path] || '', memo: p.memo || '', createdAt: p.created_at })),
});

const toResult = (r) => ({
  id: r.id,
  groupId: r.group_id,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  mode: r.mode,
  loserId: r.loser_id,
  loserName: r.loser_name,
  penaltyTitle: r.penalty_title,
  candidates: (r.candidates || []).map((c) => ({ userId: c.user_id, name: c.name, missed: c.missed, weight: c.weight })),
  spunBy: r.spun_by,
  createdAt: r.created_at,
});

const toComment = (c) => ({
  id: c.id,
  checkinId: c.checkin_id,
  userId: c.user_id,
  body: c.body,
  createdAt: c.created_at,
  nickname: c.profiles?.nickname || '알 수 없음',
});

/** 사진을 저장소에 올리고 경로를 돌려준다 */
async function uploadPhoto(photo, suffix) {
  if (!photo || !photo.startsWith('data:image')) throw new ApiError('인증 사진은 필수예요');
  const uid = await myId();
  const blob = await (await fetch(photo)).blob();
  const path = `${uid}/${todayKST()}-${suffix}-${crypto.randomUUID().slice(0, 8)}.jpg`;
  check(await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' }));
  return path;
}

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
    const [members, missions, holidays, rejections, flags] = await Promise.all([
      supabase.from('group_members').select('user_id, joined_at, profiles(id, nickname)').eq('group_id', groupId).order('joined_at').then(check),
      supabase.from('missions').select(MISSION_COLS).eq('group_id', groupId).order('created_at').then(check),
      supabase.from('holidays').select('user_id, holiday_date').eq('group_id', groupId).gte('holiday_date', addDays(today, -400)).then(check),
      supabase.from('day_rejections').select('user_id, day, reason, rejected_by, created_at').eq('group_id', groupId).gte('day', addDays(today, -400)).then(check),
      supabase.from('day_flags').select('user_id, day, flagged_by').eq('group_id', groupId).gte('day', addDays(today, -8)).then(check),
    ]);

    const missionIds = missions.map((m) => m.id);
    const checkins = missionIds.length
      ? check(
          await supabase
            .from('checkins')
            .select(CHECKIN_COLS)
            .in('mission_id', missionIds)
            .gte('check_date', addDays(today, -400))
        )
      : [];

    const todays = checkins.filter((c) => c.check_date === today);
    const urls = await signPhotos(photoPaths(todays));

    // 화면에서 lib/day.js 의 enrichMember 로 하루 상태·연속 일수를 계산한다
    return members.map((row) => {
      const mine = missions.filter((x) => x.user_id === row.user_id);
      return {
        user: toUser(row.profiles),
        missions: mine.map(toMission),
        // 미션별 완료한 날 (시작만 한 날은 빠짐)
        done: Object.fromEntries(
          mine.map((m) => [m.id, checkins.filter((c) => c.mission_id === m.id && c.photo_path).map((c) => c.check_date)])
        ),
        todayCheckins: Object.fromEntries(
          todays.filter((c) => mine.some((m) => m.id === c.mission_id)).map((c) => [c.mission_id, toCheckin(c, urls)])
        ),
        holidays: holidays.filter((h) => h.user_id === row.user_id).map((h) => h.holiday_date),
        rejections: rejections
          .filter((r) => r.user_id === row.user_id)
          .map((r) => ({ day: r.day, reason: r.reason, rejectedBy: r.rejected_by, createdAt: r.created_at })),
        flags: flags.filter((f) => f.user_id === row.user_id).map((f) => ({ day: f.day, flaggedBy: f.flagged_by })),
      };
    });
  },

  /** 내 인증 메모 고치기 (언제든지) */
  updateCheckinMemo: async (_userId, checkinId, memo = '') => {
    if (memo.length > 100) throw new ApiError('메모는 100자 이하로 해 주세요');
    check(await supabase.rpc('update_checkin_memo', { p_checkin: checkinId, p_memo: memo.trim() || null }));
  },

  // ----- 무효 처리 · 의심 표시 (규칙은 서버 함수가 검사) -----
  rejectDay: async (_userId, groupId, targetId, day, reason = '') => {
    if (reason.length > 100) throw new ApiError('사유는 100자 이하로 해 주세요');
    check(await supabase.rpc('reject_day', { p_group: groupId, p_user: targetId, p_day: day, p_reason: reason.trim() || null }));
  },
  cancelReject: async (_userId, groupId, targetId, day) => {
    check(await supabase.rpc('cancel_reject', { p_group: groupId, p_user: targetId, p_day: day }));
  },
  toggleFlag: async (_userId, groupId, targetId, day) => {
    check(await supabase.rpc('toggle_flag', { p_group: groupId, p_user: targetId, p_day: day }));
  },

  // ----- 미션 -----
  /** 미션 추가 (최대 3개는 서버 트리거가 검사) */
  addMission: async (userId, groupId, topic, photoMode = 'single', minPhotos = 1) => {
    const t = topic.trim();
    if (!t) throw new ApiError('미션 주제를 입력해 주세요');
    if (t.length > 50) throw new ApiError('주제는 50자 이하로 해 주세요');
    return toMission(
      check(
        await supabase
          .from('missions')
          .insert({ group_id: groupId, user_id: userId, topic: t, photo_mode: photoMode, min_photos: minPhotos })
          .select(MISSION_COLS)
          .single()
      )
    );
  },

  /** 미션 고치기: 주제는 한 달에 한 번, 인증 방식·최소 장수는 언제든지 (서버 트리거가 검사) */
  updateMission: async (_userId, missionId, topic, photoMode, minPhotos) => {
    const t = topic.trim();
    if (!t) throw new ApiError('미션 주제를 입력해 주세요');
    if (t.length > 50) throw new ApiError('주제는 50자 이하로 해 주세요');
    const patch = { topic: t, photo_mode: photoMode };
    if (minPhotos !== undefined) patch.min_photos = minPhotos;
    return toMission(check(await supabase.from('missions').update(patch).eq('id', missionId).select(MISSION_COLS).single()));
  },

  // ----- 여러 장 인증 -----
  /** 사진 한 장 추가 (하루 최대 4장은 서버가 검사). 오늘 인증 줄이 없으면 먼저 만든다 */
  addMultiPhoto: async (_userId, missionId, photo, memo = '') => {
    if (memo.length > 100) throw new ApiError('메모는 100자 이하로 해 주세요');
    let row = check(
      await supabase.from('checkins').select('id').eq('mission_id', missionId).eq('check_date', todayKST()).maybeSingle()
    );
    if (!row) {
      const res = await supabase.from('checkins').insert({ mission_id: missionId }).select('id').single();
      if (res.error?.code === '23505') {
        row = check(await supabase.from('checkins').select('id').eq('mission_id', missionId).eq('check_date', todayKST()).single());
      } else {
        row = check(res);
      }
    }
    const path = await uploadPhoto(photo, 'multi');
    const res = await supabase.from('checkin_photos').insert({ checkin_id: row.id, photo_path: path, memo: memo.trim() || null });
    if (res.error) {
      await supabase.storage.from(BUCKET).remove([path]);
      check(res);
    }
  },

  /** 사진 메모 고치기 (오늘만, 서버가 검사) */
  updateMultiPhotoMemo: async (_userId, _checkinId, photoId, memo = '') => {
    if (memo.length > 100) throw new ApiError('메모는 100자 이하로 해 주세요');
    const res = check(await supabase.from('checkin_photos').update({ memo: memo.trim() || null }).eq('id', photoId).select('id'));
    if (res.length === 0) throw new ApiError('고칠 수 없는 사진이에요');
  },

  /** 사진 지우기 (오늘만). 다 지우면 그날 인증도 없어진다 */
  deleteMultiPhoto: async (_userId, _checkinId, photoId) => {
    const p = check(await supabase.from('checkin_photos').select('photo_path').eq('id', photoId).maybeSingle());
    if (!p) throw new ApiError('사진을 찾을 수 없어요');
    const res = check(await supabase.from('checkin_photos').delete().eq('id', photoId).select('id'));
    if (res.length === 0) throw new ApiError('지울 수 없는 사진이에요');
    await supabase.storage.from(BUCKET).remove([p.photo_path]);
  },

  /** 미션 지우기 (지난 기록은 남는다) */
  deleteMission: async (_userId, missionId) => {
    check(await supabase.rpc('delete_mission', { p_mission: missionId }));
  },

  // ----- 휴일 -----
  useHoliday: async (_userId, groupId) => check(await supabase.rpc('use_holiday', { p_group: groupId })),
  cancelHoliday: async (_userId, groupId) => {
    check(await supabase.rpc('cancel_holiday', { p_group: groupId }));
  },

  // ----- 댓글 · 응원 (같은 그룹만, RLS 가 검사) -----
  comments: async (checkinId) => {
    const rows = check(
      await supabase.from('comments').select('id, checkin_id, user_id, body, created_at, profiles(nickname)').eq('checkin_id', checkinId).order('created_at')
    );
    return rows.map(toComment);
  },

  addComment: async (_userId, checkinId, body) => {
    const b = body.trim();
    if (!b) throw new ApiError('댓글을 입력해 주세요');
    if (b.length > 200) throw new ApiError('댓글은 200자 이하로 해 주세요');
    // 쓴 사람과 시각은 서버 트리거가 정한다
    check(await supabase.from('comments').insert({ checkin_id: checkinId, body: b }));
  },

  deleteComment: async (_userId, commentId) => {
    const res = check(await supabase.from('comments').delete().eq('id', commentId).select('id'));
    if (res.length === 0) throw new ApiError('지울 수 없는 댓글이에요');
  },

  reactions: async (checkinId) => {
    const rows = check(await supabase.from('reactions').select('checkin_id, user_id, emoji').eq('checkin_id', checkinId));
    return rows.map((r) => ({ checkinId: r.checkin_id, userId: r.user_id, emoji: r.emoji }));
  },

  toggleReaction: async (userId, checkinId, emoji) => {
    const mine = check(
      await supabase.from('reactions').select('emoji').eq('checkin_id', checkinId).eq('user_id', userId).eq('emoji', emoji)
    );
    if (mine.length) {
      check(await supabase.from('reactions').delete().eq('checkin_id', checkinId).eq('user_id', userId).eq('emoji', emoji));
    } else {
      check(await supabase.from('reactions').insert({ checkin_id: checkinId, user_id: userId, emoji }));
    }
  },

  /** 사진별 댓글 수와 응원 수 */
  socialCounts: async (checkinIds) => {
    const ids = [...new Set(checkinIds)].filter(Boolean);
    const out = Object.fromEntries(ids.map((id) => [id, { comments: 0, reactions: 0 }]));
    if (ids.length === 0) return out;
    const [cs, rs] = await Promise.all([
      supabase.from('comments').select('checkin_id').in('checkin_id', ids).then(check),
      supabase.from('reactions').select('checkin_id').in('checkin_id', ids).then(check),
    ]);
    cs.forEach((c) => out[c.checkin_id].comments++);
    rs.forEach((r) => out[r.checkin_id].reactions++);
    return out;
  },

  /** 내 사진에 since 이후 다른 사람이 단 댓글 (오늘 탭 "새 댓글" 표시용) */
  newComments: async (userId, groupId, since) => {
    const rows = check(
      await supabase
        .from('comments')
        .select(`id, checkin_id, user_id, body, created_at, profiles(nickname), checkins!inner(${CHECKIN_COLS}, missions!inner(topic, group_id))`)
        .eq('checkins.user_id', userId)
        .eq('checkins.missions.group_id', groupId)
        .neq('user_id', userId)
        .gt('created_at', since)
        .order('created_at', { ascending: false })
        .limit(30)
    );
    const urls = await signPhotos(photoPaths(rows.map((r) => r.checkins)));
    return rows.map((r) => ({ ...toComment(r), checkin: toCheckin(r.checkins, urls), topic: r.checkins.missions.topic }));
  },

  // ----- 제주 여행방 (미션 그룹과 따로, 초대코드로 참여) -----
  /** 내가 들어간 여행방 [{ id, name, inviteCode, ownerId, memberCount }] */
  myTrips: async () => {
    const rows = check(await supabase.from('trips').select('*, trip_members(count)').order('created_at'));
    return rows.map((t) => ({ ...toTrip(t), memberCount: t.trip_members?.[0]?.count ?? 0 }));
  },

  /** 새 여행방 (전국 지도, 날짜는 'YYYY-MM-DD') */
  createTrip: async (_userId, name, startDate, endDate) => {
    const n = name.trim();
    if (!n) throw new ApiError('여행방 이름을 입력해 주세요');
    if (!startDate || !endDate) throw new ApiError('여행 날짜를 정해 주세요');
    return toTrip(check(await supabase.rpc('create_trip', { p_name: n.slice(0, 30), p_start: startDate, p_end: endDate })));
  },

  /** 여행방에 직접 추가한 장소 (전국 여행방) */
  tripPlaces: async (tripId) => {
    const rows = check(await supabase.from('trip_places').select('*').eq('trip_id', tripId).order('created_at'));
    return rows.map(toTripPlace);
  },

  addTripPlace: async (tripId, p) => {
    const name = p.name?.trim();
    if (!name) throw new ApiError('장소 이름을 입력해 주세요');
    const row = check(
      await supabase.from('trip_places').insert({
        trip_id: tripId, name: name.slice(0, 60), cat: p.cat || 'tour', address: p.address?.slice(0, 200) || null,
        lat: p.lat, lng: p.lng, kakao_id: p.kakaoId || null, memo: p.memo?.trim().slice(0, 200) || null,
      }).select().single()
    );
    return toTripPlace(row);
  },

  deleteTripPlace: async (id) => {
    check(await supabase.from('trip_places').delete().eq('id', id));
  },

  /** 카카오 장소 검색 (Supabase 서버 함수 place-search 가 대신 검색해서 키가 앱에 없다) */
  searchKakao: async (q, near) => {
    const { data, error } = await supabase.functions.invoke('place-search', { body: { q, lat: near?.lat, lng: near?.lng } });
    if (error) {
      let msg = '장소 검색이 잠시 안 돼요';
      try { msg = (await error.context.json()).error || msg; } catch { /* 응답이 JSON 이 아님 */ }
      throw new ApiError(msg);
    }
    return data.places || [];
  },

  joinTrip: async (_userId, code) => {
    if (!code.trim()) throw new ApiError('여행 초대코드를 입력해 주세요');
    return toTrip(check(await supabase.rpc('join_trip', { p_code: code })));
  },

  leaveTrip: async (_userId, tripId) => {
    check(await supabase.rpc('leave_trip', { p_trip: tripId }));
  },

  /** 여행방 설정 (방장만): 이름 바꾸기 · 방장 넘기기 · 내보내기 */
  renameTrip: async (_userId, tripId, name) => {
    const n = name.trim();
    if (!n) throw new ApiError('여행방 이름을 입력해 주세요');
    return toTrip(check(await supabase.rpc('rename_trip', { p_trip: tripId, p_name: n.slice(0, 30) })));
  },

  transferTripOwner: async (_userId, tripId, toUserId) =>
    toTrip(check(await supabase.rpc('transfer_trip_owner', { p_trip: tripId, p_user: toUserId }))),

  kickTripMember: async (_userId, tripId, targetId) => {
    check(await supabase.rpc('kick_trip_member', { p_trip: tripId, p_user: targetId }));
  },

  /** 이 여행방 사람들이 고른 장소 [{ userId, placeId, level }] */
  tripPicks: async (tripId) => {
    const rows = check(await supabase.from('trip_picks').select('user_id, place_id, level').eq('trip_id', tripId));
    return rows.map((r) => ({ userId: r.user_id, placeId: r.place_id, level: r.level }));
  },

  /** 내 고르기 바꾸기 (level 이 null 이면 고르기 취소) */
  setTripPick: async (userId, tripId, placeId, level) => {
    if (level) {
      check(
        await supabase
          .from('trip_picks')
          .upsert({ trip_id: tripId, user_id: userId, place_id: placeId, level, updated_at: new Date().toISOString() })
      );
    } else {
      check(await supabase.from('trip_picks').delete().eq('trip_id', tripId).eq('user_id', userId).eq('place_id', placeId));
    }
  },

  /** 여행방 사람과 여행 정보 [{ userId, nickname, name, arriveAt, leaveAt }] (시각은 'YYYY-MM-DDTHH:MM' 제주 현지 시각) */
  tripMembers: async (tripId) => {
    const rows = check(
      await supabase.from('trip_members').select('user_id, name, arrive_at, leave_at, profiles(nickname)').eq('trip_id', tripId).order('joined_at')
    );
    return rows.map((r) => ({
      userId: r.user_id, nickname: r.profiles?.nickname || '알 수 없음', name: r.name,
      arriveAt: r.arrive_at?.slice(0, 16) || null, leaveAt: r.leave_at?.slice(0, 16) || null,
    }));
  },

  /** 내 여행 정보 저장 (이름 · 도착 · 떠남) */
  saveTripMember: async (userId, tripId, { name, arriveAt, leaveAt }) => {
    check(
      await supabase.from('trip_members')
        .update({ name: name?.trim() || null, arrive_at: arriveAt || null, leave_at: leaveAt || null })
        .eq('trip_id', tripId).eq('user_id', userId)
    );
  },

  /** 숙소(stay)와 고정 일정(fixed) */
  tripEvents: async (tripId) => {
    const rows = check(await supabase.from('trip_events').select('*').eq('trip_id', tripId).order('start_at'));
    return rows.map(toTripEvent);
  },

  /** 일정 저장: id 가 있으면 고치고 없으면 추가 */
  saveTripEvent: async (tripId, ev) => {
    const row = {
      kind: ev.kind, title: ev.title.trim(), start_at: ev.startAt, end_at: ev.endAt, place_id: ev.placeId || null,
      lat: ev.lat ?? null, lng: ev.lng ?? null, people: ev.people, day_load: ev.dayLoad || null, memo: ev.memo?.trim() || null,
    };
    if (ev.id) check(await supabase.from('trip_events').update(row).eq('id', ev.id));
    else check(await supabase.from('trip_events').insert({ ...row, trip_id: tripId }));
  },

  deleteTripEvent: async (id) => {
    check(await supabase.from('trip_events').delete().eq('id', id));
  },

  /** 여행 채팅 최근 200개 (오래된 것부터) */
  tripMessages: async (tripId) => {
    const rows = check(
      await supabase.from('trip_messages').select('*').eq('trip_id', tripId).order('id', { ascending: false }).limit(200)
    );
    return rows.reverse().map(toTripMessage);
  },

  sendTripMessage: async (_userId, tripId, body, placeId) => {
    const b = body.trim();
    if (!b) throw new ApiError('메시지를 입력해 주세요');
    check(await supabase.from('trip_messages').insert({ trip_id: tripId, body: b.slice(0, 1000), place_id: placeId || null }));
  },

  /** 새 채팅 메시지가 오면 onNew(message) 를 부른다. 그만 받으려면 돌려준 함수를 부른다 */
  subscribeTripMessages: (tripId, onNew) => {
    const ch = supabase
      .channel(`trip-chat-${tripId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'trip_messages', filter: `trip_id=eq.${tripId}` },
        (payload) => onNew(toTripMessage(payload.new)))
      .subscribe();
    return () => supabase.removeChannel(ch);
  },

  // ----- 알림 -----
  /** 이 그룹에서 나에게 온 알림 (최근 50개) */
  notifications: async (_userId, groupId) => {
    const rows = check(
      await supabase
        .from('notifications')
        .select('id, kind, body, checkin_id, actor, created_at, read_at')
        .eq('group_id', groupId)
        .order('created_at', { ascending: false })
        .limit(50)
    );
    return rows.map((n) => ({
      id: n.id, kind: n.kind, body: n.body, checkinId: n.checkin_id, actor: n.actor,
      createdAt: n.created_at, read: Boolean(n.read_at),
    }));
  },

  markNotificationsRead: async (_userId, groupId) => {
    check(await supabase.rpc('mark_notifications_read', { p_group: groupId }));
  },

  /** 푸시 구독용 공개 키 (send-push 함수가 처음 실행될 때 만든다) */
  pushPublicKey: async () => {
    const res = await fetch(`${URL_}/functions/v1/send-push`);
    if (!res.ok) throw new ApiError('알림 서버에 연결하지 못했어요');
    return (await res.json()).publicKey;
  },

  /** 이 기기를 푸시 받는 기기로 저장 (알림 종류 스위치 포함) */
  savePushSubscription: async (_userId, sub, prefs) => {
    check(
      await supabase.rpc('save_push_subscription', {
        p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth: sub.keys.auth,
        p_start: prefs.start, p_done: prefs.done, p_comment: prefs.comment,
      })
    );
  },

  deletePushSubscription: async (_userId, endpoint) => {
    check(await supabase.rpc('delete_push_subscription', { p_endpoint: endpoint }));
  },

  /** 이 기기의 알림 종류 스위치 (저장된 적 없으면 null) */
  pushPrefs: async (_userId, endpoint) => {
    const rows = check(
      await supabase.from('push_subscriptions').select('want_start, want_done, want_comment').eq('endpoint', endpoint)
    );
    if (!rows.length) return null;
    return { start: rows[0].want_start, done: rows[0].want_done, comment: rows[0].want_comment };
  },

  /** 한 사람의 이 그룹 인증 전부 (지운 미션 포함, 사진 포함) */
  memberCheckins: async (groupId, userId) => {
    const ms = check(await supabase.from('missions').select('id').eq('group_id', groupId).eq('user_id', userId));
    if (ms.length === 0) return [];
    const rows = check(
      await supabase.from('checkins').select(CHECKIN_COLS).in('mission_id', ms.map((m) => m.id)).order('check_date')
    );
    const urls = await signPhotos(photoPaths(rows));
    return rows.map((c) => toCheckin(c, urls));
  },

  // ----- 인증 -----
  /** 사진 1장 인증 */
  checkIn: async (_userId, missionId, photo, memo = '') => {
    const path = await uploadPhoto(photo, 'photo');
    // 날짜와 user_id 는 서버 트리거가 정한다
    const res = await supabase
      .from('checkins')
      .insert({ mission_id: missionId, photo_path: path, memo: memo.trim() || null })
      .select(CHECKIN_COLS)
      .single();
    if (res.error) {
      await supabase.storage.from(BUCKET).remove([path]); // 올렸던 사진 정리
      check(res);
    }
    return toCheckin(res.data, {});
  },

  /** 시작·끝 2장 인증의 시작 사진 */
  startCheckIn: async (_userId, missionId, photo, memo = '') => {
    if (memo.length > 100) throw new ApiError('메모는 100자 이하로 해 주세요');
    const path = await uploadPhoto(photo, 'start');
    // 시작할 때 "무슨 운동을 하는지" 메모를 같이 남긴다 (끝 사진 때 이어서 고칠 수 있음)
    const res = await supabase
      .from('checkins')
      .insert({ mission_id: missionId, start_photo_path: path, memo: memo.trim() || null })
      .select(CHECKIN_COLS)
      .single();
    if (res.error) {
      await supabase.storage.from(BUCKET).remove([path]);
      if (res.error.code === '23505') throw new ApiError('오늘은 이미 시작했어요');
      check(res);
    }
    return toCheckin(res.data, {});
  },

  /** 시작·끝 2장 인증의 끝 사진 (같은 날, 시작 후 10분 이상은 서버가 검사) */
  finishCheckIn: async (_userId, checkinId, photo, memo = '') => {
    const path = await uploadPhoto(photo, 'end');
    const res = await supabase
      .from('checkins')
      .update({ photo_path: path, memo: memo.trim() || null })
      .eq('id', checkinId)
      .select(CHECKIN_COLS)
      .single();
    if (res.error) {
      await supabase.storage.from(BUCKET).remove([path]);
      check(res);
    }
    return toCheckin(res.data, {});
  },

  /** 그룹 나가기: 그 그룹의 내 미션과 기록이 지워진다 */
  leaveGroup: async (_userId, groupId) => {
    check(await supabase.rpc('leave_group', { p_group: groupId }));
  },

  /** 방장이 멤버 내보내기 (그 멤버의 이 그룹 기록도 지워진다) */
  kickMember: async (_userId, groupId, targetId) => {
    check(await supabase.rpc('kick_member', { p_group: groupId, p_user: targetId }));
  },

  /** 방장 넘기기 */
  transferOwner: async (_userId, groupId, targetId) => {
    return toGroup(check(await supabase.rpc('transfer_owner', { p_group: groupId, p_user: targetId })));
  },

  // ----- 벌칙 룰렛 -----
  penalties: async (groupId) => {
    const rows = check(await supabase.from('penalties').select('*').eq('group_id', groupId).order('created_at'));
    return rows.map((p) => ({ id: p.id, groupId: p.group_id, title: p.title, createdBy: p.created_by, createdAt: p.created_at }));
  },

  addPenalty: async (userId, groupId, title) => {
    const t = title.trim();
    if (!t) throw new ApiError('벌칙을 입력해 주세요');
    if (t.length > 30) throw new ApiError('벌칙은 30자 이하로 해 주세요');
    check(await supabase.from('penalties').insert({ group_id: groupId, title: t, created_by: userId }));
  },

  deletePenalty: async (_userId, penaltyId) => {
    check(await supabase.from('penalties').delete().eq('id', penaltyId));
  },

  /** 기간 안에서 멤버별 놓친 날 수 (서버가 계산) */
  missedCounts: async (groupId, start, end) => {
    const rows = check(await supabase.rpc('missed_counts', { p_group: groupId, p_start: start, p_end: end }));
    return rows.map((r) => ({ userId: r.user_id, name: r.nickname, missed: r.missed }));
  },

  /** 룰렛 돌리기 (방장만). 사람과 벌칙은 서버가 무작위로 뽑는다 */
  spinRoulette: async (_userId, groupId, start, end, mode) => {
    const r = check(await supabase.rpc('spin_roulette', { p_group: groupId, p_start: start, p_end: end, p_mode: mode }));
    return toResult(r);
  },

  rouletteHistory: async (groupId) => {
    const rows = check(
      await supabase.from('roulette_results').select('*').eq('group_id', groupId).order('created_at', { ascending: false }).limit(30)
    );
    return rows.map(toResult);
  },

  /** 그룹 정보 다시 불러오기 (방장이 바뀌었을 때) */
  getGroup: async (groupId) => {
    const g = check(await supabase.from('groups').select('*').eq('id', groupId).maybeSingle());
    return g ? toGroup(g) : null;
  },

  /** 회원 탈퇴: 내 사진 파일을 지우고, 계정과 모든 기록을 지운다 */
  deleteAccount: async () => {
    const uid = await myId();
    // 사진 파일 먼저 정리 (한 번에 최대 1000개씩)
    for (;;) {
      const files = check(await supabase.storage.from(BUCKET).list(uid, { limit: 1000 }));
      if (!files.length) break;
      check(await supabase.storage.from(BUCKET).remove(files.map((f) => `${uid}/${f.name}`)));
      if (files.length < 1000) break;
    }
    check(await supabase.rpc('delete_my_account'));
    await supabase.auth.signOut();
  },

  /** 그룹 전체의 특정 날짜 인증 (사진 포함). 사진 주소는 고른 날짜 것만 만들어 전송량을 아낀다 */
  groupDay: async (groupId, date) => {
    const missions = check(await supabase.from('missions').select('id').eq('group_id', groupId));
    if (missions.length === 0) return [];
    const rows = check(
      await supabase
        .from('checkins')
        .select(CHECKIN_COLS)
        .in('mission_id', missions.map((m) => m.id))
        .eq('check_date', date)
    );
    const urls = await signPhotos(photoPaths(rows));
    return rows.map((c) => toCheckin(c, urls));
  },

  checkins: async (missionId) => {
    const rows = check(
      await supabase
        .from('checkins')
        .select(CHECKIN_COLS)
        .eq('mission_id', missionId)
        .order('check_date')
    );
    const urls = await signPhotos(photoPaths(rows));
    return rows.map((c) => toCheckin(c, urls));
  },
};
