import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, topicChangeStatus } from './api';

const IS_MOCK = api.mode === 'mock';
// Supabase 에서 켠 소셜 로그인만 버튼을 보여준다. 예) VITE_AUTH_PROVIDERS=kakao,google
const PROVIDERS = (import.meta.env.VITE_AUTH_PROVIDERS || '').split(',').map((s) => s.trim()).filter(Boolean);
import {
  todayKST, msUntilMidnightKST, formatCountdown, monthKST, addDays,
} from './lib/date';
import { enrichMember, missionStart, missionEnd } from './lib/day';
import { getTheme, setTheme } from './lib/theme';
import { compressImage } from './lib/image';
import { DEFAULT_PREFS, currentSubscription, disablePush, enablePush, pushSupport } from './lib/push';
// 제주 여행 화면은 지도 라이브러리와 장소 파일이 커서, 들어갈 때만 불러온다
const JejuTrip = lazy(() => import('./trip/JejuTrip'));

// ---------------------------------------------------------------------
// 공통
// ---------------------------------------------------------------------
function useAsync() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = useCallback(async (fn) => {
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (e) {
      setError(e.message || '문제가 생겼어요');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, go };
}

const OwnerBadge = () => <span className="owner" title="방장">👑 방장</span>;

function Avatar({ name }) {
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <div className="avatar" style={{ background: `hsl(${hue} 65% 55%)` }}>
      {name.slice(0, 1)}
    </div>
  );
}

function Modal({ onClose, children }) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={onClose} aria-label="닫기">×</button>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// 댓글 · 응원
// ---------------------------------------------------------------------
const MeContext = createContext(null); // 지금 로그인한 사람 (댓글 지우기 권한 등에 쓴다)
const EMOJIS = ['❤️', '👏', '🔥', '💪'];

function relTime(iso) {
  const s = Math.floor((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}.${d.getDate()}`;
}

/** 여러 사진의 댓글·응원 수를 한 번에 불러온다. version 이 바뀌면 다시 불러온다 */
function useSocialCounts(ids, version = 0) {
  const [counts, setCounts] = useState({});
  const key = ids.filter(Boolean).join(',');
  useEffect(() => {
    if (!key) { setCounts({}); return; }
    api.socialCounts(key.split(',')).then(setCounts).catch(() => setCounts({}));
  }, [key, version]);
  return counts;
}

/** 사진 옆에 붙는 💬 3 · ❤️ 2 */
function SocialBadge({ count }) {
  if (!count || (!count.comments && !count.reactions)) return null;
  return (
    <span className="social-badge">
      {count.comments > 0 && <span>💬 {count.comments}</span>}
      {count.reactions > 0 && <span>❤️ {count.reactions}</span>}
    </span>
  );
}

/**
 * 내 인증 메모: 언제든지 쓰고 고칠 수 있다 (운동하면서 계속 덧붙이기 등)
 * 저장한 뒤에는 이 칸이 새 메모를 바로 보여주고, onSaved 로 화면 전체를 새로 불러온다
 */
function MemoEditor({ checkin, onSaved }) {
  const me = useContext(MeContext);
  const [memo, setMemo] = useState(checkin.memo || '');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const { busy, error, go } = useAsync();
  useEffect(() => setMemo(checkin.memo || ''), [checkin.memo]);
  if (!me || checkin.userId !== me.id) return memo ? <div className="start-memo">📝 {memo}</div> : null;

  const save = () =>
    go(async () => {
      await api.updateCheckinMemo(me.id, checkin.id, draft);
      setMemo(draft.trim());
      setEditing(false);
      onSaved?.();
    });

  if (editing) {
    return (
      <div className="memo-edit" onClick={(e) => e.stopPropagation()}>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={100} rows={2} placeholder="메모 (100자까지) 예) 하체 · 스쿼트 5세트 → 런지 3세트 추가" autoFocus />
        <div className="memo-edit-actions">
          <span className="muted small">{draft.length}/100</span>
          <button className="btn small" disabled={busy} onClick={() => setEditing(false)}>취소</button>
          <button className="btn small primary" disabled={busy} onClick={save}>저장</button>
        </div>
        {error && <div className="error">{error}</div>}
      </div>
    );
  }
  return (
    <div className="memo-view" onClick={(e) => e.stopPropagation()}>
      <span className={memo ? '' : 'muted'}>📝 {memo || '메모 없음'}</span>
      <button className="link small" onClick={() => { setDraft(memo); setEditing(true); }}>{memo ? '✏️ 고치기' : '✏️ 메모 쓰기'}</button>
    </div>
  );
}

/** 사진 보기 창 아래: 응원 이모지 + 댓글 목록 + 댓글 달기 */
function SocialPanel({ checkin }) {
  const me = useContext(MeContext);
  const [comments, setComments] = useState(null);
  const [reactions, setReactions] = useState([]);
  const [text, setText] = useState('');
  const { busy, error, go } = useAsync();

  const load = useCallback(async () => {
    const [cs, rs] = await Promise.all([api.comments(checkin.id), api.reactions(checkin.id)]);
    setComments(cs);
    setReactions(rs);
  }, [checkin.id]);
  useEffect(() => { load().catch(() => setComments([])); }, [load]);

  if (!me) return null;
  const isMyPhoto = checkin.userId === me.id;

  const submit = (e) => {
    e.preventDefault();
    go(async () => { await api.addComment(me.id, checkin.id, text); setText(''); await load(); });
  };
  const remove = (c) =>
    go(async () => {
      if (!confirm('이 댓글을 지울까요?')) return;
      await api.deleteComment(me.id, c.id);
      await load();
    });
  const toggle = (emoji) => go(async () => { await api.toggleReaction(me.id, checkin.id, emoji); await load(); });

  return (
    <div className="social">
      <div className="reactions">
        {EMOJIS.map((e) => {
          const n = reactions.filter((r) => r.emoji === e).length;
          const mine = reactions.some((r) => r.emoji === e && r.userId === me.id);
          return (
            <button key={e} className={`reaction ${mine ? 'on' : ''}`} disabled={busy} onClick={() => toggle(e)}>
              {e} {n > 0 && <b>{n}</b>}
            </button>
          );
        })}
      </div>

      <div className="comments">
        <div className="comments-title">💬 댓글 {comments ? comments.length : ''}</div>
        {comments === null && <p className="muted small">불러오는 중…</p>}
        {comments?.length === 0 && <p className="muted small">첫 댓글을 남겨 보세요.</p>}
        {comments?.map((c) => (
          <div key={c.id} className="comment">
            <Avatar name={c.nickname} />
            <div className="comment-body">
              <div>
                <b>{c.nickname}</b> <span className="muted small">{relTime(c.createdAt)}</span>
              </div>
              <div className="comment-text">{c.body}</div>
            </div>
            {(c.userId === me.id || isMyPhoto) && (
              <button className="link small" disabled={busy} onClick={() => remove(c)} aria-label="댓글 지우기">✕</button>
            )}
          </div>
        ))}
        <form className="comment-form" onSubmit={submit}>
          <input placeholder="댓글 달기…" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} />
          <button className="btn primary" disabled={busy || !text.trim()}>등록</button>
        </form>
        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}

/** 인증 사진 크게 보기. 시작·끝 2장 인증이면 두 장과 걸린 시간을 함께 보여준다 */
function PhotoViewer({ checkin, title, sub, onClose }) {
  const c = checkin;
  const time = (iso) => iso && new Date(iso).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });
  return (
    <Modal onClose={onClose}>
      {c.multi &&
        (c.photos || []).map((p, i) => (
          <div key={p.id}>
            <div className="viewer-label">🍽 {i + 1}번째 · {time(p.createdAt)}{p.memo && ` · ${p.memo}`}</div>
            <img className="viewer-img" src={p.photo} alt={`${i + 1}번째 사진`} />
          </div>
        ))}
      {c.startPhoto && (
        <>
          <div className="viewer-label">🏃 시작 {time(c.startedAt)}</div>
          <img className="viewer-img" src={c.startPhoto} alt="시작 사진" />
        </>
      )}
      {c.photo && !c.multi && (
        <>
          {c.startPhoto && <div className="viewer-label">🏁 끝 {time(c.completedAt)}</div>}
          <img className="viewer-img" src={c.photo} alt="인증 사진" />
        </>
      )}
      {c.startPhoto && !c.photo && (
        <div className="viewer-label muted">
          {c.checkDate === todayKST() ? `끝 사진 아직 · ${runningText(c)}` : '끝 사진 없음 (시작만 함)'}
        </div>
      )}
      <div className="viewer-title">{title}</div>
      {durationText(c) && <div className="muted">⏱ {durationText(c)}</div>}
      {/* 사진 1장·시작·끝 인증은 메모를 보여주고, 내 것이면 고칠 수 있다 (여러 장은 사진마다 메모) */}
      {c.id && !c.multi ? <MemoEditor checkin={c} /> : sub && <div className="muted">{sub}</div>}
      {c.id && <SocialPanel checkin={c} />}
    </Modal>
  );
}

// ---------------------------------------------------------------------
// 로그인 (Supabase: 이메일 + 비밀번호 / 구글 / 카카오)
// 비밀번호 방식은 앱 안에서 바로 로그인되므로 아이폰 홈 화면 앱(PWA)에서도 된다.
// ---------------------------------------------------------------------
function RealLogin() {
  // login: 로그인 / signup: 회원가입 / confirm: 가입 후 메일 확인 안내 / reset: 비밀번호 찾기
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [notice, setNotice] = useState('');
  const { busy, error, setError, go } = useAsync();

  const switchTo = (m) => { setMode(m); setError(''); setNotice(''); setPassword(''); setPassword2(''); };

  const submit = (e) => {
    e.preventDefault();
    if (mode === 'login') {
      go(() => api.signIn(email, password)); // 성공하면 App 이 알아서 다음 화면으로 넘어간다
    } else if (mode === 'signup') {
      if (password !== password2) { setError('비밀번호가 서로 달라요'); return; }
      go(async () => {
        const { needsConfirm } = await api.signUp(email, password);
        if (needsConfirm) switchTo('confirm');
      });
    } else if (mode === 'reset') {
      go(async () => {
        await api.sendPasswordReset(email);
        setNotice('비밀번호 재설정 메일을 보냈어요. 메일의 링크를 눌러 새 비밀번호를 정한 뒤, 여기서 로그인해 주세요.');
      });
    }
  };

  const title = { login: '로그인', signup: '회원가입', reset: '비밀번호 찾기' }[mode];

  return (
    <div className="center-screen">
      <img className="logo-img" src={`${import.meta.env.BASE_URL}pwa-192.png`} alt="" />
      <h1>우리끼리</h1>
      <p className="muted">친구들끼리 매일 미션 인증하고, 여행도 같이 짜요</p>
      <div className="stack login-box">
        {PROVIDERS.includes('kakao') && (
          <button className="btn kakao" disabled={busy} onClick={() => go(() => api.signInWithProvider('kakao'))}>
            카카오로 시작하기
          </button>
        )}
        {PROVIDERS.includes('google') && (
          <button className="btn google" disabled={busy} onClick={() => go(() => api.signInWithProvider('google'))}>
            구글로 시작하기
          </button>
        )}
        {PROVIDERS.length > 0 && <div className="or">또는</div>}

        {mode === 'confirm' ? (
          <div className="stack">
            <div className="success">
              📬 <b>{email}</b>로 확인 메일을 보냈어요.<br />
              메일의 <b>확인 링크</b>를 눌러 주세요. 노트북이나 다른 기기에서 눌러도 괜찮아요.
            </div>
            <button className="btn primary" onClick={() => switchTo('login')}>확인했어요, 로그인하기</button>
            <button
              className="link small"
              disabled={busy}
              onClick={() => go(async () => { await api.resendConfirm(email); setNotice('확인 메일을 다시 보냈어요.'); })}
            >
              메일이 안 왔어요 (다시 보내기)
            </button>
            {notice && <div className="notice">{notice}</div>}
          </div>
        ) : (
          <form onSubmit={submit} className="stack">
            <h3>{title}</h3>
            <input type="email" placeholder="이메일 주소" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            {mode !== 'reset' && (
              <input
                type="password"
                placeholder="비밀번호 (6자 이상)"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
            {mode === 'signup' && (
              <input
                type="password"
                placeholder="비밀번호 확인"
                autoComplete="new-password"
                value={password2}
                onChange={(e) => setPassword2(e.target.value)}
              />
            )}
            <button className="btn primary" disabled={busy}>
              {mode === 'login' ? '로그인' : mode === 'signup' ? '가입하기' : '재설정 메일 받기'}
            </button>
            {notice && <div className="notice">{notice}</div>}
            <div className="login-links">
              {mode !== 'login' && <button type="button" className="link small" onClick={() => switchTo('login')}>로그인</button>}
              {mode !== 'signup' && <button type="button" className="link small" onClick={() => switchTo('signup')}>처음이에요 (회원가입)</button>}
              {mode !== 'reset' && <button type="button" className="link small" onClick={() => switchTo('reset')}>비밀번호를 잊었어요</button>}
            </div>
          </form>
        )}
        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}

/** 비밀번호 재설정 메일의 링크로 들어왔을 때 새 비밀번호를 정하는 화면 */
function NewPassword({ onDone }) {
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, setError, go } = useAsync();
  const submit = (e) => {
    e.preventDefault();
    if (password !== password2) { setError('비밀번호가 서로 달라요'); return; }
    go(async () => { await api.updatePassword(password); setDone(true); });
  };
  return (
    <div className="center-screen">
      <div className="logo">🔑</div>
      <h2>새 비밀번호 정하기</h2>
      {done ? (
        <div className="stack login-box">
          <div className="success">비밀번호를 바꿨어요. 아이폰 앱에서도 새 비밀번호로 로그인하면 돼요.</div>
          <button className="btn primary" onClick={onDone}>계속하기</button>
        </div>
      ) : (
        <form onSubmit={submit} className="stack login-box">
          <input type="password" placeholder="새 비밀번호 (6자 이상)" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <input type="password" placeholder="새 비밀번호 확인" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
          <button className="btn primary" disabled={busy}>비밀번호 바꾸기</button>
          {error && <div className="error">{error}</div>}
        </form>
      )}
    </div>
  );
}

function NicknameSetup({ user, onDone, onLogout }) {
  const [name, setName] = useState('');
  const { busy, error, go } = useAsync();
  const submit = (e) => {
    e.preventDefault();
    go(async () => onDone(await api.updateNickname(user.id, name)));
  };
  return (
    <div className="center-screen">
      <div className="logo">👋</div>
      <h2>친구들에게 보일 닉네임을 정해 주세요</h2>
      <form onSubmit={submit} className="stack">
        <input placeholder="닉네임" value={name} onChange={(e) => setName(e.target.value)} maxLength={20} autoFocus />
        <button className="btn primary" disabled={busy || !name.trim()}>시작하기</button>
        {error && <div className="error">{error}</div>}
      </form>
      <button className="link small" onClick={onLogout}>다른 계정으로 로그인</button>
    </div>
  );
}

// ---------------------------------------------------------------------
// 로그인 (프로토타입: 닉네임만 입력)
// ---------------------------------------------------------------------
function Login({ onLogin }) {
  const [name, setName] = useState('');
  const { busy, error, go } = useAsync();
  const submit = (e) => {
    e.preventDefault();
    go(async () => onLogin(await api.login(name)));
  };
  return (
    <div className="center-screen">
      <img className="logo-img" src={`${import.meta.env.BASE_URL}pwa-192.png`} alt="" />
      <h1>우리끼리</h1>
      <p className="muted">친구들끼리 매일 미션 인증하고, 여행도 같이 짜요</p>
      <form onSubmit={submit} className="stack">
        <input placeholder="닉네임" value={name} onChange={(e) => setName(e.target.value)} maxLength={20} autoFocus />
        <button className="btn primary" disabled={busy}>시작하기</button>
        {error && <div className="error">{error}</div>}
      </form>
      <p className="hint">프로토타입이라 닉네임만으로 들어가요. 실제 버전에서는 카카오·구글 로그인을 붙여요.</p>
    </div>
  );
}

// ---------------------------------------------------------------------
// 그룹 선택 / 만들기 / 참여
// ---------------------------------------------------------------------
function GroupPicker({ user, onPick, onTrip, onLogout }) {
  const [groups, setGroups] = useState([]);
  const [trips, setTrips] = useState([]);
  const [kind, setKind] = useState('mission'); // 새로 만들 방 종류: mission(미션 그룹) | trip(🍊 여행방)
  const [dates, setDates] = useState({ start: '', end: '' }); // 여행방 날짜
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const { busy, error, go } = useAsync();

  useEffect(() => {
    api.myGroups(user.id).then(setGroups);
    api.myTrips(user.id).then(setTrips).catch(() => setTrips([]));
  }, [user.id]);

  const create = () =>
    go(async () => {
      if (kind === 'trip') onTrip(await api.createTrip(user.id, name, dates.start, dates.end));
      else onPick(await api.createGroup(user.id, name));
    });

  // 초대코드는 하나의 칸에: 미션 그룹 코드인지 먼저 보고, 아니면 여행방 코드인지 본다
  const join = () =>
    go(async () => {
      try {
        onPick(await api.joinGroup(user.id, code));
      } catch (e) {
        if (!/찾을 수 없/.test(e.message)) throw e;
        try {
          onTrip(await api.joinTrip(user.id, code));
        } catch (e2) {
          if (/찾을 수 없/.test(e2.message)) throw new Error('초대코드를 찾을 수 없어요');
          throw e2;
        }
      }
    });

  return (
    <div className="page">
      <header className="topbar">
        <h2>{user.nickname}님의 방</h2>
        <button className="link" onClick={onLogout}>로그아웃</button>
      </header>

      {(groups.length > 0 || trips.length > 0) && (
        <section className="card">
          <h3>내 방</h3>
          {groups.map((g) => (
            <button key={g.id} className="row-btn" onClick={() => onPick(g)}>
              <span>✅ {g.name} <span className="muted small">미션 그룹</span></span>
              <span className="muted">›</span>
            </button>
          ))}
          {trips.map((t) => (
            <button key={t.id} className="row-btn" onClick={() => onTrip(t)}>
              <span>
                {t.kind === 'free' ? '🧳 ' : t.name.startsWith('🍊') ? '' : '🍊 '}{t.name}{' '}
                <span className="muted small">
                  여행방{t.startDate ? ` · ${Number(t.startDate.slice(5, 7))}/${Number(t.startDate.slice(8))}~${Number(t.endDate.slice(5, 7))}/${Number(t.endDate.slice(8))}` : ''} · 👥 {t.memberCount}명
                </span>
              </span>
              <span className="muted">›</span>
            </button>
          ))}
        </section>
      )}

      <section className="card stack">
        <h3>새 방 만들기</h3>
        <div className="kind-pick">
          <button className={kind === 'mission' ? 'on' : ''} onClick={() => setKind('mission')}>
            ✅ 미션 그룹<small>매일 사진으로 인증</small>
          </button>
          <button className={kind === 'trip' ? 'on' : ''} onClick={() => setKind('trip')}>
            🧳 여행방<small>우리나라 어디든</small>
          </button>
        </div>
        <input
          placeholder={kind === 'trip' ? '예) 부산 먹방 여행' : '예) 갓생 크루'}
          value={name} onChange={(e) => setName(e.target.value)} maxLength={30}
        />
        {kind === 'trip' && (
          <div className="trip-dates">
            <label>가는 날<input type="date" value={dates.start} onChange={(e) => setDates((d) => ({ start: e.target.value, end: d.end && d.end >= e.target.value ? d.end : e.target.value }))} /></label>
            <label>오는 날<input type="date" value={dates.end} min={dates.start || undefined} onChange={(e) => setDates((d) => ({ ...d, end: e.target.value }))} /></label>
          </div>
        )}
        <button className="btn primary" disabled={busy} onClick={create}>
          {kind === 'trip' ? '여행방 만들기' : '미션 그룹 만들기'}
        </button>
      </section>

      <section className="card stack">
        <h3>초대코드로 참여</h3>
        <p className="muted small">미션 그룹 코드든 여행방 코드든 여기에 넣으면 돼요.</p>
        <input placeholder="초대코드" value={code} onChange={(e) => setCode(e.target.value.trim().toUpperCase())} maxLength={8} />
        <button className="btn" disabled={busy} onClick={join}>
          참여하기
        </button>
      </section>

      {error && <div className="error">{error}</div>}

      {IS_MOCK && (
        <section className="card demo">
          <h3>🧪 화면 미리보기</h3>
          <p className="muted">친구 3명과 지난 3주 기록이 들어간 데모 그룹을 만들어요. 여행방 코드 JEJUDEMO 도 함께 생겨요.</p>
          <button className="btn" disabled={busy} onClick={() => go(async () => onPick(await api.seedDemo(user.id)))}>
            데모 그룹 만들기
          </button>
        </section>
      )}
    </div>
  );
}

// 🍊 제주 여행 화면 (지도·일정·채팅은 처음 열 때만 불러온다)
function TripScreen({ user, trip, onExit }) {
  const loading = <div className="center-screen muted">제주 여행 지도를 불러오는 중…</div>;
  return (
    <Suspense fallback={loading}>
      <JejuTrip user={user} trip={trip} onExit={onExit} renderGuide={(onBack) => <UsageGuide onBack={onBack} />} />
    </Suspense>
  );
}
// ---------------------------------------------------------------------
// 인증하기 (사진 필수)
// ---------------------------------------------------------------------
/** 인증 상태: done(완료) / progress(시작만 함, 끝 사진 전) / none */
// 여러 장 인증은 최소 장수를 채우면 photo(대표 사진)가 생겨서 done, 덜 올렸으면 progress
const checkinState = (c) => (!c ? 'none' : c.photo ? 'done' : c.startPhoto || c.photos?.length ? 'progress' : 'none');
const MIN_MINUTES = 10;
const minutesSince = (iso, until = Date.now()) => Math.floor((new Date(until) - new Date(iso)) / 60e3);
const minText = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
const clockKST = (iso) => iso && new Date(iso).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });

/** 완료한 시작·끝 인증의 걸린 시간 + 시각. 예) 1시간 12분 (18:05 → 19:17) */
const durationText = (c) => {
  if (!c?.startedAt || !c?.completedAt) return '';
  return `${minText(minutesSince(c.startedAt, c.completedAt))} (${clockKST(c.startedAt)} → ${clockKST(c.completedAt)})`;
};

/** 진행 중인 인증의 경과 시간. 스톱워치 모양 01:23:45 */
const stopwatch = (iso) => {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};

/** 진행 중인 인증 한 줄 요약. 예) 🏃 32분째 (18:05 시작) */
const runningText = (c) =>
  c.multi ? `🍽 ${c.photos?.length || 0}장 올림` : `🏃 ${minText(minutesSince(c.startedAt))}째 (${clockKST(c.startedAt)} 시작)`;
/** 지난날 완료 못 한 인증 설명 */
const unfinishedText = (c) => (c.multi ? `△ ${c.photos?.length || 0}장 (기준 미달)` : `△ 시작만 함 (${clockKST(c.startedAt)} 시작)`);

/** 시작·끝 사진을 나란히 보여준다 (사진 1장 미션이면 한 장만) */
function PhotoPair({ c, size = '' }) {
  if (!c) return null;
  if (c.multi) {
    // 여러 장 인증: 사진을 나란히 (최대 4장)
    return (
      <div className="photo-pair">
        {(c.photos || []).map((p) => (
          <figure key={p.id}>
            <img className={`thumb ${size}`} src={p.photo} alt="" />
            <figcaption>{clockKST(p.createdAt)}</figcaption>
          </figure>
        ))}
      </div>
    );
  }
  return (
    <div className="photo-pair">
      {c.startPhoto && (
        <figure>
          <img className={`thumb ${size}`} src={c.startPhoto} alt="시작" />
          <figcaption>시작</figcaption>
        </figure>
      )}
      {c.photo && (
        <figure>
          <img className={`thumb ${size}`} src={c.photo} alt="완료" />
          {c.startPhoto && <figcaption>끝</figcaption>}
        </figure>
      )}
    </div>
  );
}

function CheckInModal({ user, mission, step = 'single', checkin, onDone, onClose }) {
  // step: single(사진 1장) / start(시작 사진) / end(끝 사진) / multi(여러 장 중 한 장 추가)
  const [photo, setPhoto] = useState(null);
  // 끝 사진일 때는 시작할 때 적은 메모를 미리 채워 두고 이어서 고칠 수 있게 한다
  const [memo, setMemo] = useState(step === 'end' ? checkin?.memo || '' : '');
  const { busy, error, setError, go } = useAsync();
  const count = checkin?.photos?.length || 0;
  const title = { single: '오늘의 인증', start: '🏃 시작 사진', end: '🏁 끝 사진', multi: `🍽 사진 추가 (${count + 1}/${MAX_MULTI_PHOTOS})` }[step];
  const placeholder = {
    single: '한 줄 메모 (선택)',
    start: '오늘 할 운동 (선택) 예) 하체 · 스쿼트 5세트',
    end: '한 줄 메모 (선택) 예) 하체 끝! 스쿼트 80kg',
    multi: '메모 (선택) 예) 점심 · 닭가슴살 샐러드',
  }[step];
  const submit = () =>
    go(async () => {
      if (step === 'start') await api.startCheckIn(user.id, mission.id, photo, memo);
      else if (step === 'end') await api.finishCheckIn(user.id, checkin.id, photo, memo);
      else if (step === 'multi') await api.addMultiPhoto(user.id, mission.id, photo, memo);
      else await api.checkIn(user.id, mission.id, photo, memo);
      onDone();
    });

  const pick = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setPhoto(await compressImage(file));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <Modal onClose={onClose}>
      <h3>{title}</h3>
      <p className="muted">{mission.topic}</p>
      {step === 'start' && <p className="small notice">시작 사진을 올리고 <b>10분 이상</b> 지난 뒤, 자정 전에 끝 사진을 올리면 완료돼요.</p>}
      <label className={`photo-drop ${photo ? 'has' : ''}`}>
        {photo ? <img src={photo} alt="미리보기" /> : <span>📷<br />사진을 찍거나 골라 주세요<br /><small>(필수)</small></span>}
        <input type="file" accept="image/*" capture="environment" onChange={pick} hidden />
      </label>
      <input placeholder={placeholder} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={100} />
      {step === 'end' && checkin?.memo && <p className="muted small">시작할 때 적은 메모예요. 그대로 두거나 고쳐서 완료해도 돼요.</p>}
      {error && <div className="error">{error}</div>}
      <button className="btn primary full" disabled={!photo || busy} onClick={submit}>
        {!photo ? '사진을 먼저 올려 주세요' : step === 'start' ? '시작하기' : step === 'multi' ? '사진 올리기' : '인증 완료하기'}
      </button>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// 하루 상태 표시 (미션 여러 개 + 휴일)
// ---------------------------------------------------------------------
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const dowOf = (ymd) => DOW[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
const DAY_BADGE = {
  done: ['ok', '완료 ✅'],
  holiday: ['holiday', '🏖 휴일'],
  pending: ['wait', '아직'],
  partial: ['partial', '△ 일부만'],
  missed: ['miss', '놓침'],
  rejected: ['rejected', '🚫 무효'],
  none: ['miss', '-'],
};
const JUDGE_DAYS = 7; // 무효 처리·의심 표시는 오늘 포함 최근 7일

/**
 * 방장의 무효 처리 / 멤버의 의심 표시 (그 사람의 그날 전체)
 *  - 무효면: 누가 왜 무효 처리했는지 보여주고, 방장은 취소 가능
 *  - 아니면: 방장은 "이날 무효 처리", 다른 멤버는 "🤔 의심돼요" 토글
 */
function DayJudge({ group, board, member, day, reload }) {
  const me = useContext(MeContext);
  const { busy, error, go } = useAsync();
  if (!me) return null;
  const today = todayKST();
  const inWindow = day <= today && day >= addDays(today, -JUDGE_DAYS);
  const status = member.day(day).status;
  if (status === 'holiday' || status === 'none') return null;
  const isOwner = group.ownerId === me.id;
  const isSelf = member.user.id === me.id;
  const rejection = member.rejectionByDay[day];
  const flags = member.flagsByDay[day] || [];
  const iFlagged = flags.includes(me.id);
  const nameOf = (id) => board.find((b) => b.user.id === id)?.user.nickname || '알 수 없음';

  const reject = () =>
    go(async () => {
      const reason = prompt(`${member.user.nickname}님의 이날 인증을 무효 처리할까요?\n놓친 날로 바뀌고 연속 기록이 끊겨요.\n사유를 적어 주세요 (안 적어도 돼요)`);
      if (reason === null) return; // 취소
      await api.rejectDay(me.id, group.id, member.user.id, day, reason);
      reload();
    });
  const cancel = () =>
    go(async () => {
      if (!confirm('무효 처리를 취소할까요? 원래 인증 상태로 돌아가요.')) return;
      await api.cancelReject(me.id, group.id, member.user.id, day);
      reload();
    });
  const flag = () => go(async () => { await api.toggleFlag(me.id, group.id, member.user.id, day); reload(); });

  return (
    <div className="judge">
      {rejection && (
        <div className="judge-rejected">
          🚫 <b>{nameOf(rejection.rejectedBy)}</b>(방장)이 무효 처리했어요{rejection.reason ? ` · "${rejection.reason}"` : ''}
        </div>
      )}
      {flags.length > 0 && (
        <div className="judge-flags">🤔 의심 {flags.length}명 · {flags.map(nameOf).join(', ')}</div>
      )}
      {inWindow && (
        <div className="judge-actions">
          {isOwner && !rejection && (
            <button className="btn small danger" disabled={busy} onClick={reject}>🚫 이날 무효 처리</button>
          )}
          {isOwner && rejection && (
            <button className="btn small" disabled={busy} onClick={cancel}>무효 취소</button>
          )}
          {!isSelf && !rejection && (
            <button className={`btn small ${iFlagged ? 'flag-on' : ''}`} disabled={busy} onClick={flag}>
              🤔 {iFlagged ? '의심 취소' : '의심돼요'}
            </button>
          )}
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
const PAGE_SIZE = 10; // 기록 목록 한 페이지에 보여줄 날짜 수

const missionTitle = (member, missionId) => {
  const m = member.missions.find((x) => x.id === missionId);
  if (!m) return '';
  return m.deletedAt ? `${m.topic} (지운 미션)` : m.topic;
};

/** 최근 7일 점 */
function WeekDots({ member }) {
  if (!member.missions.length) return null;
  const today = todayKST();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  return (
    <div className="week">
      {days.map((d) => (
        <div key={d} className="week-day">
          <span className={`dot ${member.day(d).status}`} title={d} />
          <small>{d === today ? '오늘' : dowOf(d)}</small>
        </div>
      ))}
    </div>
  );
}

/** 오늘 탭 내 카드의 미션 한 줄: 상태에 따라 인증 버튼 / 진행 중 / 완료 사진 */
/** 여러 장 인증 미션 한 줄: 올린 사진들 + 사진 추가 칸 */
function MultiCheckRow({ mission, checkin, social, onCheck, onView, onEditPhoto }) {
  const cs = checkinState(checkin);
  const photos = checkin?.photos || [];
  const min = mission.minPhotos || 1;
  return (
    <div className={`mission-row is-${cs}`}>
      <div className="mission-row-head">
        <div>
          <b>{mission.topic}</b>
          <div className="muted small">{PHOTO_MODE_LABEL.multi} · {min}장 이상이면 완료</div>
        </div>
        {cs === 'done' ? <span className="badge ok">완료</span> : <span className="badge wait">{photos.length}/{min}장</span>}
      </div>
      <div className="multi-grid">
        {photos.map((p) => (
          <button key={p.id} className="multi-thumb" onClick={() => onEditPhoto(p)}>
            <img src={p.photo} alt="" />
            <span className="multi-time">{clockKST(p.createdAt)}</span>
            {p.memo && <span className="multi-memo">{p.memo}</span>}
          </button>
        ))}
        {photos.length < MAX_MULTI_PHOTOS && (
          <button className="multi-add" onClick={() => onCheck('multi')}>
            <b>＋</b>
            <span>사진 추가</span>
          </button>
        )}
      </div>
      <div className="muted small">
        오늘 {photos.length}/{MAX_MULTI_PHOTOS}장 · 사진을 누르면 메모를 고치거나 지울 수 있어요 (오늘만)
      </div>
      {cs === 'done' && (
        <button className="link small social-link" onClick={onView}>
          💬 댓글·응원 보기 <SocialBadge count={social} />
        </button>
      )}
    </div>
  );
}

/** 여러 장 인증 사진 한 장: 메모 고치기 / 지우기 (오늘만) */
function MultiPhotoEditModal({ user, checkin, photo, onDone, onClose }) {
  const [memo, setMemo] = useState(photo.memo || '');
  const { busy, error, go } = useAsync();
  const save = () => go(async () => { await api.updateMultiPhotoMemo(user.id, checkin.id, photo.id, memo); onDone(); });
  const remove = () =>
    go(async () => {
      if (!confirm('이 사진을 지울까요?')) return;
      await api.deleteMultiPhoto(user.id, checkin.id, photo.id);
      onDone();
    });
  return (
    <Modal onClose={onClose}>
      <h3>🍽 사진 고치기</h3>
      <img className="viewer-img" src={photo.photo} alt="" />
      <p className="muted small">{clockKST(photo.createdAt)}에 올린 사진</p>
      <div className="stack">
        <input placeholder="메모 (선택)" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={100} />
        <button className="btn primary" disabled={busy || memo === (photo.memo || '')} onClick={save}>메모 저장</button>
        <button className="btn danger" disabled={busy} onClick={remove}>이 사진 지우기</button>
        {error && <div className="error">{error}</div>}
      </div>
    </Modal>
  );
}

function MissionCheckRow({ mission, checkin, social, onCheck, onView, onEditPhoto, onMemoSaved }) {
  if (mission.photoMode === 'multi' || checkin?.multi) {
    return <MultiCheckRow mission={mission} checkin={checkin} social={social} onCheck={onCheck} onView={onView} onEditPhoto={onEditPhoto} />;
  }
  const cs = checkinState(checkin);
  const elapsed = cs === 'progress' ? minutesSince(checkin.startedAt) : 0;
  const waitMin = Math.max(0, MIN_MINUTES - elapsed);
  return (
    <div className={`mission-row is-${cs}`}>
      <div className="mission-row-head">
        <div>
          <b>{mission.topic}</b>
          <div className="muted small">{PHOTO_MODE_LABEL[mission.photoMode || 'single']}</div>
        </div>
        {cs === 'done' && <span className="badge ok">완료</span>}
        {cs === 'progress' && <span className="badge run">🏃 진행 중</span>}
      </div>
      {cs === 'done' && (
        <div className="clickable" onClick={onView}>
          <PhotoPair c={checkin} />
          {durationText(checkin) && <div className="small">⏱ {durationText(checkin)}</div>}
          <SocialBadge count={social} />
          <div className="muted small">사진을 누르면 댓글과 응원을 볼 수 있어요</div>
          <MemoEditor checkin={checkin} onSaved={onMemoSaved} />
        </div>
      )}
      {cs === 'progress' && (
        <>
          <div className="stopwatch-row">
            <PhotoPair c={checkin} />
            {/* 오늘 탭이 1초마다 다시 그려져서 스톱워치가 움직인다 */}
            <div className="stopwatch">
              <span className="stopwatch-label">⏱ 경과 시간</span>
              <b>{stopwatch(checkin.startedAt)}</b>
              <span className="muted small">{clockKST(checkin.startedAt)} 시작</span>
            </div>
          </div>
          <MemoEditor checkin={checkin} onSaved={onMemoSaved} />
          <div className="muted small">{waitMin > 0 ? `${waitMin}분 뒤부터 끝 사진을 올릴 수 있어요` : '끝났으면 끝 사진을 올려 주세요'}</div>
          <button className="btn primary" disabled={waitMin > 0} onClick={() => onCheck('end')}>🏁 끝 사진 찍기</button>
        </>
      )}
      {cs === 'none' &&
        (mission.photoMode === 'start_end' ? (
          <button className="btn primary" onClick={() => onCheck('start')}>🏃 시작 사진 찍기</button>
        ) : (
          <button className="btn primary" onClick={() => onCheck('single')}>📷 사진으로 인증하기</button>
        ))}
    </div>
  );
}

// ---------------------------------------------------------------------
// 탭 1: 오늘 (그룹 현황판)
// ---------------------------------------------------------------------
function TodayTab({ user, group, board, reload, goMission }) {
  const [left, setLeft] = useState(msUntilMidnightKST());
  const [checking, setChecking] = useState(null); // { mission, step }
  const [editingPhoto, setEditingPhoto] = useState(null); // 여러 장 인증 사진 고치기 { checkin, photo }
  const [viewing, setViewing] = useState(null); // { checkin, title }
  const [friend, setFriend] = useState(null);
  const [socialVer, setSocialVer] = useState(0);
  const holiday = useAsync();

  // 내 사진에 달린 새 댓글 (마지막으로 확인한 뒤로). 확인 시각은 이 휴대폰에 저장한다
  const seenKey = `woorikkiri-comments-seen-${user.id}-${group.id}`;
  const [newComments, setNewComments] = useState([]);
  const [showNew, setShowNew] = useState(false);
  // 방장이 내 인증을 무효 처리한 알림 (확인한 시각은 이 휴대폰에 저장)
  const rejSeenKey = `woorikkiri-rejections-seen-${user.id}-${group.id}`;
  const [rejSeen, setRejSeen] = useState(() => localStorage.getItem(rejSeenKey) || '');
  useEffect(() => {
    const since = localStorage.getItem(seenKey) || new Date(Date.now() - 3 * 86400e3).toISOString();
    api.newComments(user.id, group.id, since).then(setNewComments).catch(() => setNewComments([]));
  }, [seenKey, user.id, group.id, socialVer, board]);
  const openNew = () => {
    setShowNew(newComments);
    localStorage.setItem(seenKey, new Date().toISOString());
    setNewComments([]);
  };

  // 오늘 인증 사진들의 댓글·응원 수
  const social = useSocialCounts(board.flatMap((b) => Object.values(b.todayCheckins).map((c) => c.id)), socialVer);
  const sumSocial = (b) =>
    Object.values(b.todayCheckins).reduce(
      (acc, c) => ({ comments: acc.comments + (social[c.id]?.comments || 0), reactions: acc.reactions + (social[c.id]?.reactions || 0) }),
      { comments: 0, reactions: 0 }
    );

  useEffect(() => {
    let day = todayKST();
    const t = setInterval(() => {
      setLeft(msUntilMidnightKST());
      if (todayKST() !== day) {
        day = todayKST();
        reload(); // 자정이 지나면 현황 새로고침
      }
    }, 1000);
    return () => clearInterval(t);
  }, [reload]);

  const me = board.find((b) => b.user.id === user.id);
  const others = board.filter((b) => b.user.id !== user.id);
  const playing = board.filter((b) => ['done', 'pending'].includes(b.today.status));
  const doneCount = playing.filter((b) => b.today.status === 'done').length;
  const holidayCount = board.filter((b) => b.today.status === 'holiday').length;
  const urgent = left < 3 * 3600e3;

  const isHoliday = me.today.status === 'holiday';
  const checkedToday = Object.keys(me.todayCheckins).length > 0;
  const canUseHoliday = me.active.length > 0 && !isHoliday && !checkedToday && !me.holidayThisWeek;

  const useHoliday = () =>
    holiday.go(async () => {
      if (!confirm('오늘을 휴일로 쓸까요?\n이번 주(월~일)에는 한 번만 쓸 수 있어요. 오늘 안에는 취소할 수 있어요.')) return;
      await api.useHoliday(user.id, group.id);
      reload();
    });
  const cancelHoliday = () =>
    holiday.go(async () => {
      await api.cancelHoliday(user.id, group.id);
      reload();
    });

  return (
    <>
      <section className="hero">
        <div className="muted small">{todayKST().replaceAll('-', '. ')} · 오늘 마감까지</div>
        <div className={`countdown ${urgent ? 'urgent' : ''}`}>{formatCountdown(left)}</div>
        <div className="progress">
          <div className="bar" style={{ width: `${playing.length ? (doneCount / playing.length) * 100 : 0}%` }} />
        </div>
        <div className="small">
          {doneCount} / {playing.length}명 완료{holidayCount > 0 && ` · 🏖 휴일 ${holidayCount}명`}
        </div>
      </section>

      {(() => {
        const fresh = (me.rejections || []).filter((r) => r.createdAt > rejSeen).sort((a, b) => b.day.localeCompare(a.day));
        if (!fresh.length) return null;
        const ownerName = (id) => board.find((b) => b.user.id === id)?.user.nickname || '방장';
        return (
          <div className="rejected-notice">
            {fresh.map((r) => (
              <div key={r.day}>
                🚫 <b>{ownerName(r.rejectedBy)}</b>(방장)이 <b>{r.day.slice(5).replace('-', '.')}</b> 인증을 무효 처리했어요
                {r.reason && <span className="muted small"> · "{r.reason}"</span>}
              </div>
            ))}
            <button
              className="btn small"
              onClick={() => { const now = new Date().toISOString(); localStorage.setItem(rejSeenKey, now); setRejSeen(now); }}
            >
              확인했어요
            </button>
          </div>
        );
      })()}

      {newComments.length > 0 && (
        <button className="new-comments" onClick={openNew}>
          <span>💬 내 사진에 새 댓글 <b>{newComments.length}개</b></span>
          <span className="muted small">{newComments[0].nickname}: {newComments[0].body.slice(0, 18)}{newComments[0].body.length > 18 ? '…' : ''}</span>
        </button>
      )}

      {showNew && (
        <Modal onClose={() => setShowNew(false)}>
          <h3>💬 새 댓글</h3>
          <div className="stack new-comment-list">
            {showNew.map((c) => (
              <div
                key={c.id}
                className="comment clickable"
                onClick={() => { setShowNew(false); setViewing({ checkin: c.checkin, title: `${me.user.nickname} · ${c.topic}` }); }}
              >
                <Avatar name={c.nickname} />
                <div className="comment-body">
                  <div><b>{c.nickname}</b> <span className="muted small">{relTime(c.createdAt)}</span></div>
                  <div className="comment-text">{c.body}</div>
                  <div className="muted small">{c.topic} · {c.checkin.checkDate.slice(5).replace('-', '.')} 사진</div>
                </div>
                {c.checkin.photo && <img className="thumb" src={c.checkin.photo} alt="" />}
              </div>
            ))}
          </div>
          <p className="muted small">댓글을 누르면 그 사진으로 가요.</p>
        </Modal>
      )}

      <section className="card me stack">
        {me.active.length === 0 ? (
          <>
            <h3>아직 미션이 없어요</h3>
            <button className="btn primary" onClick={goMission}>내 미션 정하기</button>
          </>
        ) : (
          <>
            <div className="me-head">
              <span className={`badge ${DAY_BADGE[me.today.status][0]}`}>
                {me.today.status === 'done'
                  ? '오늘 완료 ✅'
                  : isHoliday
                    ? '🏖 오늘은 휴일'
                    : `${me.today.doneCount} / ${me.today.required.length} 완료`}
              </span>
              <span className="muted small">🔥 {me.streak}일 연속</span>
            </div>

            {isHoliday ? (
              <div className="holiday-box">
                <div>오늘은 쉬는 날이에요. 놓친 날로 치지 않고, 연속 기록도 이어져요.</div>
                <button className="btn" disabled={holiday.busy} onClick={cancelHoliday}>휴일 취소하고 인증하기</button>
              </div>
            ) : (
              <>
                {me.today.status !== 'done' && <div className="muted small">미션을 전부 해야 오늘 완료예요. 자정 전에 인증해 주세요.</div>}
                {me.active.map((m) => (
                  <MissionCheckRow
                    key={m.id}
                    mission={m}
                    checkin={me.todayCheckins[m.id]}
                    social={social[me.todayCheckins[m.id]?.id]}
                    onEditPhoto={(p) => setEditingPhoto({ checkin: me.todayCheckins[m.id], photo: p })}
                    onMemoSaved={reload}
                    onCheck={(step) => setChecking({ mission: m, step })}
                    onView={() => setViewing({ checkin: me.todayCheckins[m.id], title: `${me.user.nickname} · ${m.topic}` })}
                  />
                ))}
              </>
            )}

            {!isHoliday && (
              canUseHoliday ? (
                <button className="btn holiday-btn" disabled={holiday.busy} onClick={useHoliday}>
                  🏖 오늘 휴일 쓰기 <span className="holiday-left">이번 주 1번 남음</span>
                </button>
              ) : (
                <div className="holiday-off">
                  🏖 {me.holidayThisWeek ? '이번 주(월~일) 휴일은 이미 썼어요. 다음 주 월요일부터 다시 쓸 수 있어요' : '오늘은 인증을 해서 휴일을 쓸 수 없어요'}
                </div>
              )
            )}
            {holiday.error && <div className="error">{holiday.error}</div>}
            <WeekDots member={me} />
          </>
        )}
      </section>

      <section className="card">
        <h3>친구들</h3>
        {others.length === 0 && (
          <p className="muted">아직 아무도 없어요. 설정 탭의 초대코드 <b>{group.inviteCode}</b>를 공유해 보세요.</p>
        )}
        {others.length > 0 && <p className="muted small hint-line">친구를 누르면 그 친구의 달력을 볼 수 있어요</p>}
        {others.map((b) => {
          const st = b.today.status;
          const doneToday = Object.values(b.todayCheckins).filter((c) => checkinState(c) === 'done');
          const runningC = Object.values(b.todayCheckins).find((c) => checkinState(c) === 'progress');
          const running = !!runningC;
          return (
            <div key={b.user.id} className="member" onClick={() => setFriend(b)}>
              <Avatar name={b.user.nickname} />
              <div className="member-info">
                <div className="name">
                  {b.user.nickname}{b.user.id === group.ownerId && <OwnerBadge />} {b.streak > 0 && <span className="streak">🔥{b.streak}</span>}
                </div>
                <div className="muted small">{b.active.length ? b.active.map((m) => m.topic).join(' · ') : '미션을 아직 안 정했어요'}</div>
                {runningC && (
                  <div className="running-line">
                    {missionTitle(b, runningC.missionId)} · {runningText(runningC)}
                    {runningC.memo && <span className="running-memo"> · 📝 {runningC.memo}</span>}
                  </div>
                )}
                <WeekDots member={b} />
              </div>
              <div className="member-side">
                {st === 'holiday' ? (
                  <span className="badge holiday">🏖 휴일</span>
                ) : st === 'done' ? (
                  <span className="badge ok">완료</span>
                ) : st === 'pending' ? (
                  <span className={`badge ${running ? 'run' : 'wait'}`}>{running ? '🏃 ' : ''}{b.today.doneCount}/{b.today.required.length}</span>
                ) : (
                  <span className="badge miss">-</span>
                )}
                {doneToday.length > 0 && (
                  <div className="mini-thumbs" onClick={(e) => { e.stopPropagation(); setViewing({ checkin: doneToday[0], title: `${b.user.nickname} · ${missionTitle(b, doneToday[0].missionId)}` }); }}>
                    {doneToday.slice(0, 3).map((c) => <img key={c.id} src={c.photo} alt="" />)}
                  </div>
                )}
                <SocialBadge count={sumSocial(b)} />
              </div>
            </div>
          );
        })}
      </section>

      {friend && <FriendCalendarModal group={group} board={board} reload={reload} member={friend} onClose={() => setFriend(null)} />}

      {editingPhoto && (
        <MultiPhotoEditModal
          user={user}
          checkin={editingPhoto.checkin}
          photo={editingPhoto.photo}
          onClose={() => setEditingPhoto(null)}
          onDone={() => { setEditingPhoto(null); reload(); }}
        />
      )}
      {checking && (
        <CheckInModal
          user={user}
          mission={checking.mission}
          step={checking.step}
          checkin={me.todayCheckins[checking.mission.id]}
          onClose={() => setChecking(null)}
          onDone={() => { setChecking(null); reload(); }}
        />
      )}
      {viewing && (
        <PhotoViewer checkin={viewing.checkin} title={viewing.title} sub={viewing.checkin.memo} onClose={() => { setViewing(null); setSocialVer((v) => v + 1); }} />
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// 한 사람의 달력 + 기록 목록 (기록 탭, 친구 달력 창)
// ---------------------------------------------------------------------
function MemberCalendar({ group, board, reload, member, showList = false }) {
  const [checkins, setCheckins] = useState(null);
  const [month, setMonth] = useState(monthKST());
  const [dayOpen, setDayOpen] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [socialVer, setSocialVer] = useState(0);
  const [page, setPage] = useState(0); // 기록 목록 페이지 (10일씩)

  useEffect(() => {
    api.memberCheckins(group.id, member.user.id).then(setCheckins).catch(() => setCheckins([]));
  }, [group.id, member.user.id]);
  const social = useSocialCounts(showList ? (checkins || []).map((c) => c.id) : [], socialVer);

  const byDate = useMemo(() => {
    const map = {};
    for (const c of checkins || []) (map[c.checkDate] ||= []).push(c);
    return map;
  }, [checkins]);

  if (!member.missions.length) return <section className="card"><p className="muted">미션을 정하면 기록이 생겨요.</p></section>;
  if (!checkins) return <section className="card"><p className="muted">불러오는 중…</p></section>;

  const today = todayKST();
  const firstStart = member.missions.map(missionStart).sort()[0];
  const [y, m] = month.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthDays = Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const cells = [...Array(firstDow).fill(null), ...monthDays];
  const statuses = Object.fromEntries(monthDays.map((d) => [d, member.day(d).status]));
  const counted = monthDays.filter((d) => ['done', 'missed', 'partial', 'pending', 'rejected'].includes(statuses[d]));
  const monthDone = counted.filter((d) => statuses[d] === 'done').length;
  const monthMissed = counted.filter((d) => ['missed', 'partial', 'rejected'].includes(statuses[d])).length;
  const monthHoliday = monthDays.filter((d) => statuses[d] === 'holiday').length;
  const shift = (n) => setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));
  const dates = Object.keys(byDate).sort().reverse();
  const pages = Math.max(1, Math.ceil(dates.length / PAGE_SIZE));
  const curPage = Math.min(page, pages - 1);
  const pageDates = dates.slice(curPage * PAGE_SIZE, curPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <>
      <section className="stats">
        <div><b>🔥 {member.streak}</b><span>연속</span></div>
        <div><b>{monthDone}<small>/{counted.length}</small></b><span>{m}월 달성</span></div>
        <div><b>{monthMissed}</b><span>{m}월 놓친 날{monthHoliday > 0 ? ` · 휴일 ${monthHoliday}` : ''}</span></div>
      </section>

      <section className="card">
        <div className="cal-head">
          <button className="link" onClick={() => shift(-1)} disabled={month <= firstStart.slice(0, 7)}>‹</button>
          <h3>{y}년 {m}월</h3>
          <button className="link" onClick={() => shift(1)} disabled={month >= monthKST()}>›</button>
        </div>
        <div className="cal">
          {DOW.map((d) => <div key={d} className="dow">{d}</div>)}
          {cells.map((d, i) => {
            if (!d) return <div key={`e${i}`} />;
            let st = statuses[d];
            const list = byDate[d] || [];
            if (st === 'pending' && list.some((c) => checkinState(c) === 'progress')) st = 'progress';
            const photo = list.find((c) => c.photo)?.photo || list.find((c) => c.startPhoto)?.startPhoto || list.find((c) => c.photos?.length)?.photos[0].photo;
            const bg = ['done', 'partial', 'progress'].includes(st) || (st === 'pending' && photo) ? photo : null;
            return (
              <div
                key={d}
                className={`day ${st} ${d === today ? 'today' : ''}`}
                style={bg ? { backgroundImage: `url(${bg})` } : undefined}
                onClick={() => st !== 'none' && setDayOpen(d)}
              >
                <span>{Number(d.slice(8))}</span>
                {st === 'done' && <i className="mark">✓</i>}
                {st === 'missed' && <i className="mark">✕</i>}
                {st === 'partial' && <i className="mark">△</i>}
                {st === 'holiday' && <i className="mark">🏖</i>}
                {st === 'rejected' && <i className="mark">🚫</i>}
                {st === 'progress' && <i className="mark">🏃</i>}
              </div>
            );
          })}
        </div>
        <div className="legend">
          <span><i className="dot done" /> 전부 완료</span>
          <span><i className="dot partial" /> 일부만</span>
          <span><i className="dot missed" /> 놓침</span>
          <span><i className="dot holiday" /> 휴일</span>
        </div>
        <p className="muted small">날짜를 누르면 그날 미션별 인증을 볼 수 있어요.</p>
      </section>

      {showList && (
        <section className="card">
          <div className="day-head">
            <h3>기록 {dates.length}일</h3>
            {pages > 1 && <span className="muted small">{curPage + 1} / {pages} 페이지</span>}
          </div>
          {dates.length === 0 && <p className="muted">아직 인증한 기록이 없어요.</p>}
          {pageDates.map((d) => {
            const [, cm, cd] = d.split('-').map(Number);
            const st = member.day(d).status;
            return (
              <div key={d} className="record-day">
                <div className="record-date">
                  <b>{cm}.{cd}</b>
                  <span>{dowOf(d)}</span>
                  <span className={`badge ${DAY_BADGE[st][0]}`}>{DAY_BADGE[st][1]}</span>
                </div>
                <div className="record-items">
                  {byDate[d].map((c) => (
                    <div key={c.id} className="record-item clickable" onClick={() => setViewing({ checkin: c, title: `${missionTitle(member, c.missionId)} · ${cm}.${cd}` })}>
                      <PhotoPair c={c} />
                      <div className="member-info">
                        <div className="small"><b>{missionTitle(member, c.missionId)}</b></div>
                        {checkinState(c) === 'progress' && (
                          <span className={`badge ${d === today ? 'run' : 'partial'}`}>{d === today ? runningText(c) : unfinishedText(c)}</span>
                        )}
                        {durationText(c) && <div className="small">⏱ {durationText(c)}</div>}
                        {c.memo && <div className="memo">“{c.memo}”</div>}
                        <SocialBadge count={social[c.id]} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {pages > 1 && (
            <div className="pager">
              <button className="btn small" disabled={curPage === 0} onClick={() => setPage(curPage - 1)}>‹ 최근</button>
              <div className="pager-nums">
                {Array.from({ length: pages }, (_, i) => i)
                  .filter((i) => Math.abs(i - curPage) <= 2 || i === 0 || i === pages - 1)
                  .map((i, idx, arr) => (
                    <span key={i}>
                      {idx > 0 && i - arr[idx - 1] > 1 && <span className="muted">…</span>}
                      <button className={`pager-num ${i === curPage ? 'on' : ''}`} onClick={() => setPage(i)}>{i + 1}</button>
                    </span>
                  ))}
              </div>
              <button className="btn small" disabled={curPage === pages - 1} onClick={() => setPage(curPage + 1)}>예전 ›</button>
            </div>
          )}
        </section>
      )}

      {dayOpen && (
        <Modal onClose={() => setDayOpen(null)}>
          {(() => {
            const info = member.day(dayOpen);
            const [, dm, dd] = dayOpen.split('-').map(Number);
            return (
              <div className="stack">
                <h3>{member.user.nickname} · {dm}월 {dd}일 ({dowOf(dayOpen)})</h3>
                <span className={`badge ${DAY_BADGE[info.status][0]}`}>{DAY_BADGE[info.status][1]}</span>
                {info.status === 'holiday' && <p className="muted">이날은 휴일이었어요.</p>}
                {info.status !== 'holiday' &&
                  info.required.map((ms) => {
                    const c = (byDate[dayOpen] || []).find((x) => x.missionId === ms.id);
                    return (
                      <div key={ms.id} className="record-item">
                        {c ? <div className="clickable" onClick={() => setViewing({ checkin: c, title: `${ms.topic} · ${dm}.${dd}` })}><PhotoPair c={c} /></div> : <span className="badge miss">안 함</span>}
                        <div className="member-info">
                          <div className="small"><b>{ms.topic}</b></div>
                          {durationText(c) && <div className="small">⏱ {durationText(c)}</div>}
                          {c?.memo && <div className="memo">“{c.memo}”</div>}
                        </div>
                      </div>
                    );
                  })}
                {board && <DayJudge group={group} board={board} member={member} day={dayOpen} reload={reload} />}
              </div>
            );
          })()}
        </Modal>
      )}
      {viewing && <PhotoViewer checkin={viewing.checkin} title={viewing.title} sub={viewing.checkin.memo} onClose={() => { setViewing(null); setSocialVer((v) => v + 1); }} />}
    </>
  );
}

function FriendCalendarModal({ group, board, reload, member, onClose }) {
  return (
    <Modal onClose={onClose}>
      <div className="friend-head">
        <Avatar name={member.user.nickname} />
        <div>
          <h3>{member.user.nickname}</h3>
          <div className="muted small">{member.active.length ? member.active.map((m) => m.topic).join(' · ') : '미션을 아직 안 정했어요'}</div>
        </div>
      </div>
      <div className="stack friend-cal">
        <MemberCalendar group={group} board={board} reload={reload} member={member} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// 그룹 달력 — 날짜를 고르면 그날 모두의 인증을 본다
// ---------------------------------------------------------------------
function GroupTab({ group, board, reload, onPickPerson }) {
  const today = todayKST();
  const [month, setMonth] = useState(monthKST());
  const [selected, setSelected] = useState(today);
  const [dayCheckins, setDayCheckins] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [socialVer, setSocialVer] = useState(0);

  useEffect(() => {
    setDayCheckins(null);
    api.groupDay(group.id, selected).then(setDayCheckins).catch(() => setDayCheckins([]));
  }, [group.id, selected]);
  const social = useSocialCounts((dayCheckins || []).map((c) => c.id), socialVer);

  const [y, m] = month.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(firstDow).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const shift = (n) => setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));

  // 그날 미션을 하던 사람(휴일 제외) 중 전부 완료한 사람 수
  const summary = (d) => {
    const sts = board.map((b) => b.day(d).status);
    const playing = sts.filter((s) => ['done', 'pending', 'partial', 'missed', 'rejected'].includes(s));
    return { total: playing.length, done: sts.filter((s) => s === 'done').length, holiday: sts.filter((s) => s === 'holiday').length };
  };

  const shown = board.filter((b) => b.day(selected).status !== 'none');
  const sel = summary(selected);
  const [, sm, sd] = selected.split('-').map(Number);

  return (
    <>
      <section className="card">
        <div className="cal-head">
          <button className="link" onClick={() => shift(-1)}>‹</button>
          <h3>{y}년 {m}월 · 모두의 기록</h3>
          <button className="link" onClick={() => shift(1)} disabled={month >= monthKST()}>›</button>
        </div>
        <div className="cal">
          {DOW.map((d) => <div key={d} className="dow">{d}</div>)}
          {cells.map((d, i) => {
            if (!d) return <div key={`e${i}`} />;
            const s = summary(d);
            const future = d > today;
            const rate = s.total ? s.done / s.total : 0;
            return (
              <button
                key={d}
                className={`gday ${d === selected ? 'selected' : ''} ${d === today ? 'today' : ''} ${future || !s.total ? 'empty' : ''}`}
                style={!future && s.total ? { '--rate': rate } : undefined}
                disabled={future}
                onClick={() => setSelected(d)}
              >
                <span className="num">{Number(d.slice(8))}</span>
                {!future && s.total > 0 && <span className="cnt">{s.done}/{s.total}</span>}
              </button>
            );
          })}
        </div>
        <p className="muted small">색이 진할수록 많이 완료한 날이에요. 미션을 전부 해야 완료로 쳐요.</p>
      </section>

      <section className="card">
        <div className="day-head">
          <h3>{sm}월 {sd}일 ({dowOf(selected)}){selected === today && ' · 오늘'}</h3>
          {sel.total > 0 && <span className="badge ok">{sel.done}/{sel.total}명 완료{sel.holiday ? ` · 휴일 ${sel.holiday}` : ''}</span>}
        </div>
        {dayCheckins === null && <p className="muted">불러오는 중…</p>}
        {dayCheckins && shown.length === 0 && <p className="muted">이날은 미션을 하던 사람이 없어요.</p>}
        {dayCheckins &&
          shown.map((b) => {
            const info = b.day(selected);
            const mine = dayCheckins.filter((c) => c.userId === b.user.id);
            return (
              <div key={b.user.id} className="day-person">
                <div className="day-person-head clickable" onClick={() => onPickPerson?.(b.user.id)}>
                  <Avatar name={b.user.nickname} />
                  <div className="member-info">
                    <div className="name">{b.user.nickname}{b.user.id === group.ownerId && <OwnerBadge />}</div>
                    <div className="muted small">{info.required.length}개 중 {info.doneCount}개 완료</div>
                  </div>
                  <span className={`badge ${DAY_BADGE[info.status][0]}`}>{DAY_BADGE[info.status][1]}</span>
                </div>
                {info.status !== 'holiday' && (
                  <div className="record-items">
                    {info.required.map((ms) => {
                      const c = mine.find((x) => x.missionId === ms.id);
                      return (
                        <div key={ms.id} className="record-item">
                          {c ? (
                            <div className="clickable" onClick={() => setViewing({ checkin: c, title: `${b.user.nickname} · ${ms.topic}` })}>
                              <PhotoPair c={c} />
                            </div>
                          ) : (
                            <span className="badge miss">{selected === today ? '아직' : '안 함'}</span>
                          )}
                          <div className="member-info">
                            <div className="small"><b>{ms.topic}</b></div>
                            {checkinState(c) === 'progress' && <span className={`badge ${selected === today ? 'run' : 'partial'}`}>{selected === today ? runningText(c) : unfinishedText(c)}</span>}
                            {durationText(c) && <div className="small">⏱ {durationText(c)}</div>}
                            {c?.memo && <div className="memo">“{c.memo}”</div>}
                            {c && <SocialBadge count={social[c.id]} />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <DayJudge group={group} board={board} member={b} day={selected} reload={reload} />
              </div>
            );
          })}
      </section>

      {viewing && <PhotoViewer checkin={viewing.checkin} title={viewing.title} sub={viewing.checkin.memo} onClose={() => { setViewing(null); setSocialVer((v) => v + 1); }} />}
    </>
  );
}

// ---------------------------------------------------------------------
// 탭 2: 기록 — 모두 / 나 / 팀원을 골라서 그룹 달력 또는 그 사람의 달력·기록 목록을 본다
// ---------------------------------------------------------------------
function RecordsTab({ user, group, board, reload }) {
  const [who, setWho] = useState('all');
  const others = board.filter((b) => b.user.id !== user.id);
  const people = [board.find((b) => b.user.id === user.id), ...others].filter(Boolean);
  const picked = who === 'all' ? null : board.find((b) => b.user.id === who);

  return (
    <>
      <div className="chips who-chips">
        <button className={`chip ${who === 'all' ? 'on' : ''}`} onClick={() => setWho('all')}>👥 모두</button>
        {people.map((b) => (
          <button key={b.user.id} className={`chip ${who === b.user.id ? 'on' : ''}`} onClick={() => setWho(b.user.id)}>
            {b.user.id === user.id ? '나' : b.user.nickname}
          </button>
        ))}
      </div>

      {!picked && <GroupTab group={group} board={board} reload={reload} onPickPerson={setWho} />}
      {picked && (
        <>
          <section className="card friend-head-card">
            <Avatar name={picked.user.nickname} />
            <div className="member-info">
              <div className="name">
                {picked.user.nickname}{picked.user.id === group.ownerId && <OwnerBadge />}
                {picked.user.id === user.id && <span className="muted small"> (나)</span>}
              </div>
              <div className="muted small">
                {picked.active.length
                  ? picked.active.map((ms) => `${ms.topic} (${PHOTO_MODE_LABEL[ms.photoMode || 'single']})`).join(' · ')
                  : '미션을 아직 안 정했어요'}
              </div>
            </div>
          </section>
          <MemberCalendar key={picked.user.id} group={group} board={board} reload={reload} member={picked} showList />
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// 탭: 벌칙 (벌칙 목록 + 룰렛 + 결과 기록)
// ---------------------------------------------------------------------
const WHEEL_COLORS = ['#F5C4B3', '#CECBF6', '#9FE1CB', '#FAC775', '#B5D4F4', '#F4C0D1', '#C0DD97', '#D3D1C7'];
const SPIN_MS = 3400;
const MODE_LABEL = { weighted: '놓친 만큼 칸 차지', most: '가장 많이 놓친 사람만' };

/** 칸 크기가 weight 에 비례하는 룰렛 원판. rotation 만큼 시계 방향으로 돌아 있다 */
function Wheel({ items, rotation, spinning }) {
  const total = items.reduce((s, it) => s + it.weight, 0) || 1;
  const cx = 110, cy = 110, r = 100;
  const pt = (deg, rad = r) => {
    const a = (deg * Math.PI) / 180;
    return [cx + rad * Math.sin(a), cy - rad * Math.cos(a)];
  };
  let acc = 0;
  return (
    <div className="wheel-wrap">
      <div className="wheel-pointer" />
      <svg
        viewBox="0 0 220 220"
        className="wheel"
        style={{ transform: `rotate(${rotation}deg)`, transition: spinning ? `transform ${SPIN_MS}ms cubic-bezier(.15,.7,.2,1)` : 'none' }}
      >
        {items.length === 0 && <circle cx={cx} cy={cy} r={r} fill="#f1f0f6" />}
        {items.map((it, i) => {
          const a0 = (acc / total) * 360;
          acc += it.weight;
          const a1 = (acc / total) * 360;
          const mid = (a0 + a1) / 2;
          const [lx, ly] = pt(mid, r * 0.62);
          const color = WHEEL_COLORS[i % WHEEL_COLORS.length];
          const chars = [...it.label]; // 이모지를 한 글자로 센다
          const label = chars.length > 8 ? `${chars.slice(0, 7).join('')}…` : it.label;
          return (
            <g key={i}>
              {items.length === 1 ? (
                <circle cx={cx} cy={cy} r={r} fill={color} />
              ) : (
                <path
                  d={`M${cx} ${cy} L${pt(a0).join(' ')} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${pt(a1).join(' ')} Z`}
                  fill={color}
                  stroke="#fff"
                  strokeWidth="2"
                />
              )}
              <text x={lx} y={ly} textAnchor="middle" dominantBaseline="middle" transform={`rotate(${mid} ${lx} ${ly})`} className="wheel-label">
                {label}
              </text>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r="14" fill="#fff" stroke="#e0def0" />
      </svg>
    </div>
  );
}

/** index 번째 칸이 위쪽 화살표에 오도록 하는 다음 회전 각도 */
function rotationFor(items, index, current) {
  const total = items.reduce((s, it) => s + it.weight, 0) || 1;
  const before = items.slice(0, index).reduce((s, it) => s + it.weight, 0);
  const size = (items[index].weight / total) * 360;
  const target = (before / total) * 360 + size * (0.25 + Math.random() * 0.5); // 칸 안쪽 아무 곳
  const base = current - (current % 360) + 360 * 6;
  return base + (360 - target);
}

function PenaltyTab({ user, group }) {
  const isOwner = group.ownerId === user.id;
  const yesterday = addDays(todayKST(), -1);
  const [penalties, setPenalties] = useState([]);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState(addDays(yesterday, -6));
  const [end, setEnd] = useState(yesterday);
  const [mode, setMode] = useState('weighted');
  const [counts, setCounts] = useState(null);
  const [history, setHistory] = useState([]);
  const [phase, setPhase] = useState('idle'); // idle → person → penalty → done
  const [result, setResult] = useState(null);
  const [personRot, setPersonRot] = useState(0);
  const [penaltyRot, setPenaltyRot] = useState(0);
  const list = useAsync();
  const spin = useAsync();

  const loadPenalties = useCallback(() => api.penalties(group.id).then(setPenalties), [group.id]);
  const loadHistory = useCallback(() => api.rouletteHistory(group.id).then(setHistory), [group.id]);
  useEffect(() => { loadPenalties(); loadHistory(); }, [loadPenalties, loadHistory]);
  useEffect(() => {
    setCounts(null);
    api.missedCounts(group.id, start, end).then(setCounts).catch((e) => { setCounts([]); spin.setError(e.message); });
  }, [group.id, start, end]); // eslint-disable-line react-hooks/exhaustive-deps

  const max = Math.max(0, ...(counts || []).map((c) => c.missed));
  const personItems = (counts || [])
    .filter((c) => c.missed > 0 && (mode !== 'most' || c.missed === max))
    .map((c) => ({ id: c.userId, label: c.name, weight: mode === 'most' ? 1 : c.missed, missed: c.missed }));
  const totalWeight = personItems.reduce((s, it) => s + it.weight, 0);
  const penaltyItems = penalties.map((p) => ({ id: p.id, label: p.title, weight: 1 }));
  const spinning = phase === 'person' || phase === 'penalty';

  const add = (e) => {
    e.preventDefault();
    list.go(async () => { await api.addPenalty(user.id, group.id, title); setTitle(''); await loadPenalties(); });
  };
  const remove = (p) =>
    list.go(async () => {
      if (!confirm(`'${p.title}' 벌칙을 지울까요?`)) return;
      await api.deletePenalty(user.id, p.id);
      await loadPenalties();
    });

  const run = () =>
    spin.go(async () => {
      setResult(null);
      const res = await api.spinRoulette(user.id, group.id, start, end, mode);
      setResult(res);
      if (!res.loserId) { setPhase('done'); loadHistory(); return; } // 모두 성공
      // 서버가 뽑은 사람이 걸리도록 원판을 돌린다
      const pIdx = Math.max(0, personItems.findIndex((it) => it.id === res.loserId));
      setPhase('person');
      setPersonRot((cur) => rotationFor(personItems, pIdx, cur));
      await new Promise((r) => setTimeout(r, SPIN_MS + 400));
      const qIdx = Math.max(0, penaltyItems.findIndex((it) => it.label === res.penaltyTitle));
      setPhase('penalty');
      setPenaltyRot((cur) => rotationFor(penaltyItems, qIdx, cur));
      await new Promise((r) => setTimeout(r, SPIN_MS + 400));
      setPhase('done');
      loadHistory();
    });

  const fmt = (d) => { const [, mm, dd] = d.split('-').map(Number); return `${mm}.${dd}`; };

  return (
    <>
      <section className="card stack">
        <h3>🎰 벌칙 룰렛</h3>
        <div className="period">
          <label>
            <span className="field-label">시작</span>
            <input type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)} disabled={spinning} />
          </label>
          <span className="muted">~</span>
          <label>
            <span className="field-label">끝</span>
            <input type="date" value={end} min={start} max={todayKST()} onChange={(e) => setEnd(e.target.value)} disabled={spinning} />
          </label>
        </div>
        <p className="muted small">오늘은 아직 안 끝나서 빼고, 어제까지 놓친 날을 세요.</p>

        <div className="mode-pick">
          {['weighted', 'most'].map((m) => (
            <button key={m} type="button" className={`mode ${mode === m ? 'on' : ''}`} disabled={spinning} onClick={() => setMode(m)}>
              <b>{MODE_LABEL[m]}</b>
              <span>{m === 'weighted' ? '놓친 사람 모두 후보. 많이 놓칠수록 칸이 커져요' : '가장 많이 놓친 사람만 후보 (동점이면 같은 확률)'}</span>
            </button>
          ))}
        </div>

        <div>
          <h4>이 기간 놓친 횟수</h4>
          {!counts && <p className="muted small">계산 중…</p>}
          {counts && counts.length === 0 && <p className="muted small">미션을 정한 멤버가 없어요.</p>}
          {counts?.map((c) => {
            const item = personItems.find((it) => it.id === c.userId);
            return (
              <div key={c.userId} className={`count-row ${item ? '' : 'out'}`}>
                <span className="count-name">{c.name}</span>
                <div className="count-bar"><div style={{ width: `${max ? (c.missed / max) * 100 : 0}%` }} /></div>
                <span className="count-num">{c.missed}번</span>
                <span className="count-pct">{item ? `${Math.round((item.weight / totalWeight) * 100)}%` : '-'}</span>
              </div>
            );
          })}
        </div>

        {counts && personItems.length === 0 ? (
          <div className="all-success">🎉 이 기간에는 모두 성공했어요!</div>
        ) : (
          <div className="wheels">
            <div>
              <div className="wheel-title">① 걸릴 사람</div>
              <Wheel items={personItems} rotation={personRot} spinning={phase === 'person'} />
            </div>
            <div>
              <div className="wheel-title">② 벌칙</div>
              <Wheel items={penaltyItems} rotation={penaltyRot} spinning={phase === 'penalty'} />
            </div>
          </div>
        )}

        {phase === 'done' && result && (
          <div className={`roulette-result ${result.loserId ? '' : 'success'}`}>
            {result.loserId ? (
              <>
                <div className="big">🎯 {result.loserName}</div>
                <div className="big">{result.penaltyTitle}</div>
              </>
            ) : (
              <div className="big">🎉 모두 성공!</div>
            )}
            <div className="muted small">{fmt(result.periodStart)} ~ {fmt(result.periodEnd)} · {MODE_LABEL[result.mode]}</div>
          </div>
        )}

        {isOwner ? (
          <button className="btn primary big" disabled={spin.busy || spinning || !counts} onClick={run}>
            {spinning ? '돌리는 중…' : counts && personItems.length === 0 ? '모두 성공으로 기록하기' : '룰렛 돌리기'}
          </button>
        ) : (
          <div className="notice">룰렛은 <b>방장</b>만 돌릴 수 있어요. 결과는 아래 기록에 남아요.</div>
        )}
        {spin.error && <div className="error">{spin.error}</div>}
      </section>

      <section className="card stack">
        <h3>벌칙 목록 {penalties.length}개</h3>
        <p className="muted small">멤버 누구나 추가하고 지울 수 있어요.</p>
        {penalties.map((p) => (
          <div key={p.id} className="penalty-row">
            <span>{p.title}</span>
            <button className="link small" disabled={list.busy || spinning} onClick={() => remove(p)} aria-label="벌칙 지우기">✕</button>
          </div>
        ))}
        <form onSubmit={add} className="penalty-add">
          <input placeholder="예) ☕ 커피 사기" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={30} />
          <button className="btn" disabled={list.busy || !title.trim()}>추가</button>
        </form>
        {list.error && <div className="error">{list.error}</div>}
      </section>

      <section className="card">
        <h3>지난 결과</h3>
        {history.length === 0 && <p className="muted">아직 돌린 적이 없어요.</p>}
        {history.map((h) => (
          <div key={h.id} className="history-row">
            <div>
              <div className="name">{h.loserId || h.loserName ? `${h.loserName} · ${h.penaltyTitle}` : '🎉 모두 성공'}</div>
              <div className="muted small">{fmt(h.periodStart)} ~ {fmt(h.periodEnd)} · {MODE_LABEL[h.mode]}</div>
            </div>
            <span className="muted small">{h.createdAt.slice(5, 10).replace('-', '.')}</span>
          </div>
        ))}
      </section>
    </>
  );
}

// ---------------------------------------------------------------------
// 탭: 내 미션 (최대 3개, 미션마다 한 달에 한 번 변경, 지워도 기록은 남음)
// ---------------------------------------------------------------------
const PHOTO_MODE_LABEL = { single: '📷 사진 1장', start_end: '🏃 시작·끝 2장', multi: '🍽 여러 장' };
const MAX_MULTI_PHOTOS = 4;
const MAX_MISSIONS = 3;

function ModePick({ mode, setMode, disabled }) {
  return (
    <div className="mode-pick">
      <button type="button" className={`mode ${mode === 'single' ? 'on' : ''}`} disabled={disabled} onClick={() => setMode('single')}>
        <b>📷 사진 1장</b>
        <span>한 번 찍으면 완료. 물 마시기 등</span>
      </button>
      <button type="button" className={`mode ${mode === 'start_end' ? 'on' : ''}`} disabled={disabled} onClick={() => setMode('start_end')}>
        <b>🏃 시작·끝 2장</b>
        <span>시작할 때 1장, 끝날 때 1장. 운동, 공부 등 (최소 10분)</span>
      </button>
      <button type="button" className={`mode ${mode === 'multi' ? 'on' : ''}`} disabled={disabled} onClick={() => setMode('multi')}>
        <b>🍽 여러 장</b>
        <span>하루 최대 {MAX_MULTI_PHOTOS}장, 사진마다 메모. 식단처럼 횟수가 그때그때 다를 때</span>
      </button>
    </div>
  );
}

/** 여러 장 인증의 완료 기준: 최소 몇 장 */
function MinPhotosPick({ value, onChange, disabled }) {
  return (
    <div className="min-photos">
      <span className="field-label">완료 기준</span>
      <div className="chips">
        {Array.from({ length: MAX_MULTI_PHOTOS }, (_, i) => i + 1).map((n) => (
          <button key={n} type="button" className={`chip ${value === n ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(n)}>
            {n}장 이상
          </button>
        ))}
      </div>
    </div>
  );
}

/** 미션 하나 고치기 / 지우기 */
function MissionEditor({ user, mission, index, reload }) {
  const [topic, setTopic] = useState(mission.topic);
  const [mode, setMode] = useState(mission.photoMode || 'single');
  const [saved, setSaved] = useState('');
  const { busy, error, go } = useAsync();
  const status = topicChangeStatus(mission);
  const locked = !status.canChange; // 주제만 잠긴다. 인증 방식은 언제든지
  const topicChanged = topic.trim() !== mission.topic;

  useEffect(() => {
    setTopic(mission.topic);
    setMode(mission.photoMode || 'single');
  }, [mission]);

  // 주제 바꾸기: 미션마다 한 달에 한 번
  const saveTopic = () =>
    go(async () => {
      if (!confirm('주제를 바꾸면 이번 달에는 이 미션의 주제를 다시 바꿀 수 없어요. 바꿀까요?')) return;
      await api.updateMission(user.id, mission.id, topic, mission.photoMode || 'single');
      setSaved('주제를 바꿨어요');
      reload();
    });

  // 인증 방식 바꾸기: 누르면 바로 저장 (횟수 제한 없음)
  const changeMode = (next) =>
    go(async () => {
      if (next === (mission.photoMode || 'single')) return;
      setMode(next);
      try {
        await api.updateMission(user.id, mission.id, mission.topic, next);
        setSaved(`인증 방식을 ${PHOTO_MODE_LABEL[next]}(으)로 바꿨어요`);
        reload();
      } catch (e) {
        setMode(mission.photoMode || 'single');
        throw e;
      }
    });

  // 여러 장 인증의 최소 장수: 누르면 바로 저장
  const changeMin = (n) =>
    go(async () => {
      await api.updateMission(user.id, mission.id, mission.topic, mission.photoMode, n);
      setSaved(`완료 기준을 ${n}장 이상으로 바꿨어요`);
      reload();
    });

  const remove = () =>
    go(async () => {
      if (!confirm(`'${mission.topic}' 미션을 지울까요?\n지난 인증 기록은 그대로 남고, 오늘부터는 이 미션을 하지 않아도 돼요.`)) return;
      await api.deleteMission(user.id, mission.id);
      reload();
    });

  return (
    <section className="card stack">
      <div className="mission-edit-head">
        <h3>미션 {index + 1}</h3>
        <button className="link small danger-link" disabled={busy} onClick={remove}>지우기</button>
      </div>
      <label className="field-label">주제 <span className="muted">(한 달에 한 번 변경)</span></label>
      <input value={topic} onChange={(e) => { setTopic(e.target.value); setSaved(''); }} maxLength={50} disabled={locked} />
      {topicChanged && !locked && (
        <button className="btn primary" disabled={busy || !topic.trim()} onClick={saveTopic}>주제 바꾸기</button>
      )}
      {locked && <div className="notice">🔒 이번 달에 이 미션의 주제를 이미 바꿨어요. <b>{status.nextAvailable}</b>부터 다시 바꿀 수 있어요.</div>}
      <label className="field-label">인증 방식 <span className="muted">(언제든지 변경, 누르면 바로 저장)</span></label>
      <ModePick mode={mode} setMode={changeMode} disabled={busy} />
      {mission.photoMode === 'multi' && (
        <MinPhotosPick value={mission.minPhotos || 1} onChange={changeMin} disabled={busy} />
      )}
      {saved && <div className="success">{saved}</div>}
      {error && <div className="error">{error}</div>}
      {mission.history?.length > 0 && (
        <div className="muted small">
          지난 주제: {mission.history.map((h) => h.topic).join(' → ')}
        </div>
      )}
      <div className="muted small">시작한 날: {missionStart(mission).replaceAll('-', '. ')}</div>
    </section>
  );
}

function MissionTab({ user, group, member, reload }) {
  const [topic, setTopic] = useState('');
  const [mode, setMode] = useState('single');
  const [minPhotos, setMinPhotos] = useState(1);
  const [done, setDone] = useState('');
  const { busy, error, go } = useAsync();
  const active = member.active;
  const deleted = member.missions.filter((m) => m.deletedAt);

  const add = (e) => {
    e.preventDefault();
    go(async () => {
      await api.addMission(user.id, group.id, topic, mode, mode === 'multi' ? minPhotos : 1);
      setTopic('');
      setMode('single');
      setMinPhotos(1);
      setDone(active.length === 0 ? '미션을 정했어요! 오늘 탭에서 인증해 보세요' : '미션을 추가했어요. 오늘부터 집계돼요');
      reload();
    });
  };

  return (
    <>
      {active.map((m, i) => (
        <MissionEditor key={m.id} user={user} mission={m} index={i} reload={reload} />
      ))}

      {active.length < MAX_MISSIONS ? (
        <section className="card stack">
          <h3>{active.length === 0 ? '미션 정하기' : `미션 추가 (${active.length}/${MAX_MISSIONS})`}</h3>
          <form onSubmit={add} className="stack">
            <input placeholder="예) 물 2L 마시기, 헬스장 가기" value={topic} onChange={(e) => { setTopic(e.target.value); setDone(''); }} maxLength={50} />
            <ModePick mode={mode} setMode={setMode} />
            {mode === 'multi' && <MinPhotosPick value={minPhotos} onChange={setMinPhotos} />}
            <button className="btn primary" disabled={busy || !topic.trim()}>{active.length === 0 ? '이걸로 시작하기' : '미션 추가하기'}</button>
          </form>
          {active.length > 0 && <p className="muted small">미션을 추가하면 오늘부터 그 미션도 해야 하루 완료예요.</p>}
          {done && <div className="success">{done}</div>}
          {error && <div className="error">{error}</div>}
        </section>
      ) : (
        <section className="card"><p className="muted small">미션은 최대 {MAX_MISSIONS}개까지 만들 수 있어요. 새 미션을 넣으려면 하나를 지워 주세요.</p></section>
      )}

      {deleted.length > 0 && (
        <section className="card">
          <h3>지운 미션</h3>
          {deleted.map((m) => (
            <div key={m.id} className="muted small">
              · {m.topic} ({missionStart(m).slice(5).replace('-', '.')} ~ {missionEnd(m).slice(5).replace('-', '.')}) · 기록은 남아 있어요
            </div>
          ))}
        </section>
      )}

      <section className="card rules">
        <h4>규칙</h4>
        <div>🎯 미션은 <b>최대 {MAX_MISSIONS}개</b>, <b>전부 해야</b> 하루 완료</div>
        <div>⏰ 매일 <b>자정(한국 시간)</b>까지 인증, 사진 필수</div>
        <div>📷 사진 1장: 한 번 찍으면 완료</div>
        <div>🏃 시작·끝 2장: <b>최소 10분</b> 간격, 자정까지 끝 사진이 없으면 <b>시작만 함</b></div>
        <div>🍽 여러 장: 하루 <b>최대 4장</b>, 정해 둔 <b>완료 기준(1~4장)</b> 이상 올리면 완료</div>
        <div>✏️ 주제 변경은 <b>미션마다 한 달에 한 번</b>, 인증 방식·완료 기준은 <b>언제든지</b></div>
        <div>🗑 미션을 지워도 <b>지난 기록은 남아요</b></div>
        <div>🏖 휴일은 <b>한 주(월~일)에 한 번</b>, 당일에만 쓰고 취소 가능 (인증한 날은 못 씀)</div>
        <div>🚫 방장이 <b>무효 처리</b>한 날은 놓친 날이 돼요 (최근 7일)</div>
        <p className="muted small">자세한 내용은 설정 → 📖 사용법 · 규칙에서 볼 수 있어요.</p>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------
// 홈 화면에 앱으로 설치하는 방법 (PWA)
// ---------------------------------------------------------------------
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

function InstallGuide() {
  const [prompt, setPrompt] = useState(null);
  useEffect(() => {
    // 안드로이드 크롬은 설치 창을 직접 띄울 수 있다
    const onPrompt = (e) => { e.preventDefault(); setPrompt(e); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/i.test(ua);

  const iphone = (
    <div className="install-os" key="ios">
      <b>🍎 아이폰 (Safari)</b>
      <div className="small install-steps">
        <div>1. <b>Safari</b>로 이 사이트를 열어 주세요 (카카오톡·크롬 안에서 열었다면 Safari로 다시 열기)</div>
        <div>2. 화면 아래쪽 가운데 <b>공유 버튼(□↑)</b>을 누르세요</div>
        <div>3. 메뉴를 아래로 내려 <b>홈 화면에 추가</b>를 누르세요</div>
        <div>4. 오른쪽 위 <b>추가</b>를 누르면 홈 화면에 아이콘이 생겨요</div>
      </div>
    </div>
  );
  const galaxy = (
    <div className="install-os" key="galaxy">
      <b>🤖 갤럭시 · 안드로이드</b>
      {prompt && (
        <button className="btn primary" onClick={() => { prompt.prompt(); setPrompt(null); }}>홈 화면에 설치</button>
      )}
      <div className="small install-steps">
        <div><b>삼성 인터넷</b>: 아래쪽 <b>메뉴(☰)</b> → <b>현재 페이지 추가</b> → <b>홈 화면</b></div>
        <div><b>크롬</b>: 오른쪽 위 <b>⋮ 메뉴</b> → <b>홈 화면에 추가</b> 또는 <b>앱 설치</b></div>
        <div>카카오톡에서 링크를 열었다면, 오른쪽 아래 <b>⋮</b> → <b>다른 브라우저로 열기</b>를 먼저 눌러 주세요</div>
      </div>
    </div>
  );

  return (
    <section className="card stack">
      <h3>📱 앱으로 설치하기</h3>
      {isStandalone() && <div className="success small">지금 앱으로 쓰고 있어요 👍</div>}
      {ios ? [iphone, galaxy] : [galaxy, iphone]}
      <p className="muted small">설치하면 주소창 없이 앱처럼 열려요. 새 기능은 자동으로 반영돼요.</p>
    </section>
  );
}

// ---------------------------------------------------------------------
// 사용법 · 규칙 (설정 탭에서 들어간다)
// ---------------------------------------------------------------------
function GuideSection({ title, open = false, children }) {
  return (
    <details open={open}>
      <summary>{title}</summary>
      <div className="guide-body">{children}</div>
    </details>
  );
}

function UsageGuide({ onBack }) {
  return (
    <>
      <button className="link back-link" onClick={onBack}>‹ 설정으로</button>

      <section className="card guide">
        <h3>📖 사용법 · 규칙</h3>
        <p className="muted small">제목을 누르면 펼쳐져요.</p>

        <GuideSection title="🚀 처음 시작하기" open>
          <ol>
            <li><b>회원가입</b>: 이메일과 비밀번호로 가입하고, 메일의 확인 링크를 눌러요 (노트북에서 눌러도 돼요)</li>
            <li><b>닉네임</b>: 친구들에게 보일 이름을 정해요</li>
            <li><b>방 만들기</b>: 로그인하면 나오는 화면의 <b>새 방 만들기</b>에서 <b>✅ 미션 그룹</b>(매일 사진 인증)과 <b>🧳 여행방</b>(우리나라 어디든, 날짜 정하기) 중 하나를 골라 만들어요. 만든 사람이 <b>👑 방장</b>이에요</li>
            <li><b>참여</b>: 친구에게 받은 <b>초대코드</b>를 <b>초대코드로 참여</b> 칸에 넣어요. 미션 그룹 코드든 여행방 코드든 같은 칸에 넣으면 알아서 들어가요</li>
            <li><b>미션 정하기</b>: <b>🎯 내 미션</b> 탭에서 미션(최대 3개)과 인증 방식을 정해요</li>
            <li><b>앱 설치</b>: 설정 → 👤 개인 설정 → 앱으로 설치하기를 따라 하면 홈 화면에 아이콘이 생겨요</li>
          </ol>
        </GuideSection>

        <GuideSection title="✅ 하루 완료 기준">
          <ul>
            <li>매일 <b>한국 시간 자정</b>까지 인증해야 해요. 🏠 오늘 탭 위쪽 시계가 남은 시간이에요</li>
            <li>미션이 여러 개면 <b>전부 완료해야</b> 그날 완료예요</li>
            <li>미션 하나가 "완료"가 되는 때는 인증 방식마다 달라요
              <ul>
                <li><b>📷 사진 1장</b>: 사진 1장을 올리면 완료</li>
                <li><b>🏃 시작·끝 2장</b>: 시작 사진을 올리고 10분 이상 지나 <b>끝 사진까지</b> 올리면 완료</li>
                <li><b>🍽 여러 장</b>: 미션에 정해 둔 <b>완료 기준(1~4장) 이상</b> 올리면 완료. 예) 기준 2장이면 아침·점심 2장을 올린 순간 완료</li>
              </ul>
            </li>
            <li>자정이 지나면 날짜가 바뀌어서 어제 미션은 더 이상 인증할 수 없어요</li>
            <li>시각은 <b>서버 기준</b>이라 휴대폰 시계를 바꿔도 소용없어요</li>
          </ul>
        </GuideSection>

        <GuideSection title="📷 인증 방식 자세히">
          <ul>
            <li><b>📷 사진 1장</b>: 물 마시기, 영양제처럼 한 번이면 되는 미션. 한 줄 메모도 남길 수 있어요</li>
            <li><b>🏃 시작·끝 2장</b>: 운동, 공부처럼 시간이 걸리는 미션
              <ul>
                <li>시작 사진을 올릴 때 <b>📝 무슨 운동을 하는지 메모</b>를 남길 수 있어요 (예: 하체 · 스쿼트 5세트)</li>
                <li>진행 중에는 <b>⏱ 경과 시간 스톱워치</b>가 움직이고, 친구 목록에도 "🏃 25분째 · 📝 메모"가 보여요</li>
                <li>완료하면 <b>걸린 시간과 시작·끝 시각</b>이 남아요 (예: 1시간 12분 · 18:05 → 19:17)</li>
                <li>자정까지 끝 사진이 없으면 <b>△ 시작만 함</b>으로 남고 완료로 치지 않아요</li>
              </ul>
            </li>
            <li><b>🍽 여러 장</b>: 식단처럼 횟수가 그때그때 다른 미션
              <ul>
                <li>먹을 때마다 <b>＋ 사진 추가</b>, 하루 <b>최대 4장</b>, 사진마다 <b>메모</b> (예: 점심 · 샐러드)</li>
                <li>그날 안에는 사진을 눌러서 <b>메모를 고치거나 지울 수</b> 있어요</li>
              </ul>
            </li>
            <li>인증 방식과 완료 기준은 <b>언제든지</b> 바꿀 수 있어요 (단, 오늘 완료 전인 인증이 있으면 완료한 뒤에)</li>
            <li><b>📝 메모는 언제든지</b> 쓰고 고칠 수 있어요. 오늘 탭 미션 칸이나 사진 보기 창의 <b>✏️ 고치기</b>를 눌러요 (운동하면서 계속 덧붙여도 돼요)</li>
            <li>사진 1장·시작·끝 2장 인증의 <b>사진</b>은 올린 뒤 지우거나 바꿀 수 없어요</li>
            <li>사진 칸을 누르면 휴대폰 카메라가 바로 켜져요. 사진 속 위치(GPS) 정보는 자동으로 지워져요</li>
          </ul>
        </GuideSection>

        <GuideSection title="🎯 미션 규칙">
          <ul>
            <li>한 그룹에서 미션은 <b>최대 3개</b>까지 만들 수 있어요</li>
            <li>새로 추가한 미션은 <b>추가한 날부터</b> 집계돼요</li>
            <li>미션 <b>주제</b>는 미션마다 <b>한 달에 한 번</b>만 바꿀 수 있어요 (바꿔도 연속 기록은 이어져요)</li>
            <li>미션을 <b>지워도 지난 기록은 남아요</b>. 지운 날부터는 그 미션을 안 해도 돼요</li>
          </ul>
        </GuideSection>

        <GuideSection title="🏖 휴일">
          <ul>
            <li>한 주(<b>월요일 ~ 일요일</b>)에 <b>한 번</b>, 그날 전체를 쉬는 날로 쓸 수 있어요</li>
            <li>쓰는 법: <b>🏠 오늘</b> 탭 내 카드 아래 파란 <b>🏖 오늘 휴일 쓰기</b> 버튼</li>
            <li><b>당일에만</b> 쓸 수 있고, 지난 날짜에는 못 써요. 그날 안에는 <b>휴일 취소하고 인증하기</b>로 취소할 수 있어요</li>
            <li>그날 인증(시작 사진, 여러 장 중 한 장 포함)을 하나라도 했으면 못 써요</li>
            <li>휴일은 <b>놓친 날로 치지 않고</b>, <b>연속 기록도 이어져요</b>. 벌칙 룰렛에서도 빠져요</li>
          </ul>
        </GuideSection>

        <GuideSection title="🚫 무효 처리 · 🤔 의심">
          <ul>
            <li>거짓 인증이 의심되면, <b>📅 기록</b> 탭에서 그 사람의 그날을 열어요 (그룹 달력의 날짜, 또는 사람 달력의 날짜)</li>
            <li><b>멤버</b>: <b>🤔 의심돼요</b>를 누를 수 있어요. 다시 누르면 취소. 누가 의심했는지 모두 볼 수 있어요 (내 인증에는 못 눌러요)</li>
            <li><b>방장</b>: <b>🚫 이날 무효 처리</b>로 그 사람의 <b>그날 전체</b>를 무효로 만들 수 있어요. 사유는 적어도 되고 안 적어도 돼요</li>
            <li>무효가 된 날은 <b>놓친 날</b>이 돼요. 연속 기록이 끊기고, 벌칙 룰렛의 놓친 횟수에도 들어가요</li>
            <li>사진은 지워지지 않고, <b>누가 무효 처리했는지</b> 모두에게 보여요</li>
            <li>무효 처리된 사람은 🏠 오늘 탭 위쪽에 <b>"🚫 방장이 무효 처리했어요"</b> 안내가 떠요</li>
            <li>무효 처리·취소와 의심 표시는 <b>오늘 포함 최근 7일</b> 안의 날짜만 할 수 있어요. 휴일인 날은 무효 처리할 수 없어요</li>
            <li>이미 돌린 벌칙 룰렛 결과는 바뀌지 않아요</li>
          </ul>
        </GuideSection>

        <GuideSection title="📅 기록 보기">
          <ul>
            <li><b>📅 기록</b> 탭 위쪽에서 <b>모두 / 나 / 친구</b>를 골라요</li>
            <li><b>모두</b>: 그룹 달력. 색이 진할수록 많이 완료한 날이고, 날짜를 누르면 그날 모두의 미션별 인증이 나와요</li>
            <li><b>사람</b>: 그 사람의 달력과 날짜별 기록 목록 (<b>10일씩 페이지</b>, 아래 ‹ 최근 / 예전 › 버튼)</li>
            <li>달력 표시: <b>✓</b> 전부 완료 · <b>△</b> 일부만 · <b>✕</b> 놓침 · <b>🏖</b> 휴일 · <b>🚫</b> 무효</li>
            <li>🔥 연속 일수는 미션을 전부 완료한 날이 이어진 수예요 (휴일은 세지 않지만 끊기지도 않아요)</li>
          </ul>
        </GuideSection>

        <GuideSection title="💬 댓글 · 응원">
          <ul>
            <li>어디서든 <b>인증 사진을 누르면</b> 아래에 응원 이모지와 댓글이 있어요</li>
            <li>응원: <b>❤️ 👏 🔥 💪</b>를 눌러요. 다시 누르면 취소돼요</li>
            <li>댓글은 <b>200자</b>까지, 수정은 안 되고 지우고 다시 쓸 수 있어요</li>
            <li>내가 쓴 댓글, 그리고 <b>내 사진에 달린 댓글</b>은 ✕로 지울 수 있어요</li>
            <li>사진 옆 <b>💬 2 ❤️ 1</b>은 댓글 수와 응원 수예요</li>
            <li>내 사진에 새 댓글이 달리면 <b>🔔 알림</b>이 오고, <b>🏠 오늘</b> 탭 위쪽에도 <b>"💬 내 사진에 새 댓글"</b>이 떠요</li>
            <li>같은 그룹 사람만 보고 쓸 수 있어요</li>
          </ul>
        </GuideSection>

        <GuideSection title="🔔 알림">
          <ul>
            <li>이럴 때 알림이 와요: <b>🏃 친구가 미션을 시작</b>했을 때 (시작·끝 2장), <b>✅ 친구가 미션 인증을 완료</b>했을 때, <b>💬 내 사진에 댓글</b>이 달렸을 때</li>
            <li><b>앱 안 알림</b>: 화면 오른쪽 위 <b>🔔</b>에 안 읽은 개수가 빨갛게 떠요. 누르면 목록이 열리고 읽음 처리돼요. 앱을 켜 둔 동안 새 알림은 위쪽에 잠깐 띠로 보여요</li>
            <li><b>휴대폰 알림</b>: 설정 → 👤 개인 설정 → <b>🔔 휴대폰 알림</b>에서 <b>이 휴대폰에서 알림 켜기</b>를 누르고 허용해요. 앱이 꺼져 있어도 잠금화면에 와요</li>
            <li>받을 알림 종류(시작 / 완료 / 댓글)는 같은 곳에서 하나씩 켜고 끌 수 있어요</li>
            <li><b>아이폰</b>은 <b>홈 화면에 추가한 앱</b>에서만 (iOS 16.4 이상), 갤럭시는 크롬·삼성 인터넷이나 설치한 앱에서 켤 수 있어요</li>
            <li>기기마다 따로 켜야 하고, 앱을 지웠다 다시 설치하면 다시 켜야 해요</li>
            <li>배터리 절약·방해 금지 모드에서는 늦게 오거나 소리 없이 올 수 있어요. 30분 넘게 밀린 알림은 휴대폰으로 보내지 않고 앱 안 목록에만 남아요</li>
            <li>여러 장 인증은 완료 기준 장수를 처음 채웠을 때 한 번만 알려요. 메모를 고칠 때는 알림이 가지 않아요</li>
            <li>앱 안 알림은 <b>30일</b> 동안 보관돼요</li>
          </ul>
        </GuideSection>

        <GuideSection title="🍊 제주 여행">
          <ul>
            <li>제주 여행은 <b>여행방</b>에서 해요. 우리가 같이 쓰는 <b>🍊 제주 여행</b> 방은 미리 만들어 두었고, 받은 <b>초대코드</b>로 들어가요. 새 여행방을 만들 수도 있어요. 여행방은 <b>미션 그룹과 따로</b>라서 미션을 같이 안 하는 친구도 함께할 수 있어요</li>
            <li><b>🧳 새 여행방</b>(우리나라 어디든): 만들 때 <b>가는 날 · 오는 날</b>을 정해요(최대 30일). 지도는 <b>우리나라 전체</b>로 열리고, 처음엔 장소가 비어 있어요</li>
            <li>새 여행방에서 장소 넣기: 위 <b>검색</b> 칸에 이름을 넣고 <b>추가</b>를 누르거나(카카오 장소 검색), 지도를 <b>길게 누르면</b>(컴퓨터는 오른쪽 클릭) 그 자리에 이름·종류·메모를 적어 넣어요. 우리가 넣은 곳은 장소 창의 <b>장소 지우기</b>로 지워요(그 장소를 고른 것도 같이 지워지고, 일정에선 위치만 빠져요)</li>
            <li>"⛰ 한라산 일출" 같은 자주 쓰는 일정 버튼과 지역·종류 필터는 <b>🍊 제주 방에만</b> 있어요</li>
            <li><b>⚙️ 설정</b> 탭(또는 오른쪽 위 <b>👥 N명</b>): <b>여행 초대코드</b>(복사 버튼), 함께 가는 사람과 여행 날짜, <b>여행방 나가기</b>가 있어요. <b>👑 방장</b>은 여행방 이름 바꾸기, 방장 넘기기, 내보내기를 할 수 있어요</li>
            <li>나가거나 내보내지면 그 사람이 고른 곳은 지워지고 일정·채팅은 남아요. 모두 나가도 여행방은 지워지지 않고, 방장이 없는 방에 처음 들어온 사람이 방장이 돼요. 왼쪽 위 <b>‹ 우리끼리</b>로 돌아와요</li>
            <li><b>🗺 지도</b>: 가고 싶은 곳 리스트 중 카카오맵에서 찾은 <b>796곳</b>이 핀으로 떠요. 가까운 핀은 숫자 묶음으로 보이고, 확대하면 풀려요</li>
            <li><b>📍 지역 ▾</b>, <b>🏷 종류 ▾</b>를 누르면 아래로 목록이 펼쳐져요. 줄마다 몇 곳인지 보여요</li><li>지역은 하나를 누르면 바로 바뀌어요. 종류는 처음 누른 것<b>만</b> 보이고, 더 누르면 함께 보이고, 다시 누르면 빠져요. <b>전체 종류</b>를 누르면 처음처럼 모두 보여요</li><li>출처(네이버·인스타)로 거르거나, 이름·메모로 찾을 수도 있어요</li>
            <li><b>겨울에 갈 수 있는 곳만</b>이 처음부터 켜져 있어요. 벚꽃·여름 한정처럼 12월 말~1월 초에 못 보는 곳은 숨겨요 (이름·메모로 짐작한 거라 틀릴 수 있어요)</li>
            <li>핀을 누르면 화면 아래에서 <b>장소 창</b>이 올라오고, 누른 핀은 보라 테두리로 크게 보여요. <b>⭐ 꼭 / 👍 좋음 / 💤 시간 나면</b> 중 하나를 고르고, 같은 버튼을 다시 누르면 취소돼요. ✕나 지도 빈 곳을 누르면 창이 닫혀요</li>
            <li>고른 것은 <b>같은 여행방 사람 모두</b>에게 보여요. 카드 아래 <b>고른 사람</b>에서 누가 골랐는지 볼 수 있어요</li>
            <li>지역은 카카오 주소 기준이에요. PDF 지역과 달라서 고친 곳은 <b>점선 핀</b>으로 보이고, 카드에 PDF 지역이 적혀 있어요. 카카오맵에서 못 찾은 곳은 목록에서 뺐어요</li>
            <li><b>⭐ 고른 곳</b>: 내가 고른 곳 / 우리 모두가 고른 곳을 지역별로 봐요. 누르면 지도에서 그곳으로 가요</li>
            <li><b>📅 일정</b>: 맨 위 <b>내 여행 정보</b>에서 <b>여행에서 쓸 이름</b>(비우면 닉네임)과 <b>도착 · 떠나는 날짜와 시각</b>을 정해요. 사람마다 달라도 되고, 그 날짜 밖의 날에는 그 사람이 빠져요</li>
            <li>날마다 그날 제주에 있는 사람, 그날 밤 <b>숙소</b>, <b>고정 일정</b>(📌), 도착·떠남이 시간 순서로 보여요. 이름표에 줄이 그어진 사람은 그 일정에 안 가요</li>
            <li>숙소는 <b>체크인 날짜 · 몇 박</b>으로, 고정 일정은 <b>날짜 · 시간</b>으로 넣고 <b>함께하는 사람</b>을 골라요. "⛰ 한라산 일출", "🛬 공항 도착" 같은 버튼을 누르면 이름·시간·위치가 채워져요</li>
            <li>숙소와 고정 일정은 <b>여행방 누구나</b> 추가하고 고칠 수 있어요. 누르면 고치기·지우기 창이 열려요. 장소를 고르면 🗺 지도에 🏠·📌 핀으로 보여요</li>
            <li>위쪽 <b>모두 / 내 일정만 / 사람 이름</b>으로 그 사람 일정만 볼 수 있어요. 고른 곳으로 동선을 자동으로 짜 주는 기능은 다음 단계에서 만들어요</li>
            <li><b>💬 채팅</b>: 같은 여행방 사람끼리 쓰는 여행 단톡방이에요. 📍 버튼으로 장소를 카드로 보내고, 카드를 누르면 지도의 그 장소로 가요</li>
            <li>누가 들어오거나 나가고, 여행 날짜·숙소·일정을 바꾸면 채팅에 노란 안내 줄이 자동으로 남아요. 채팅은 🔔 알림을 보내지 않아요</li>
          </ul>
        </GuideSection>

        <GuideSection title="🎰 벌칙 룰렛">
          <ul>
            <li><b>벌칙 목록</b>은 멤버 누구나 추가하고 지울 수 있어요</li>
            <li>룰렛은 <b>방장</b>만 돌릴 수 있어요</li>
            <li>돌릴 때 <b>기간</b>(시작~끝 날짜)과 <b>후보 방식</b>을 골라요. 오늘은 빼고 어제까지 놓친 날을 세요</li>
            <li>놓친 날 = 미션을 다 못 한 날 + <b>무효 처리된 날</b> (휴일은 빠져요)</li>
            <li><b>놓친 만큼 칸 차지</b>: 놓친 사람 모두 후보, 많이 놓칠수록 걸릴 확률이 커져요</li>
            <li><b>가장 많이 놓친 사람만</b>: 동점이면 같은 확률이에요</li>
            <li>① 걸릴 사람 → ② 벌칙 순서로 돌아가고, 결과는 <b>지난 결과</b>에 남아요. 놓친 사람이 없으면 <b>🎉 모두 성공</b></li>
            <li>사람과 벌칙은 <b>서버가 무작위로</b> 뽑아서 조작할 수 없어요</li>
          </ul>
        </GuideSection>

        <GuideSection title="👑 방장">
          <ul>
            <li>그룹을 만든 사람이 방장이에요. 이름 옆에 <b>👑 방장</b>이 붙어요</li>
            <li>방장만 할 수 있는 것: <b>멤버 내보내기</b>, <b>방장 넘기기</b> (설정 탭 멤버 목록), <b>벌칙 룰렛 돌리기</b>, <b>인증 무효 처리</b></li>
            <li>내보내진 멤버는 그 그룹의 미션과 기록이 지워져요</li>
            <li>방장이 나가거나 탈퇴하면 가장 먼저 들어온 멤버가 자동으로 방장이 돼요</li>
          </ul>
        </GuideSection>

        <GuideSection title="⚙️ 설정 · 계정">
          <ul>
            <li><b>👤 개인 설정</b>: 🔔 휴대폰 알림 켜기·끄기, 화면 모드(라이트 / 다크 / 휴대폰 설정 따라가기), 앱 설치 방법(아이폰·갤럭시), 로그아웃, 회원 탈퇴</li>
            <li><b>그룹 나가기</b>: 그 그룹의 내 미션과 기록이 지워져요</li>
            <li><b>회원 탈퇴</b>: 모든 그룹에서 나가고, 미션·기록·사진이 모두 지워져요 (되돌릴 수 없어요)</li>
            <li>비밀번호를 잊었으면 로그인 화면의 <b>비밀번호를 잊었어요</b>를 눌러요</li>
          </ul>
        </GuideSection>

        <GuideSection title="❓ 자주 묻는 질문">
          <ul>
            <li><b>식단은 언제 성공이에요?</b> 🍽 여러 장 미션에 정해 둔 완료 기준 장수 이상을 올리면 그날 성공이에요. 기준은 🎯 내 미션 탭에서 1~4장 중에 바꿀 수 있어요</li>
            <li><b>친구가 거짓 인증을 한 것 같아요</b>: 기록 탭에서 그날을 열고 🤔 의심돼요를 눌러 주세요. 방장이 보고 무효 처리할 수 있어요</li>
            <li><b>새 기능이 안 보여요</b>: 앱을 완전히 닫았다가 다시 열어 주세요</li>
            <li><b>아이폰에서 로그인이 풀려요</b>: 홈 화면 앱과 Safari는 로그인이 따로예요. 쓰는 쪽에서 로그인해 주세요</li>
            <li><b>가입 메일이 안 와요</b>: 메일 발송이 시간당 몇 통으로 제한돼 있어요. 스팸함을 보거나 조금 뒤에 다시 보내 주세요</li>
            <li><b>휴대폰 알림이 안 와요</b>: 개인 설정에서 "알림 받는 중"인지 확인하고, 휴대폰 설정 → 알림에서 우리끼리(또는 브라우저)이 허용돼 있는지 봐 주세요. 아이폰은 홈 화면 앱에서만 돼요. 무효 처리는 알림이 없고, 앱을 열면 오늘 탭 위쪽에 보여요</li>
          </ul>
        </GuideSection>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------
// 개인 설정: 알림, 화면 모드, 앱 설치, 계정
// ---------------------------------------------------------------------
const THEME_LABEL = { system: '📱 휴대폰 설정 따라가기', light: '☀️ 라이트', dark: '🌙 다크' };

const PUSH_KINDS = [
  { id: 'start', label: '🏃 친구가 미션을 시작했을 때' },
  { id: 'done', label: '✅ 친구가 인증을 완료했을 때' },
  { id: 'comment', label: '💬 내 사진에 댓글이 달렸을 때' },
];

/** 개인 설정 → 휴대폰 알림 켜기·끄기, 종류별 스위치 */
function PushSettings({ user }) {
  const support = pushSupport();
  const [sub, setSub] = useState(undefined); // undefined: 확인 중, null: 꺼짐
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const { busy, error, go } = useAsync();

  useEffect(() => {
    if (support !== 'ok') { setSub(null); return; }
    currentSubscription()
      .then(async (s) => {
        const saved = s && (await api.pushPrefs(user.id, s.endpoint));
        // 이 기기가 구독돼 있어도 서버에 없으면(다른 계정이 쓰던 기기 등) 꺼진 것으로 본다
        setSub(saved ? s : null);
        if (saved) setPrefs(saved);
      })
      .catch(() => setSub(null));
  }, [support, user.id]);

  const turnOn = () => go(async () => { setSub(await enablePush(user.id, prefs)); });
  const turnOff = () => go(async () => { await disablePush(user.id); setSub(null); });
  const toggle = (k) =>
    go(async () => {
      const next = { ...prefs, [k]: !prefs[k] };
      await api.savePushSubscription(user.id, sub.toJSON(), next);
      setPrefs(next);
    });

  return (
    <section className="card stack">
      <h3>🔔 휴대폰 알림</h3>
      {support === 'mock' && <p className="muted small">프로토타입에서는 휴대폰 알림을 보낼 수 없어요. 앱 안 🔔 알림 목록은 볼 수 있어요.</p>}
      {support === 'ios-browser' && (
        <p className="muted small">아이폰은 <b>홈 화면에 추가한 앱</b>에서만 알림을 받을 수 있어요 (iOS 16.4 이상). 아래 "앱으로 설치하기"를 따라 설치한 뒤, 홈 화면 앱에서 다시 켜 주세요.</p>
      )}
      {support === 'unsupported' && <p className="muted small">이 브라우저는 알림을 지원하지 않아요. 아이폰은 Safari, 갤럭시는 삼성 인터넷이나 크롬으로 설치해 주세요.</p>}
      {support === 'denied' && <p className="muted small">알림이 차단되어 있어요. 휴대폰 <b>설정 → 알림</b>에서 우리끼리(또는 브라우저) 알림을 허용한 뒤 다시 열어 주세요.</p>}
      {support === 'ok' && sub === undefined && <p className="muted small">확인 중…</p>}
      {support === 'ok' && sub === null && (
        <>
          <p className="muted small">앱이 꺼져 있어도 친구 소식을 알려 드려요. 기기마다 한 번씩 켜야 해요.</p>
          <button className="btn primary" disabled={busy} onClick={turnOn}>{busy ? '켜는 중…' : '이 휴대폰에서 알림 켜기'}</button>
        </>
      )}
      {support === 'ok' && sub && (
        <>
          <p className="muted small">✅ 이 휴대폰으로 알림을 받고 있어요. 받을 알림을 고르세요.</p>
          {PUSH_KINDS.map((k) => (
            <label key={k.id} className="check-line">
              <input type="checkbox" checked={prefs[k.id]} disabled={busy} onChange={() => toggle(k.id)} />
              <span>{k.label}</span>
            </label>
          ))}
          <button className="link small" disabled={busy} onClick={turnOff}>이 휴대폰 알림 끄기</button>
        </>
      )}
      {error && <div className="error">{error}</div>}
    </section>
  );
}

function PersonalSettings({ user, onBack, onLogout, onDeleted }) {
  const [theme, setThemeState] = useState(getTheme());
  const { busy, error, go } = useAsync();

  const pickTheme = (t) => { setTheme(t); setThemeState(t); };

  const deleteAccount = () =>
    go(async () => {
      if (!confirm('정말 탈퇴할까요?\n모든 그룹에서 나가고, 미션·인증 기록·사진이 모두 지워져요. 되돌릴 수 없어요.')) return;
      if (prompt('탈퇴하려면 "탈퇴"라고 입력해 주세요') !== '탈퇴') return;
      await api.deleteAccount(user.id);
      onDeleted();
    });

  return (
    <>
      <button className="link back-link" onClick={onBack}>‹ 설정으로</button>

      <section className="card stack">
        <h3>👤 {user.nickname}</h3>
        <p className="muted small">개인 설정은 이 휴대폰에만 저장돼요.</p>
      </section>

      <section className="card stack">
        <h3>🌗 화면 모드</h3>
        <div className="theme-pick">
          {Object.entries(THEME_LABEL).map(([k, label]) => (
            <button key={k} className={`chip ${theme === k ? 'on' : ''}`} onClick={() => pickTheme(k)}>{label}</button>
          ))}
        </div>
      </section>

      <PushSettings user={user} />

      <InstallGuide />

      <section className="card stack">
        <h3>계정</h3>
        <button className="btn" onClick={onLogout}>로그아웃</button>
        <button className="link small danger-link" disabled={busy} onClick={deleteAccount}>회원 탈퇴</button>
        {error && <div className="error">{error}</div>}
      </section>
    </>
  );
}

// ---------------------------------------------------------------------
// 탭: 설정 (그룹, 멤버, 개인 설정으로 가기)
// ---------------------------------------------------------------------
function SettingsTab({ user, group, board, reload, onGroupChange, onLeaveGroup, onLeft, onSwitchUser, onLogout, onDeleted }) {
  const [view, setView] = useState('main');
  const [users, setUsers] = useState([]);
  const [copied, setCopied] = useState(false);
  const { busy, error, go } = useAsync();
  const isOwner = group.ownerId === user.id;
  const members = useAsync(); // 멤버 관리 오류는 멤버 목록 아래에 따로 보여준다

  useEffect(() => { if (IS_MOCK) api.listUsers().then(setUsers); }, []);

  const kick = (m) =>
    members.go(async () => {
      if (!confirm(`${m.user.nickname}님을 그룹에서 내보낼까요?\n이 그룹의 ${m.user.nickname}님 미션과 인증 기록이 모두 지워져요.`)) return;
      await api.kickMember(user.id, group.id, m.user.id);
      reload();
    });

  const transfer = (m) =>
    members.go(async () => {
      if (!confirm(`${m.user.nickname}님에게 방장을 넘길까요?\n넘기면 나는 일반 멤버가 돼요.`)) return;
      onGroupChange(await api.transferOwner(user.id, group.id, m.user.id));
    });

  const leave = () =>
    go(async () => {
      if (!confirm(`'${group.name}' 그룹에서 나갈까요?\n이 그룹의 내 미션과 인증 기록이 모두 지워지고 되돌릴 수 없어요.`)) return;
      await api.leaveGroup(user.id, group.id);
      onLeft();
    });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(group.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 클립보드 권한 없음 */ }
  };

  if (view === 'personal') {
    return <PersonalSettings user={user} onBack={() => setView('main')} onLogout={onLogout} onDeleted={onDeleted} />;
  }
  if (view === 'guide') {
    return <UsageGuide onBack={() => setView('main')} />;
  }

  return (
    <>
      <button className="row-btn card personal-link" onClick={() => setView('personal')}>
        <span>👤 개인 설정 <span className="muted small">알림 · 화면 모드 · 앱 설치 · 계정</span></span>
        <span className="muted">›</span>
      </button>
      <button className="row-btn card personal-link" onClick={() => setView('guide')}>
        <span>📖 사용법 · 규칙 <span className="muted small">인증 · 휴일 · 알림 · 룰렛 · 방장</span></span>
        <span className="muted">›</span>
      </button>

      <section className="card stack">
        <h3>{group.name}</h3>
        <div className="invite">
          <span className="muted small">초대코드</span>
          <b className="code">{group.inviteCode}</b>
          <button className="btn small" onClick={copy}>{copied ? '복사됨' : '복사'}</button>
        </div>
        <button className="btn" onClick={onLeaveGroup}>다른 그룹 보기</button>
      </section>

      <section className="card">
        <h3>멤버 {board.length}명</h3>
        {isOwner && <p className="muted small hint-line">방장은 멤버를 내보내거나 방장을 넘길 수 있어요</p>}
        {board.map((m) => (
          <div key={m.user.id} className="member-row">
            <Avatar name={m.user.nickname} />
            <div className="member-info">
              <div className="name">
                {m.user.nickname}{m.user.id === group.ownerId && <OwnerBadge />}
                {m.user.id === user.id && <span className="muted small"> (나)</span>}
              </div>
              <div className="muted small">{m.active.length ? m.active.map((x) => x.topic).join(' · ') : '미션 없음'}</div>
            </div>
            {isOwner && m.user.id !== user.id && (
              <div className="member-actions">
                <button className="btn small" disabled={members.busy} onClick={() => transfer(m)}>방장 넘기기</button>
                <button className="btn small danger" disabled={members.busy} onClick={() => kick(m)}>내보내기</button>
              </div>
            )}
          </div>
        ))}
        {members.error && <div className="error">{members.error}</div>}
      </section>

      {IS_MOCK && <section className="card stack demo">
        <h3>🧪 프로토타입 도구</h3>
        <p className="muted small">한 기기에서 여러 명을 흉내 내 볼 수 있어요. 같은 그룹에 참여한 사람으로 바꾸면 그 사람 입장에서 인증해 볼 수 있어요.</p>
        <div className="chips">
          {users.map((u) => (
            <button key={u.id} className={`chip ${u.id === user.id ? 'on' : ''}`} onClick={() => onSwitchUser(u)}>
              {u.nickname}
            </button>
          ))}
        </div>
        <button
          className="btn danger"
          onClick={async () => { if (confirm('모든 프로토타입 데이터를 지울까요?')) { await api.resetAll(); location.reload(); } }}
        >
          데이터 전부 초기화
        </button>
      </section>}

      <section className="card stack">
        <button className="btn danger" disabled={busy} onClick={leave}>이 그룹 나가기</button>
        {error && <div className="error">{error}</div>}
      </section>
    </>
  );
}

// ---------------------------------------------------------------------
// 메인
// ---------------------------------------------------------------------
const TABS = [
  { id: 'today', label: '오늘', icon: '🏠' },
  { id: 'records', label: '기록', icon: '📅' },
  { id: 'penalty', label: '벌칙', icon: '🎰' },
  { id: 'mission', label: '내 미션', icon: '🎯' },
  { id: 'settings', label: '설정', icon: '⚙️' },
];

const NOTE_ICON = { start: '🏃', done: '✅', comment: '💬' };
const NOTE_POLL_MS = 30e3; // 앱을 켜 둔 동안 30초마다 새 알림 확인

/** 이 그룹의 내 알림: 목록, 안 읽은 수, 켜 둔 동안 새로 온 알림(띠로 잠깐 보여줌) */
function useNotifications(user, group) {
  const [notes, setNotes] = useState([]);
  const [toast, setToast] = useState(null);
  const seen = useMemo(() => ({ ids: null }), [group.id]);

  const load = useCallback(async () => {
    const list = await api.notifications(user.id, group.id).catch(() => null);
    if (!list) return;
    if (seen.ids) {
      const fresh = list.filter((n) => !n.read && !seen.ids.has(n.id));
      if (fresh.length) setToast(fresh[0]);
    }
    seen.ids = new Set(list.map((n) => n.id)); // 처음 불러온 알림은 띠로 보여주지 않는다
    setNotes(list);
  }, [user.id, group.id, seen]);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, NOTE_POLL_MS);
    window.addEventListener('focus', load);
    return () => { clearInterval(t); window.removeEventListener('focus', load); };
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const markRead = async () => {
    if (!notes.some((n) => !n.read)) return;
    await api.markNotificationsRead(user.id, group.id).catch(() => {});
    setNotes((xs) => xs.map((n) => ({ ...n, read: true })));
  };

  return { notes, unread: notes.filter((n) => !n.read).length, toast, clearToast: () => setToast(null), load, markRead };
}

function NotificationList({ notes: current, onClose }) {
  const [notes] = useState(current); // 연 순간의 목록을 보여준다 (안 읽은 알림 강조가 바로 사라지지 않게)
  return (
    <Modal onClose={onClose}>
      <h3>🔔 알림</h3>
      {notes.length === 0 && <p className="muted small">아직 알림이 없어요. 친구가 미션을 시작하거나 인증하면, 또 내 사진에 댓글이 달리면 여기에 보여요.</p>}
      <div className="note-list">
        {notes.map((n) => (
          <div key={n.id} className={`note-item ${n.read ? '' : 'unread'}`}>
            <span className="note-icon">{NOTE_ICON[n.kind] || '🔔'}</span>
            <div className="note-text">
              <div>{n.body}</div>
              <div className="muted small">{relTime(n.createdAt)}</div>
            </div>
          </div>
        ))}
      </div>
      <p className="muted small">알림은 30일 동안 보관돼요. 휴대폰 알림은 설정 → 개인 설정에서 켤 수 있어요.</p>
    </Modal>
  );
}

function GroupHome({ user, group, onGroupChange, onLeaveGroup, onSwitchUser, onLogout, onDeleted }) {
  const notif = useNotifications(user, group);
  const [showNotes, setShowNotes] = useState(false);
  const openNotes = () => { setShowNotes(true); notif.clearToast(); notif.markRead(); };
  const [tab, setTab] = useState('today');
  const [board, setBoard] = useState(null);
  const reload = useCallback(async () => {
    // 현황과 그룹 정보(방장이 바뀌었을 수 있음)를 같이 새로 불러온다
    const [b, g] = await Promise.all([api.board(group.id), api.getGroup(group.id)]);
    setBoard(b.map((m) => enrichMember(m))); // 하루 상태·연속 일수·휴일 계산을 붙인다
    if (g && g.ownerId !== group.ownerId) onGroupChange(g);
  }, [group.id, group.ownerId, onGroupChange]);
  useEffect(() => {
    reload();
    // 앱으로 돌아올 때마다 친구들 인증 현황을 새로 불러온다
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  const me = board?.find((b) => b.user.id === user.id);
  // 방장이 나를 내보냈으면 그룹 목록으로 돌아간다
  useEffect(() => {
    if (board && !me) {
      alert(`'${group.name}' 그룹에서 나가졌어요.`);
      onLeaveGroup();
    }
  }, [board, me, group.name, onLeaveGroup]);

  if (!board || !me) return <div className="center-screen muted">불러오는 중…</div>;

  return (
    <MeContext.Provider value={user}>
    <div className="page with-tabs">
      <header className="topbar">
        <h2>{group.name}</h2>
        <div className="topbar-right">
          <span className="muted small">{user.nickname}</span>
          <button className="bell" aria-label={`알림 ${notif.unread}개`} onClick={openNotes}>
            🔔{notif.unread > 0 && <span className="bell-count">{notif.unread > 9 ? '9+' : notif.unread}</span>}
          </button>
        </div>
      </header>

      {notif.toast && (
        <button className="note-toast" onClick={openNotes}>
          <span>{NOTE_ICON[notif.toast.kind] || '🔔'}</span>
          <span>{notif.toast.body}</span>
        </button>
      )}
      {showNotes && <NotificationList notes={notif.notes} onClose={() => setShowNotes(false)} />}

      {tab === 'today' && <TodayTab user={user} group={group} board={board} reload={reload} goMission={() => setTab('mission')} />}
      {tab === 'records' && <RecordsTab user={user} group={group} board={board} reload={reload} />}
      {tab === 'penalty' && <PenaltyTab user={user} group={group} board={board} />}
      {tab === 'mission' && <MissionTab user={user} group={group} member={me} reload={reload} />}
      {tab === 'settings' && (
        <SettingsTab
          user={user}
          group={group}
          board={board}
          reload={reload}
          onGroupChange={onGroupChange}
          onLeaveGroup={onLeaveGroup}
          onLeft={onLeaveGroup}
          onSwitchUser={onSwitchUser}
          onLogout={onLogout}
          onDeleted={onDeleted}
        />
      )}

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            <span>{t.icon}</span>
            {t.label}
          </button>
        ))}
      </nav>
    </div>
    </MeContext.Provider>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [group, setGroup] = useState(null);
  const [recovering, setRecovering] = useState(false);
  const [trip, setTrip] = useState(null); // 🍊 연 제주 여행방

  useEffect(() => {
    const refresh = () => api.currentUser().then(setUser).catch(() => setUser(null));
    refresh();
    return api.onAuthChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setRecovering(true); // 비밀번호 재설정 링크로 들어옴
      refresh(); // 로그인·로그아웃, 메일 확인 링크로 돌아왔을 때
    });
  }, []);

  const logout = async () => { await api.logout(); setGroup(null); setUser(null); };
  const leaveToPicker = useCallback(() => setGroup(null), []);
  const switchUser = async (u) => {
    const nu = await api.login(u.nickname);
    const groups = await api.myGroups(nu.id);
    setUser(nu);
    setGroup(groups.find((g) => g.id === group?.id) || null);
  };

  if (user === undefined) return null;
  if (recovering) return <NewPassword onDone={() => setRecovering(false)} />;
  if (!user) return IS_MOCK ? <Login onLogin={setUser} /> : <RealLogin />;
  if (user.needsNickname) return <NicknameSetup user={user} onDone={setUser} onLogout={logout} />;
  if (trip) return <TripScreen user={user} trip={trip} onExit={() => setTrip(null)} />;
  if (!group) return <GroupPicker user={user} onPick={setGroup} onTrip={setTrip} onLogout={logout} />;
  return (
    <GroupHome
      key={`${user.id}-${group.id}`}
      user={user}
      group={group}
      onGroupChange={setGroup}
      onLeaveGroup={leaveToPicker}
      onSwitchUser={switchUser}
      onLogout={logout}
      onDeleted={() => { setGroup(null); setUser(null); }}
    />
  );
}
