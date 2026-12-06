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
  const isSubscription = path.startsWith('/admin/subscriptions/');
  const title = isSubscription ? 'اشتراك جديد على كلينزو' : 'طلب حجز جديد على كلينزو';
  event.waitUntil(self.registration.showNotification(title, {
    body: isSubscription ? 'اضغط لفتح تفاصيل الاشتراك في لوحة الإدارة.' : 'اضغط لفتح تفاصيل الحجز في لوحة الإدارة.',
    icon: '/icon.png',
    silent: false,
    tag: alert.tag,
    renotify: false,
    data: { path },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = event.notification.data?.path;
  const target = new URL(typeof path === 'string' && path.startsWith('/admin/') ? path : '/admin/orders', self.location.origin);
  event.waitUntil(self.clients.openWindow(target.href));
});
