// 휴대폰 푸시 알림을 받아서 띄우는 서비스 워커 코드
// vite.config.js 의 workbox.importScripts 로 자동 생성된 sw.js 에 붙는다.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || '데일리미션', {
      body: data.body || '새 알림이 있어요',
      icon: 'pwa-192.png',
      badge: 'pwa-192.png',
      tag: data.tag,
      data: { url: self.registration.scope },
    })
  );
});

// 알림을 누르면 열려 있는 앱으로 가고, 없으면 새로 연다
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
