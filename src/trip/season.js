// 여행 시기(12월 말 ~ 1월 초)에 맞는 곳인지 장소 이름·메모로 판단한다.
//   off    : 이 시기에는 볼 수 없는 곳 (여름 한정, 벚꽃, 연꽃 …) → "겨울에 갈 수 있는 곳만"에서 숨김
//   winter : 겨울에 더 좋은 곳 (크리스마스, 설경, 귤따기 …) → ❄️ 겨울 추천
//   null   : 계절과 상관없음
const OFF = ['여름', '벚꽃', '연꽃', '유채', '수국', '해바라기', '메밀', '코스모스', '능소화', '아가판서스',
  '청보리', '라벤더', '수박', '시즌', '봄 ', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '낙화'];
const WINTER = ['크리스마스', '트리', '11~12월', '12월', '설경', '귤따기', '감귤체험', '귤밭', '동백', '눈꽃', '1월'];

export function season(place) {
  const text = `${place.name} ${place.detail || ''}`;
  if (WINTER.some((w) => text.includes(w))) return 'winter';
  if (OFF.some((w) => text.includes(w))) return 'off';
  return null;
}
