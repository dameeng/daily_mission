// =====================================================================
// 💬 채팅 탭: 여행 그룹 단톡방. 장소를 카드로 보낼 수 있고, 일정이 바뀌면 안내 줄이 자동으로 남는다.
// 실제 서비스는 Supabase Realtime 으로 새 메시지를 바로 받는다 (알림은 보내지 않는다).
// =====================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { CAT, searchPlaces } from './common';

const kst = (iso, opt) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', ...opt });
const timeOf = (iso) => kst(iso, { hour: '2-digit', minute: '2-digit', hour12: false });
const dateOf = (iso) => kst(iso, { month: 'long', day: 'numeric', weekday: 'short' });

export default function TripChat({ user, groupId, nameOf, places, onOpenPlace }) {
  const [msgs, setMsgs] = useState(null);
  const [text, setText] = useState('');
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bottom = useRef(null);
  const byId = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  const found = useMemo(() => searchPlaces(places, q), [places, q]);

  // 처음에 지난 메시지를 불러오고, 그다음부터는 새 메시지만 받는다 (같은 id 는 한 번만)
  useEffect(() => {
    let alive = true;
    const add = (m) => setMsgs((xs) => (xs && !xs.some((x) => x.id === m.id) ? [...xs, m] : xs));
    api.tripMessages(groupId).then((xs) => alive && setMsgs(xs)).catch((e) => setError(e.message));
    const stop = api.subscribeTripMessages(groupId, add);
    return () => { alive = false; stop(); };
  }, [groupId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [msgs?.length]);

  const send = async (place) => {
    const body = text.trim() || (place ? `📍 ${place.name}` : '');
    if (!body) return setError('메시지를 입력해 주세요');
    setBusy(true);
    setError('');
    try {
      await api.sendTripMessage(user.id, groupId, body, place?.id);
      setText('');
      setPicking(false);
      setQ('');
      // Realtime 이 늦거나 끊겨도 내 메시지는 바로 보이게 한 번 더 불러온다
      const xs = await api.tripMessages(groupId);
      setMsgs(xs);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!msgs) return <div className="center-text muted">{error || '채팅을 불러오는 중…'}</div>;

  return (
    <>
      <section className="trip-chat">
        {msgs.length === 0 && (
          <p className="muted small center-text">아직 메시지가 없어요. 여행 이야기를 시작해 보세요. 📍 버튼으로 장소를 보낼 수 있어요.</p>
        )}
        {msgs.map((m, i) => {
          const newDay = i === 0 || dateOf(msgs[i - 1].createdAt) !== dateOf(m.createdAt);
          const mine = m.userId === user.id && m.kind === 'text';
          const p = m.placeId && byId.get(m.placeId);
          const sameAuthor = i > 0 && msgs[i - 1].userId === m.userId && msgs[i - 1].kind === 'text' && !newDay;
          return (
            <div key={m.id} className="stack" style={{ gap: 4 }}>
              {newDay && <div className="trip-chat-date">{dateOf(m.createdAt)}</div>}
              {m.kind === 'system' ? (
                <div className="trip-chat-system">{m.body}</div>
              ) : (
                <div className={`trip-msg ${mine ? 'mine' : ''}`}>
                  {!mine && !sameAuthor && <span className="trip-msg-name">{m.userId ? nameOf(m.userId) : '나간 사람'}</span>}
                  <div className="trip-msg-line">
                    <div className="trip-bubble">
                      {p && (
                        <button className="trip-place-card" onClick={() => onOpenPlace(p)}>
                          <b>{CAT[p.cat].icon} {p.name}</b>
                          <span className="muted small">{p.region} · {CAT[p.cat].label}</span>
                          <span className="small trip-place-go">지도에서 보기 ›</span>
                        </button>
                      )}
                      {!(p && m.body === `📍 ${p.name}`) && <span className="trip-msg-body">{m.body}</span>}
                    </div>
                    <span className="trip-msg-time">{timeOf(m.createdAt)}</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        <div ref={bottom} />
      </section>

      <div className="trip-chat-input">
        {picking && (
          <div className="stack trip-chat-pick">
            <input type="search" autoFocus placeholder="보낼 장소 이름 (예: 델문도)" value={q} onChange={(e) => setQ(e.target.value)} />
            {found.map((p) => (
              <button key={p.id} className="trip-drop-item trip-find-row" disabled={busy} onClick={() => send(p)}>
                <span>{CAT[p.cat].icon} {p.name}</span><span className="muted small">{p.region}</span>
              </button>
            ))}
            {q.trim() && found.length === 0 && <p className="muted small">목록에 없는 장소예요.</p>}
          </div>
        )}
        {error && <div className="error small">{error}</div>}
        <form className="trip-chat-row" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <button type="button" className={`chip ${picking ? 'on' : ''}`} aria-label="장소 보내기" onClick={() => setPicking((x) => !x)}>📍</button>
          <input value={text} maxLength={1000} placeholder="메시지 보내기" onChange={(e) => { setText(e.target.value); setError(''); }} />
          <button className="btn primary small" disabled={busy || !text.trim()}>보내기</button>
        </form>
      </div>
    </>
  );
}
