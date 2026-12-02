// 화면 모드: system(휴대폰 설정 따라가기) / light / dark. 이 기기에만 저장한다.
const KEY = 'daily-mission-theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export const getTheme = () => localStorage.getItem(KEY) || 'system';

function apply() {
  const t = getTheme();
  const dark = t === 'dark' || (t === 'system' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#15141c' : '#6c5ce7');
}

export function setTheme(t) {
  localStorage.setItem(KEY, t);
  apply();
}

/** 앱 시작 시 한 번 부른다. 휴대폰 설정이 바뀌면 따라간다 */
export function initTheme() {
  apply();
  media.addEventListener('change', apply);
}
