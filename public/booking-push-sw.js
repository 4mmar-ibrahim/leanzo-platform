self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('push', event => {
  if (!event.data) return;
  let alert;
  try {
    alert = event.data.json();
  } catch {
    return;
  }
  if (!alert || typeof alert.tag !== 'string') return;
  const path = /^\/admin\/(orders|subscriptions)\/[\w%-]+$/.test(alert.path) ? alert.path : '/admin/orders';
  event.waitUntil(self.registration.showNotification('طلب جديد على كلينزو', {
    body: 'افتح لوحة الإدارة لمراجعة الطلب.',
    tag: alert.tag,
    data: { path },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = event.notification.data?.path;
  const target = new URL(typeof path === 'string' && path.startsWith('/admin/') ? path : '/admin/orders', self.location.origin);
  event.waitUntil(self.clients.openWindow(target.href));
});
