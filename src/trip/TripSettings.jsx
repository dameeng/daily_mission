// =====================================================================
// ⚙️ 여행방 설정 탭: 미션 그룹 설정처럼 초대코드 · 사람 관리 · 나가기
//   방장은 여행방 이름 바꾸기, 방장 넘기기, 내보내기를 할 수 있다
// =====================================================================
import { useState } from 'react';
import { api } from '../api';

function Avatar({ name }) {
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return <div className="avatar" style={{ background: `hsl(${hue} 65% 55%)` }}>{name.slice(0, 1)}</div>;
}

export default function TripSettings({ user, trip, infos, nameOf, onTripChange, onReload, onLeft, onExit, renderGuide }) {
  const [view, setView] = useState('main');
  const [copied, setCopied] = useState(false);
  const [editName, setEditName] = useState(null); // 이름 바꾸는 중이면 입력값
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isOwner = trip.ownerId === user.id;

  // 버튼을 누르는 동안 다시 못 누르게 하고, 오류는 아래에 보여 준다
  const go = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(trip.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('복사하지 못했어요. 코드를 길게 눌러 복사해 주세요');
    }
  };

  const rename = () => go(async () => {
    onTripChange(await api.renameTrip(user.id, trip.id, editName));
    setEditName(null);
  });

  const transfer = (m) => go(async () => {
    if (!window.confirm(`${nameOf(m.userId)}님에게 방장을 넘길까요?\n넘기면 나는 일반 사람이 돼요.`)) return;
    onTripChange(await api.transferTripOwner(user.id, trip.id, m.userId));
  });

  const kick = (m) => go(async () => {
    if (!window.confirm(`${nameOf(m.userId)}님을 여행방에서 내보낼까요?\n그 사람이 고른 곳은 지워지고, 일정과 채팅은 남아요.`)) return;
    await api.kickTripMember(user.id, trip.id, m.userId);
    await onReload();
  });

  const leave = () => go(async () => {
    if (!window.confirm(`'${trip.name}'에서 나갈까요?\n내가 고른 곳은 지워지고, 일정과 채팅은 남아요. 초대코드로 다시 들어올 수 있어요.`)) return;
    await api.leaveTrip(user.id, trip.id);
    onLeft();
  });

  if (view === 'guide') return renderGuide(() => setView('main'));

  return (
    <>
      <button className="row-btn card personal-link" onClick={() => setView('guide')}>
        <span>📖 사용법 · 규칙 <span className="muted small">🍊 제주 여행은 맨 아래에 있어요</span></span>
        <span className="muted">›</span>
      </button>

      <section className="card stack">
        {editName === null ? (
          <div className="trip-room-title">
            <h3>{trip.name}</h3>
            {isOwner && <button className="btn small" onClick={() => setEditName(trip.name)}>이름 바꾸기</button>}
          </div>
        ) : (
          <div className="trip-room-title">
            <input value={editName} maxLength={30} autoFocus onChange={(e) => setEditName(e.target.value)} />
            <button className="btn small primary" disabled={busy} onClick={rename}>저장</button>
            <button className="btn small" onClick={() => setEditName(null)}>취소</button>
          </div>
        )}
        <div className="invite">
          <span className="muted small">여행 초대코드</span>
          <b className="code">{trip.inviteCode}</b>
          <button className="btn small" onClick={copy}>{copied ? '복사됨' : '복사'}</button>
        </div>
        <p className="muted small">코드를 받은 친구는 그룹 선택 화면의 <b>초대코드로 참여</b>에 넣으면 들어와요. 미션 그룹이 달라도 괜찮아요.</p>
        <button className="btn" onClick={onExit}>다른 그룹 · 여행방 보기</button>
      </section>

      <section className="card">
        <h3>함께 가는 사람 {infos.length}명</h3>
        {isOwner && <p className="muted small hint-line">방장은 이름을 바꾸고, 사람을 내보내거나 방장을 넘길 수 있어요</p>}
        {infos.map((m) => (
          <div key={m.userId} className="member-row">
            <Avatar name={nameOf(m.userId)} />
            <div className="member-info">
              <div className="name">
                {nameOf(m.userId)}{m.userId === trip.ownerId && <span className="owner" title="방장">👑 방장</span>}
                {m.userId === user.id && <span className="muted small"> (나)</span>}
              </div>
              <div className="muted small">
                {m.name && m.name !== m.nickname ? `닉네임 ${m.nickname} · ` : ''}
                {m.arriveAt && m.leaveAt ? `${Number(m.arriveAt.slice(5, 7))}/${Number(m.arriveAt.slice(8, 10))} ~ ${Number(m.leaveAt.slice(5, 7))}/${Number(m.leaveAt.slice(8, 10))}` : '여행 날짜 아직 안 정함'}
              </div>
            </div>
            {isOwner && m.userId !== user.id && (
              <div className="member-actions">
                <button className="btn small" disabled={busy} onClick={() => transfer(m)}>방장 넘기기</button>
                <button className="btn small danger" disabled={busy} onClick={() => kick(m)}>내보내기</button>
              </div>
            )}
          </div>
        ))}
        <p className="muted small">여행에서 쓸 이름과 날짜는 📅 일정 탭의 <b>내 여행 정보</b>에서 바꿔요.</p>
      </section>

      {error && <div className="error">{error}</div>}

      <section className="card stack">
        <button className="btn danger" disabled={busy} onClick={leave}>이 여행방 나가기</button>
      </section>
    </>
  );
}
