// 휴대폰 푸시 알림 (Web Push)
// - 서비스 워커(public/push-sw.js)가 앱이 꺼져 있어도 알림을 받아서 띄운다
// - 구독 정보(기기 주소와 암호 키)는 Supabase 의 push_subscriptions 에 저장한다
// - 알림 허락 창은 버튼을 직접 눌렀을 때만 띄울 수 있다 (휴대폰 규칙)
import { api } from '../api';

export const DEFAULT_PREFS = { start: true, done: true, comment: true };

const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/**
 * 이 기기에서 푸시를 쓸 수 있는지
 *   ok / mock(프로토타입) / ios-browser(아이폰 Safari 탭) / unsupported / denied(알림 차단됨)
 */
export function pushSupport() {
  if (api.mode === 'mock') return 'mock';
  const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (isIOS() && !isStandalone()) return 'ios-browser';
  if (!hasApi) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return 'ok';
}

function b64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

async function registration() {
  // 개발 서버(npm run dev)에는 서비스 워커가 없어서 기다려도 오지 않는다
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((r) => setTimeout(() => r(null), 8000)),
  ]);
  if (!reg) throw new Error('알림 기능을 준비하지 못했어요. 앱을 껐다 다시 열어 주세요');
  return reg;
}

/** 지금 이 기기의 구독 (없으면 null) */
export async function currentSubscription() {
  if (pushSupport() !== 'ok') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) || null;
}

/** 알림 켜기: 허락 받기 → 구독 → 서버에 저장 */
export async function enablePush(userId, prefs = DEFAULT_PREFS) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('알림이 허용되지 않았어요. 휴대폰 설정에서 이 앱의 알림을 켜 주세요');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const key = await api.pushPublicKey();
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  }
  await api.savePushSubscription(userId, sub.toJSON(), prefs);
  return sub;
}

/** 알림 끄기: 서버에서 지우고 구독 해제 */
export async function disablePush(userId) {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.deletePushSubscription(userId, sub.endpoint);
  await sub.unsubscribe();
}
