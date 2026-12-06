// 앱 이름을 데일리미션 → 우리끼리로 바꾸면서, 이 휴대폰에 저장된 값의 이름도 바꿨다.
// 예전 이름(daily-mission-...)으로 저장된 값이 있으면 새 이름(woorikkiri-...)으로 한 번 옮긴다.
// 그래서 다크 모드 설정이나 "새 댓글 확인한 시각" 같은 것이 그대로 남는다.
const OLD = 'daily-mission-';
const NEW = 'woorikkiri-';

export function renameStorage() {
  try {
    const oldKeys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(OLD)) oldKeys.push(k);
    }
    for (const k of oldKeys) {
      const nk = NEW + k.slice(OLD.length);
      if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k));
      localStorage.removeItem(k);
    }
  } catch {
    // 저장 공간을 못 쓰는 브라우저면 그냥 넘어간다
  }
}
