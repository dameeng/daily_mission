import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, topicChangeStatus } from './api';

const IS_MOCK = api.mode === 'mock';
// Supabase 에서 켠 소셜 로그인만 버튼을 보여준다. 예) VITE_AUTH_PROVIDERS=kakao,google
const PROVIDERS = (import.meta.env.VITE_AUTH_PROVIDERS || '').split(',').map((s) => s.trim()).filter(Boolean);
import {
  todayKST, msUntilMidnightKST, formatCountdown, monthKST, addDays, calcStreak, dayStatus, missionStartDate,
} from './lib/date';
import { compressImage } from './lib/image';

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

/** 인증 사진 크게 보기. 시작·끝 2장 인증이면 두 장과 걸린 시간을 함께 보여준다 */
function PhotoViewer({ checkin, title, sub, onClose }) {
  const c = checkin;
  const time = (iso) => iso && new Date(iso).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });
  return (
    <Modal onClose={onClose}>
      {c.startPhoto && (
        <>
          <div className="viewer-label">🏃 시작 {time(c.startedAt)}</div>
          <img className="viewer-img" src={c.startPhoto} alt="시작 사진" />
        </>
      )}
      {c.photo && (
        <>
          {c.startPhoto && <div className="viewer-label">🏁 끝 {time(c.completedAt)}</div>}
          <img className="viewer-img" src={c.photo} alt="인증 사진" />
        </>
      )}
      {c.startPhoto && !c.photo && <div className="viewer-label muted">끝 사진 없음 (시작만 함)</div>}
      <div className="viewer-title">{title}</div>
      {durationText(c) && <div className="muted">⏱ {durationText(c)}</div>}
      {sub && <div className="muted">{sub}</div>}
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
      <div className="logo">✅</div>
      <h1>데일리미션</h1>
      <p className="muted">매일 한 가지, 친구들과 함께 인증해요</p>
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
      <div className="logo">✅</div>
      <h1>데일리미션</h1>
      <p className="muted">매일 한 가지, 친구들과 함께 인증해요</p>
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
function GroupPicker({ user, onPick, onLogout }) {
  const [groups, setGroups] = useState([]);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const { busy, error, go } = useAsync();

  useEffect(() => {
    api.myGroups(user.id).then(setGroups);
  }, [user.id]);

  return (
    <div className="page">
      <header className="topbar">
        <h2>{user.nickname}님의 그룹</h2>
        <button className="link" onClick={onLogout}>로그아웃</button>
      </header>

      {groups.length > 0 && (
        <section className="card">
          <h3>내 그룹</h3>
          {groups.map((g) => (
            <button key={g.id} className="row-btn" onClick={() => onPick(g)}>
              <span>{g.name}</span>
              <span className="muted">›</span>
            </button>
          ))}
        </section>
      )}

      <section className="card stack">
        <h3>새 그룹 만들기</h3>
        <input placeholder="예) 갓생 크루" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
        <button className="btn primary" disabled={busy} onClick={() => go(async () => onPick(await api.createGroup(user.id, name)))}>
          만들기
        </button>
      </section>

      <section className="card stack">
        <h3>초대코드로 참여</h3>
        <input placeholder="초대코드" value={code} onChange={(e) => setCode(e.target.value.trim().toUpperCase())} maxLength={8} />
        <button className="btn" disabled={busy} onClick={() => go(async () => onPick(await api.joinGroup(user.id, code)))}>
          참여하기
        </button>
      </section>

      {error && <div className="error">{error}</div>}

      {IS_MOCK && (
        <section className="card demo">
          <h3>🧪 화면 미리보기</h3>
          <p className="muted">친구 3명과 지난 3주 기록이 들어간 데모 그룹을 만들어요.</p>
          <button className="btn" disabled={busy} onClick={() => go(async () => onPick(await api.seedDemo(user.id)))}>
            데모 그룹 만들기
          </button>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
// 인증하기 (사진 필수)
// ---------------------------------------------------------------------
/** 인증 상태: done(완료) / progress(시작만 함, 끝 사진 전) / none */
const checkinState = (c) => (!c ? 'none' : c.photo ? 'done' : c.startPhoto ? 'progress' : 'none');
const MIN_MINUTES = 10;
const minutesSince = (iso, until = Date.now()) => Math.floor((new Date(until) - new Date(iso)) / 60e3);
const durationText = (c) => {
  if (!c?.startedAt || !c?.completedAt) return '';
  const m = minutesSince(c.startedAt, c.completedAt);
  return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`;
};

/** 시작·끝 사진을 나란히 보여준다 (사진 1장 미션이면 한 장만) */
function PhotoPair({ c, size = '' }) {
  if (!c) return null;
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
  // step: single(사진 1장) / start(시작 사진) / end(끝 사진)
  const [photo, setPhoto] = useState(null);
  const [memo, setMemo] = useState('');
  const { busy, error, setError, go } = useAsync();
  const title = { single: '오늘의 인증', start: '🏃 시작 사진', end: '🏁 끝 사진' }[step];
  const submit = () =>
    go(async () => {
      if (step === 'start') await api.startCheckIn(user.id, mission.id, photo);
      else if (step === 'end') await api.finishCheckIn(user.id, checkin.id, photo, memo);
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
      {step !== 'start' && (
        <input placeholder="한 줄 메모 (선택)" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={100} />
      )}
      {error && <div className="error">{error}</div>}
      <button className="btn primary full" disabled={!photo || busy} onClick={submit}>
        {!photo ? '사진을 먼저 올려 주세요' : step === 'start' ? '시작하기' : '인증 완료하기'}
      </button>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// 탭 1: 오늘 (그룹 현황판)
// ---------------------------------------------------------------------
function TodayTab({ user, group, board, reload, goMission }) {
  const [left, setLeft] = useState(msUntilMidnightKST());
  const [checking, setChecking] = useState(false);
  const [viewing, setViewing] = useState(null);
  const [friend, setFriend] = useState(null);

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
  const withMission = board.filter((b) => b.mission);
  const doneCount = withMission.filter((b) => checkinState(b.todayCheckin) === 'done').length;
  const urgent = left < 3 * 3600e3;
  const myState = checkinState(me?.todayCheckin);
  // 시작 후 지난 분 (1초마다 갱신되는 left 덕분에 화면이 같이 바뀐다)
  const elapsed = myState === 'progress' ? minutesSince(me.todayCheckin.startedAt) : 0;
  const waitMin = Math.max(0, MIN_MINUTES - elapsed);

  return (
    <>
      <section className="hero">
        <div className="muted small">{todayKST().replaceAll('-', '. ')} · 오늘 마감까지</div>
        <div className={`countdown ${urgent ? 'urgent' : ''}`}>{formatCountdown(left)}</div>
        <div className="progress">
          <div className="bar" style={{ width: `${withMission.length ? (doneCount / withMission.length) * 100 : 0}%` }} />
        </div>
        <div className="small">{doneCount} / {withMission.length}명 완료</div>
      </section>

      <section className="card me">
        {!me?.mission ? (
          <div className="stack">
            <h3>아직 미션이 없어요</h3>
            <button className="btn primary" onClick={goMission}>내 미션 정하기</button>
          </div>
        ) : myState === 'done' ? (
          <div className="done-row" onClick={() => setViewing(me)}>
            <PhotoPair c={me.todayCheckin} size="lg" />
            <div>
              <div className="badge ok">오늘 완료 ✅</div>
              <h3>{me.mission.topic}</h3>
              <div className="muted">
                🔥 {me.streak}일 연속{durationText(me.todayCheckin) && ` · ⏱ ${durationText(me.todayCheckin)}`}
              </div>
            </div>
          </div>
        ) : myState === 'progress' ? (
          <div className="stack">
            <div className="badge run">🏃 진행 중 · {elapsed}분 지남</div>
            <h3>{me.mission.topic}</h3>
            <PhotoPair c={me.todayCheckin} />
            <div className="muted small">
              {waitMin > 0 ? `${waitMin}분 뒤부터 끝 사진을 올릴 수 있어요` : '끝났으면 끝 사진을 올려 주세요'} · 자정까지 안 올리면 "시작만 함"
            </div>
            <button className="btn primary big" disabled={waitMin > 0} onClick={() => setChecking('end')}>🏁 끝 사진 찍기</button>
          </div>
        ) : (
          <div className="stack">
            <div className="badge wait">아직 안 했어요</div>
            <h3>{me.mission.topic}</h3>
            <div className="muted">🔥 {me.streak}일 연속 중 · 자정 전에 인증해야 이어져요</div>
            {me.mission.photoMode === 'start_end' ? (
              <button className="btn primary big" onClick={() => setChecking('start')}>🏃 시작 사진 찍기</button>
            ) : (
              <button className="btn primary big" onClick={() => setChecking('single')}>📷 사진으로 인증하기</button>
            )}
          </div>
        )}
        {me?.mission && <WeekDots dates={me.dates} mission={me.mission} />}
      </section>

      <section className="card">
        <h3>친구들</h3>
        {others.length === 0 && (
          <p className="muted">아직 아무도 없어요. 설정 탭의 초대코드 <b>{group.inviteCode}</b>를 공유해 보세요.</p>
        )}
        {others.length > 0 && <p className="muted small hint-line">친구를 누르면 그 친구의 달력을 볼 수 있어요</p>}
        {others.map((b) => (
          <div key={b.user.id} className="member" onClick={() => setFriend(b)}>
            <Avatar name={b.user.nickname} />
            <div className="member-info">
              <div className="name">
                {b.user.nickname}{b.user.id === group.ownerId && <OwnerBadge />} {b.streak > 0 && <span className="streak">🔥{b.streak}</span>}
              </div>
              <div className="muted small">{b.mission ? b.mission.topic : '미션을 아직 안 정했어요'}</div>
              <WeekDots dates={b.dates} mission={b.mission} />
            </div>
            {checkinState(b.todayCheckin) === 'done' ? (
              <div onClick={(e) => { e.stopPropagation(); setViewing(b); }}>
                <PhotoPair c={b.todayCheckin} />
              </div>
            ) : checkinState(b.todayCheckin) === 'progress' ? (
              <span className="badge run">🏃 진행 중</span>
            ) : (
              <span className="badge wait">{b.mission ? '대기 중' : '-'}</span>
            )}
          </div>
        ))}
      </section>

      {friend && <FriendCalendarModal item={friend} onClose={() => setFriend(null)} />}

      {checking && (
        <CheckInModal
          user={user}
          mission={me.mission}
          step={checking}
          checkin={me.todayCheckin}
          onClose={() => setChecking(false)}
          onDone={() => { setChecking(false); reload(); }}
        />
      )}
      {viewing && (
        <PhotoViewer
          checkin={viewing.todayCheckin}
          title={`${viewing.user.nickname} · ${viewing.mission.topic}`}
          sub={viewing.todayCheckin.memo}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// 최근 7일 점 (친구 목록, 내 카드)
// ---------------------------------------------------------------------
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const dowOf = (ymd) => DOW[new Date(`${ymd}T00:00:00Z`).getUTCDay()];

function WeekDots({ dates, mission }) {
  if (!mission) return null;
  const done = new Set(dates);
  const start = missionStartDate(mission);
  const today = todayKST();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  return (
    <div className="week">
      {days.map((d) => (
        <div key={d} className="week-day">
          <span className={`dot ${dayStatus(d, done, start, today)}`} title={d} />
          <small>{d === today ? '오늘' : dowOf(d)}</small>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------
// 달력: 날마다 했는지(사진) / 놓쳤는지(✕) 표시. 내 기록 탭과 친구 달력에서 같이 쓴다
// ---------------------------------------------------------------------
function MissionCalendar({ mission, ownerName, showList = false }) {
  const [checkins, setCheckins] = useState(null);
  const [month, setMonth] = useState(monthKST());
  const [viewing, setViewing] = useState(null);

  useEffect(() => {
    if (mission) api.checkins(mission.id).then(setCheckins).catch(() => setCheckins([]));
  }, [mission]);

  const byDate = useMemo(() => Object.fromEntries((checkins || []).map((c) => [c.checkDate, c])), [checkins]);

  if (!mission) return <section className="card"><p className="muted">미션을 먼저 정해 주세요.</p></section>;
  if (!checkins) return <section className="card"><p className="muted">불러오는 중…</p></section>;

  // 완료한 날만 done. 시작만 한 날(끝 사진 없음)은 따로 표시한다
  const done = new Set((checkins || []).filter((c) => c.photo).map((c) => c.checkDate));
  const partial = new Set((checkins || []).filter((c) => !c.photo && c.startPhoto).map((c) => c.checkDate));
  const start = missionStartDate(mission);
  const today = todayKST();
  const [y, m] = month.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthDays = Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const cells = [...Array(firstDow).fill(null), ...monthDays];

  // 이번 달 달성률: 미션 시작 이후 ~ 오늘까지의 날 중 인증한 날
  const counted = monthDays.filter((d) => d >= start && d <= today);
  const monthDone = counted.filter((d) => done.has(d)).length;
  const monthMissed = counted.filter((d) => d < today && !done.has(d)).length;

  const shift = (n) => setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));

  return (
    <>
      <section className="stats">
        <div><b>🔥 {calcStreak([...done])}</b><span>연속</span></div>
        <div><b>{monthDone}<small>/{counted.length}</small></b><span>{m}월 달성</span></div>
        <div><b>{monthMissed}</b><span>{m}월 놓친 날</span></div>
      </section>

      <section className="card">
        <div className="cal-head">
          <button className="link" onClick={() => shift(-1)} disabled={month <= start.slice(0, 7)}>‹</button>
          <h3>{y}년 {m}월</h3>
          <button className="link" onClick={() => shift(1)} disabled={month >= monthKST()}>›</button>
        </div>
        <div className="cal">
          {DOW.map((d) => <div key={d} className="dow">{d}</div>)}
          {cells.map((d, i) => {
            if (!d) return <div key={`e${i}`} />;
            let st = dayStatus(d, done, start, today);
            if (partial.has(d)) st = d === today ? 'progress' : 'partial';
            const c = byDate[d];
            const bg = st === 'done' ? c.photo : st === 'partial' || st === 'progress' ? c.startPhoto : null;
            return (
              <div
                key={d}
                className={`day ${st} ${d === today ? 'today' : ''}`}
                style={bg ? { backgroundImage: `url(${bg})` } : undefined}
                onClick={() => c && setViewing(c)}
              >
                <span>{Number(d.slice(8))}</span>
                {st === 'done' && <i className="mark">✓</i>}
                {st === 'missed' && <i className="mark">✕</i>}
                {st === 'partial' && <i className="mark">△</i>}
                {st === 'progress' && <i className="mark">🏃</i>}
              </div>
            );
          })}
        </div>
        <div className="legend">
          <span><i className="dot done" /> 인증</span>
          <span><i className="dot missed" /> 놓침</span>
          {mission.photoMode === 'start_end' && <span><i className="dot partial" /> 시작만 함</span>}
          <span><i className="dot pending" /> 오늘 아직</span>
        </div>
        <p className="muted small">미션 시작일: {start.replaceAll('-', '. ')}</p>
      </section>

      {showList && (
        <section className="card">
          <h3>기록 {checkins.length}개</h3>
          {checkins.length === 0 && <p className="muted">아직 인증한 기록이 없어요.</p>}
          {[...checkins]
            .sort((a, b) => b.checkDate.localeCompare(a.checkDate))
            .map((c) => {
              const [, cm, cd] = c.checkDate.split('-').map(Number);
              const cs = checkinState(c);
              return (
                <div key={c.id} className="record-row clickable" onClick={() => setViewing(c)}>
                  <div className="record-date">
                    <b>{cm}.{cd}</b>
                    <span>{dowOf(c.checkDate)}</span>
                  </div>
                  <PhotoPair c={c} />
                  <div className="member-info">
                    {cs === 'done' ? (
                      <span className="badge ok">완료</span>
                    ) : c.checkDate === today ? (
                      <span className="badge run">🏃 진행 중</span>
                    ) : (
                      <span className="badge partial">△ 시작만 함</span>
                    )}
                    {durationText(c) && <div className="small">⏱ {durationText(c)}</div>}
                    {c.memo && <div className="memo">“{c.memo}”</div>}
                  </div>
                </div>
              );
            })}
        </section>
      )}

      {viewing && (
        <PhotoViewer
          checkin={viewing}
          title={`${ownerName ? `${ownerName} · ` : ''}${viewing.checkDate.replaceAll('-', '. ')}`}
          sub={viewing.memo}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}

function FriendCalendarModal({ item, onClose }) {
  return (
    <Modal onClose={onClose}>
      <div className="friend-head">
        <Avatar name={item.user.nickname} />
        <div>
          <h3>{item.user.nickname}</h3>
          <div className="muted small">{item.mission?.topic || '미션을 아직 안 정했어요'}</div>
        </div>
      </div>
      {item.mission ? (
        <div className="stack friend-cal">
          <MissionCalendar mission={item.mission} ownerName={item.user.nickname} />
        </div>
      ) : (
        <p className="muted">미션을 정하면 달력이 생겨요.</p>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------
// 탭: 모두 (그룹 달력) — 날짜를 고르면 그날 모두의 인증을 본다
// ---------------------------------------------------------------------
function GroupTab({ group, board, onPickPerson }) {
  const today = todayKST();
  const [month, setMonth] = useState(monthKST());
  const [selected, setSelected] = useState(today);
  const [dayCheckins, setDayCheckins] = useState(null);
  const [viewing, setViewing] = useState(null);

  useEffect(() => {
    setDayCheckins(null);
    api.groupDay(group.id, selected).then(setDayCheckins).catch(() => setDayCheckins([]));
  }, [group.id, selected]);

  // 멤버별 인증 날짜와 미션 시작일 (현황판 데이터 재사용, 사진은 고른 날짜만 불러온다)
  const members = useMemo(
    () => board.filter((b) => b.mission).map((b) => ({ ...b, done: new Set(b.dates), start: missionStartDate(b.mission) })),
    [board]
  );

  const [y, m] = month.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(firstDow).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const shift = (n) => setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));

  // 그날 미션을 하고 있던 사람 수와 인증한 사람 수
  const summary = (d) => {
    const active = members.filter((x) => x.start <= d);
    return { total: active.length, done: active.filter((x) => x.done.has(d)).length };
  };

  const byUser = Object.fromEntries((dayCheckins || []).map((c) => [c.userId, c]));
  const activeOnSelected = members.filter((x) => x.start <= selected);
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
        <p className="muted small">색이 진할수록 많이 인증한 날이에요. 날짜를 누르면 아래에 그날 기록이 나와요.</p>
      </section>

      <section className="card">
        <div className="day-head">
          <h3>{sm}월 {sd}일 ({dowOf(selected)}){selected === today && ' · 오늘'}</h3>
          {sel.total > 0 && <span className="badge ok">{sel.done}/{sel.total}명 인증</span>}
        </div>
        {dayCheckins === null && <p className="muted">불러오는 중…</p>}
        {dayCheckins && activeOnSelected.length === 0 && <p className="muted">이날은 미션을 하던 사람이 없어요.</p>}
        {dayCheckins &&
          activeOnSelected.map((x) => {
            const c = byUser[x.user.id];
            const cs = checkinState(c);
            const st = cs === 'done' ? 'done' : cs === 'progress' ? (selected === today ? 'progress' : 'partial') : selected === today ? 'pending' : 'missed';
            const badge = { pending: ['wait', '아직'], missed: ['miss', '놓침'], progress: ['run', '🏃 진행 중'], partial: ['partial', '△ 시작만 함'] }[st];
            return (
              <div key={x.user.id} className="day-row">
                <div className="clickable" title="이 사람 기록 보기" onClick={() => onPickPerson?.(x.user.id)}>
                  <Avatar name={x.user.nickname} />
                </div>
                <div className="member-info clickable" onClick={() => onPickPerson?.(x.user.id)}>
                  <div className="name">{x.user.nickname}{x.user.id === group.ownerId && <OwnerBadge />}</div>
                  <div className="muted small">{x.mission.topic}</div>
                  {durationText(c) && <div className="small">⏱ {durationText(c)}</div>}
                  {c?.memo && <div className="memo">“{c.memo}”</div>}
                  {badge && c && <span className={`badge ${badge[0]}`}>{badge[1]}</span>}
                </div>
                {c ? (
                  <div className="clickable" onClick={() => setViewing({ c, x })}>
                    <PhotoPair c={c} size="lg" />
                  </div>
                ) : (
                  <span className={`badge ${badge[0]}`}>{badge[1]}</span>
                )}
              </div>
            );
          })}
      </section>

      {viewing && (
        <PhotoViewer
          checkin={viewing.c}
          title={`${viewing.x.user.nickname} · ${sm}월 ${sd}일`}
          sub={viewing.c.memo || viewing.x.mission.topic}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// 탭 2: 내 기록 (달력)
// ---------------------------------------------------------------------
/** 기록 탭: 모두 / 나 / 팀원을 골라서 그룹 달력 또는 그 사람의 달력·기록 목록을 본다 */
function RecordsTab({ user, group, board }) {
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

      {!picked && <GroupTab group={group} board={board} onPickPerson={setWho} />}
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
                {picked.mission ? `${picked.mission.topic} · ${PHOTO_MODE_LABEL[picked.mission.photoMode || 'single']}` : '미션을 아직 안 정했어요'}
              </div>
            </div>
          </section>
          {picked.mission ? (
            <MissionCalendar key={picked.mission.id} mission={picked.mission} ownerName={picked.user.nickname} showList />
          ) : (
            <section className="card"><p className="muted">미션을 정하면 기록이 생겨요.</p></section>
          )}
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
// 탭 3: 내 미션 (주제 설정 / 월 1회 변경)
// ---------------------------------------------------------------------
const PHOTO_MODE_LABEL = { single: '📷 사진 1장', start_end: '🏃 시작·끝 2장' };

function MissionTab({ user, group, mission, reload }) {
  const [topic, setTopic] = useState(mission?.topic || '');
  const [mode, setMode] = useState(mission?.photoMode || 'single');
  const [saved, setSaved] = useState('');
  const { busy, error, go } = useAsync();
  const status = topicChangeStatus(mission);
  const locked = mission && !status.canChange;
  const changed = !mission || topic.trim() !== mission.topic || mode !== (mission.photoMode || 'single');

  useEffect(() => {
    setTopic(mission?.topic || '');
    setMode(mission?.photoMode || 'single');
  }, [mission]);

  const save = () =>
    go(async () => {
      if (mission && !confirm('주제나 인증 방식을 바꾸면 이번 달에는 다시 바꿀 수 없어요. 바꿀까요?')) return;
      await api.setTopic(user.id, group.id, topic, mode);
      setSaved(mission ? '미션을 바꿨어요' : '미션을 정했어요! 오늘 탭에서 인증해 보세요');
      reload();
    });

  return (
    <section className="card stack">
      <h3>{mission ? '내 미션' : '미션 정하기'}</h3>
      <label className="field-label">주제</label>
      <input
        placeholder="예) 물 2L 마시기, 헬스장 가기"
        value={topic}
        onChange={(e) => { setTopic(e.target.value); setSaved(''); }}
        maxLength={50}
        disabled={locked}
      />

      <label className="field-label">인증 방식</label>
      <div className="mode-pick">
        <button type="button" className={`mode ${mode === 'single' ? 'on' : ''}`} disabled={locked} onClick={() => { setMode('single'); setSaved(''); }}>
          <b>📷 사진 1장</b>
          <span>한 번 찍으면 완료. 물 마시기등</span>
        </button>
        <button type="button" className={`mode ${mode === 'start_end' ? 'on' : ''}`} disabled={locked} onClick={() => { setMode('start_end'); setSaved(''); }}>
          <b>🏃 시작·끝 2장</b>
          <span>시작할 때 1장, 끝날 때 1장. 운동,공부 등 (최소 10분)</span>
        </button>
      </div>

      <button className="btn primary" disabled={busy || locked || !topic.trim() || !changed} onClick={save}>
        {mission ? '미션 바꾸기' : '이걸로 시작하기'}
      </button>
      {locked && <div className="notice">🔒 이번 달에 이미 미션을 바꿨어요. <b>{status.nextAvailable}</b>부터 다시 바꿀 수 있어요.</div>}
      {mission && !locked && <div className="notice">주제와 인증 방식은 함께 <b>한 달에 한 번</b>만 바꿀 수 있어요. 연속 기록은 그대로 이어져요.</div>}
      {saved && <div className="success">{saved}</div>}
      {error && <div className="error">{error}</div>}

      {mission?.history?.length > 0 && (
        <div>
          <h4>지난 미션</h4>
          {mission.history.map((h, i) => (
            <div key={i} className="muted small">
              · {h.topic} {h.photoMode && `(${PHOTO_MODE_LABEL[h.photoMode]})`} ~{h.until.slice(0, 10)}
            </div>
          ))}
        </div>
      )}

      <div className="rules">
        <h4>규칙</h4>
        <div>⏰ 매일 <b>자정(한국 시간)</b>까지 인증</div>
        <div>📷 인증은 <b>사진 필수</b>, 하루 한 번</div>
        <div>🏃 시작·끝 2장은 <b>최소 10분</b> 간격, 자정까지 끝 사진이 없으면 <b>시작만 함</b> (연속 기록 끊김)</div>
        <div>✏️ 주제·인증 방식 변경은 <b>한 달에 한 번</b></div>
      </div>
    </section>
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

  if (isStandalone()) return null; // 이미 앱으로 열었으면 안내하지 않는다
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);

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
  const android = (
    <div className="install-os" key="android">
      <b>🤖 안드로이드 (크롬)</b>
      {prompt ? (
        <button className="btn primary" onClick={() => { prompt.prompt(); setPrompt(null); }}>홈 화면에 설치</button>
      ) : (
        <div className="small install-steps">
          <div>1. <b>크롬</b>으로 이 사이트를 열어 주세요</div>
          <div>2. 오른쪽 위 <b>⋮ 메뉴</b>를 누르세요</div>
          <div>3. <b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 누르세요</div>
        </div>
      )}
    </div>
  );

  return (
    <section className="card stack">
      <h3>📱 앱으로 설치하기</h3>
      {ios ? [iphone, android] : [android, iphone]}
      <p className="muted small">설치하면 주소창 없이 앱처럼 열려요. 새 기능은 자동으로 반영돼요.</p>
    </section>
  );
}

// ---------------------------------------------------------------------
// 탭 4: 설정
// ---------------------------------------------------------------------
function SettingsTab({ user, group, board, reload, onGroupChange, onLeaveGroup, onLeft, onSwitchUser, onLogout, onDeleted }) {
  const [users, setUsers] = useState([]);
  const [copied, setCopied] = useState(false);
  const { busy, error, go } = useAsync();
  const isOwner = group.ownerId === user.id;
  const members = useAsync(); // 멤버 관리 오류는 멤버 목록 아래에 따로 보여준다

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
  useEffect(() => { if (IS_MOCK) api.listUsers().then(setUsers); }, []);

  const leave = () =>
    go(async () => {
      if (!confirm(`'${group.name}' 그룹에서 나갈까요?\n이 그룹의 내 미션과 인증 기록이 모두 지워지고 되돌릴 수 없어요.`)) return;
      await api.leaveGroup(user.id, group.id);
      onLeft();
    });

  const deleteAccount = () =>
    go(async () => {
      if (!confirm('정말 탈퇴할까요?\n모든 그룹에서 나가고, 미션·인증 기록·사진이 모두 지워져요. 되돌릴 수 없어요.')) return;
      if (prompt('탈퇴하려면 "탈퇴"라고 입력해 주세요') !== '탈퇴') return;
      await api.deleteAccount(user.id);
      onDeleted();
    });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(group.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 클립보드 권한 없음 */ }
  };

  return (
    <>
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
              <div className="muted small">{m.mission ? m.mission.topic : '미션 없음'}</div>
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

      <InstallGuide />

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
        <h3>계정</h3>
        <button className="btn" onClick={onLogout}>로그아웃</button>
        <button className="btn danger" disabled={busy} onClick={leave}>이 그룹 나가기</button>
        <button className="link small danger-link" disabled={busy} onClick={deleteAccount}>회원 탈퇴</button>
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

function GroupHome({ user, group, onGroupChange, onLeaveGroup, onSwitchUser, onLogout, onDeleted }) {
  const [tab, setTab] = useState('today');
  const [board, setBoard] = useState(null);
  const reload = useCallback(async () => {
    // 현황과 그룹 정보(방장이 바뀌었을 수 있음)를 같이 새로 불러온다
    const [b, g] = await Promise.all([api.board(group.id), api.getGroup(group.id)]);
    setBoard(b);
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
    <div className="page with-tabs">
      <header className="topbar">
        <h2>{group.name}</h2>
        <span className="muted small">{user.nickname}</span>
      </header>

      {tab === 'today' && <TodayTab user={user} group={group} board={board} reload={reload} goMission={() => setTab('mission')} />}
      {tab === 'records' && <RecordsTab user={user} group={group} board={board} />}
      {tab === 'penalty' && <PenaltyTab user={user} group={group} board={board} />}
      {tab === 'mission' && <MissionTab user={user} group={group} mission={me?.mission} reload={reload} />}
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
  );
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [group, setGroup] = useState(null);
  const [recovering, setRecovering] = useState(false);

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
  if (!group) return <GroupPicker user={user} onPick={setGroup} onLogout={logout} />;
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
