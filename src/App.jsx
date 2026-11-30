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

function PhotoViewer({ photo, title, sub, onClose }) {
  return (
    <Modal onClose={onClose}>
      <img className="viewer-img" src={photo} alt="인증 사진" />
      <div className="viewer-title">{title}</div>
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
function CheckInModal({ user, mission, onDone, onClose }) {
  const [photo, setPhoto] = useState(null);
  const [memo, setMemo] = useState('');
  const { busy, error, setError, go } = useAsync();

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
      <h3>오늘의 인증</h3>
      <p className="muted">{mission.topic}</p>
      <label className={`photo-drop ${photo ? 'has' : ''}`}>
        {photo ? <img src={photo} alt="미리보기" /> : <span>📷<br />사진을 찍거나 골라 주세요<br /><small>(필수)</small></span>}
        <input type="file" accept="image/*" capture="environment" onChange={pick} hidden />
      </label>
      <input placeholder="한 줄 메모 (선택)" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={100} />
      {error && <div className="error">{error}</div>}
      <button
        className="btn primary full"
        disabled={!photo || busy}
        onClick={() => go(async () => { await api.checkIn(user.id, mission.id, photo, memo); onDone(); })}
      >
        {photo ? '인증 완료하기' : '사진을 먼저 올려 주세요'}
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
  const doneCount = withMission.filter((b) => b.todayCheckin).length;
  const urgent = left < 3 * 3600e3;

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
        ) : me.todayCheckin ? (
          <div className="done-row" onClick={() => setViewing(me)}>
            <img className="thumb lg" src={me.todayCheckin.photo} alt="" />
            <div>
              <div className="badge ok">오늘 완료 ✅</div>
              <h3>{me.mission.topic}</h3>
              <div className="muted">🔥 {me.streak}일 연속</div>
            </div>
          </div>
        ) : (
          <div className="stack">
            <div className="badge wait">아직 안 했어요</div>
            <h3>{me.mission.topic}</h3>
            <div className="muted">🔥 {me.streak}일 연속 중 · 자정 전에 인증해야 이어져요</div>
            <button className="btn primary big" onClick={() => setChecking(true)}>📷 사진으로 인증하기</button>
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
              <div className="name">{b.user.nickname} {b.streak > 0 && <span className="streak">🔥{b.streak}</span>}</div>
              <div className="muted small">{b.mission ? b.mission.topic : '미션을 아직 안 정했어요'}</div>
              <WeekDots dates={b.dates} mission={b.mission} />
            </div>
            {b.todayCheckin ? (
              <img
                className="thumb"
                src={b.todayCheckin.photo}
                alt=""
                onClick={(e) => { e.stopPropagation(); setViewing(b); }}
              />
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
          onClose={() => setChecking(false)}
          onDone={() => { setChecking(false); reload(); }}
        />
      )}
      {viewing && (
        <PhotoViewer
          photo={viewing.todayCheckin.photo}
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
function MissionCalendar({ mission, ownerName }) {
  const [checkins, setCheckins] = useState(null);
  const [month, setMonth] = useState(monthKST());
  const [viewing, setViewing] = useState(null);

  useEffect(() => {
    if (mission) api.checkins(mission.id).then(setCheckins).catch(() => setCheckins([]));
  }, [mission]);

  const byDate = useMemo(() => Object.fromEntries((checkins || []).map((c) => [c.checkDate, c])), [checkins]);

  if (!mission) return <section className="card"><p className="muted">미션을 먼저 정해 주세요.</p></section>;
  if (!checkins) return <section className="card"><p className="muted">불러오는 중…</p></section>;

  const done = new Set(Object.keys(byDate));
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
            const st = dayStatus(d, done, start, today);
            return (
              <div
                key={d}
                className={`day ${st} ${d === today ? 'today' : ''}`}
                style={st === 'done' && byDate[d].photo ? { backgroundImage: `url(${byDate[d].photo})` } : undefined}
                onClick={() => st === 'done' && setViewing(byDate[d])}
              >
                <span>{Number(d.slice(8))}</span>
                {st === 'done' && <i className="mark">✓</i>}
                {st === 'missed' && <i className="mark">✕</i>}
              </div>
            );
          })}
        </div>
        <div className="legend">
          <span><i className="dot done" /> 인증</span>
          <span><i className="dot missed" /> 놓침</span>
          <span><i className="dot pending" /> 오늘 아직</span>
        </div>
        <p className="muted small">미션 시작일: {start.replaceAll('-', '. ')}</p>
      </section>

      {viewing && (
        <PhotoViewer
          photo={viewing.photo}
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
// 탭 2: 내 기록 (달력)
// ---------------------------------------------------------------------
function RecordTab({ mission }) {
  return <MissionCalendar mission={mission} />;
}

// ---------------------------------------------------------------------
// 탭 3: 내 미션 (주제 설정 / 월 1회 변경)
// ---------------------------------------------------------------------
function MissionTab({ user, group, mission, reload }) {
  const [topic, setTopic] = useState(mission?.topic || '');
  const [saved, setSaved] = useState('');
  const { busy, error, go } = useAsync();
  const status = topicChangeStatus(mission);
  const locked = mission && !status.canChange;

  useEffect(() => setTopic(mission?.topic || ''), [mission]);

  const save = () =>
    go(async () => {
      if (mission && topic.trim() !== mission.topic && !confirm('주제를 바꾸면 이번 달에는 다시 바꿀 수 없어요. 바꿀까요?')) return;
      await api.setTopic(user.id, group.id, topic);
      setSaved(mission ? '주제를 바꿨어요' : '미션을 정했어요! 오늘 탭에서 인증해 보세요');
      reload();
    });

  return (
    <section className="card stack">
      <h3>{mission ? '내 미션' : '미션 정하기'}</h3>
      <input
        placeholder="예) 물 2L 마시기, 30분 걷기"
        value={topic}
        onChange={(e) => { setTopic(e.target.value); setSaved(''); }}
        maxLength={50}
        disabled={locked}
      />
      <button className="btn primary" disabled={busy || locked || !topic.trim() || topic.trim() === mission?.topic} onClick={save}>
        {mission ? '주제 바꾸기' : '이걸로 시작하기'}
      </button>
      {locked && <div className="notice">🔒 이번 달에 이미 주제를 바꿨어요. <b>{status.nextAvailable}</b>부터 다시 바꿀 수 있어요.</div>}
      {mission && !locked && <div className="notice">주제 변경은 <b>한 달에 한 번</b>만 할 수 있어요. 연속 기록은 그대로 이어져요.</div>}
      {saved && <div className="success">{saved}</div>}
      {error && <div className="error">{error}</div>}

      {mission?.history?.length > 0 && (
        <div>
          <h4>지난 주제</h4>
          {mission.history.map((h, i) => (
            <div key={i} className="muted small">· {h.topic} (~{h.until.slice(0, 10)})</div>
          ))}
        </div>
      )}

      <div className="rules">
        <h4>규칙</h4>
        <div>⏰ 매일 <b>자정(한국 시간)</b>까지 인증</div>
        <div>📷 인증은 <b>사진 필수</b>, 하루 한 번</div>
        <div>✏️ 주제 변경은 <b>한 달에 한 번</b></div>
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

  return (
    <section className="card stack">
      <h3>📱 앱으로 설치하기</h3>
      {prompt ? (
        <button className="btn primary" onClick={() => { prompt.prompt(); setPrompt(null); }}>홈 화면에 설치</button>
      ) : ios ? (
        <div className="small install-steps">
          <div>1. <b>Safari</b>로 이 페이지를 열어 주세요</div>
          <div>2. 아래쪽 <b>공유 버튼(□↑)</b>을 누르세요</div>
          <div>3. <b>홈 화면에 추가</b>를 누르세요</div>
        </div>
      ) : (
        <div className="small install-steps">
          <div>1. <b>크롬</b>으로 이 페이지를 열어 주세요</div>
          <div>2. 오른쪽 위 <b>⋮ 메뉴</b>를 누르세요</div>
          <div>3. <b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 누르세요</div>
        </div>
      )}
      <p className="muted small">설치하면 주소창 없이 앱처럼 열려요. 새 기능은 자동으로 반영돼요.</p>
    </section>
  );
}

// ---------------------------------------------------------------------
// 탭 4: 설정
// ---------------------------------------------------------------------
function SettingsTab({ user, group, onLeaveGroup, onSwitchUser, onLogout }) {
  const [users, setUsers] = useState([]);
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (IS_MOCK) api.listUsers().then(setUsers); }, []);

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

      <button className="btn full" onClick={onLogout}>로그아웃</button>
    </>
  );
}

// ---------------------------------------------------------------------
// 메인
// ---------------------------------------------------------------------
const TABS = [
  { id: 'today', label: '오늘', icon: '🏠' },
  { id: 'record', label: '내 기록', icon: '📅' },
  { id: 'mission', label: '내 미션', icon: '🎯' },
  { id: 'settings', label: '설정', icon: '⚙️' },
];

function GroupHome({ user, group, onLeaveGroup, onSwitchUser, onLogout }) {
  const [tab, setTab] = useState('today');
  const [board, setBoard] = useState(null);
  const reload = useCallback(() => api.board(group.id).then(setBoard), [group.id]);
  useEffect(() => {
    reload();
    // 앱으로 돌아올 때마다 친구들 인증 현황을 새로 불러온다
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  if (!board) return <div className="center-screen muted">불러오는 중…</div>;
  const me = board.find((b) => b.user.id === user.id);

  return (
    <div className="page with-tabs">
      <header className="topbar">
        <h2>{group.name}</h2>
        <span className="muted small">{user.nickname}</span>
      </header>

      {tab === 'today' && <TodayTab user={user} group={group} board={board} reload={reload} goMission={() => setTab('mission')} />}
      {tab === 'record' && <RecordTab mission={me?.mission} />}
      {tab === 'mission' && <MissionTab user={user} group={group} mission={me?.mission} reload={reload} />}
      {tab === 'settings' && (
        <SettingsTab user={user} group={group} onLeaveGroup={onLeaveGroup} onSwitchUser={onSwitchUser} onLogout={onLogout} />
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
      onLeaveGroup={() => setGroup(null)}
      onSwitchUser={switchUser}
      onLogout={logout}
    />
  );
}
