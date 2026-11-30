import { monthKST, nextMonthLabel } from '../lib/date';

/** 이번 달(KST)에 이미 주제를 바꿨는지. 서버 트리거와 같은 규칙을 화면에 미리 보여주기 위한 것 */
export function topicChangeStatus(mission) {
  if (!mission?.topicChangedAt) return { canChange: true };
  const changedMonth = monthKST(new Date(mission.topicChangedAt));
  if (changedMonth === monthKST()) {
    return { canChange: false, nextAvailable: nextMonthLabel(changedMonth) };
  }
  return { canChange: true };
}
