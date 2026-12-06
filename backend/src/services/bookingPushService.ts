import webpush from 'web-push';
import prisma from '../config/prisma.js';

const minute = 60_000;
const maxAge = 24 * 60 * minute;

export function getBookingPushConfig() {
  const publicKey = process.env.WEB_PUSH_PUBLIC_KEY?.trim();
  const privateKey = process.env.WEB_PUSH_PRIVATE_KEY?.trim();
  const subject = process.env.WEB_PUSH_SUBJECT?.trim();
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export async function queueBookingPush(eventId: string, path: string) {
  if (!getBookingPushConfig()) return;
  try {
    const devices = await prisma.adminPushDevice.findMany({
      where: { admin: { status: 'active' } },
      select: { endpoint: true },
    });
    if (devices.length) {
      await prisma.adminPushDelivery.createMany({
        data: devices.map(({ endpoint }) => ({ endpoint, eventId, path })),
        skipDuplicates: true,
      });
    }
  } catch {
    // Failure to queue an alert must never turn a persisted booking into a failed response.
    console.warn('[BookingPush] Could not queue booking alert');
  }
}

async function sendDueBookingPush() {
  const vapidDetails = getBookingPushConfig();
  if (!vapidDetails) return;
  const now = new Date();
  await prisma.adminPushDelivery.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - maxAge) } } });
  const pending = await prisma.adminPushDelivery.findMany({
    where: { sentAt: null, dueAt: { lte: now } },
    orderBy: { dueAt: 'asc' },
    take: 10,
    include: { device: { include: { admin: { select: { status: true } } } } },
  });

  await Promise.all(pending.map(async delivery => {
    const key = { endpoint: delivery.endpoint, eventId: delivery.eventId };
    const lease = new Date(now.getTime() + minute);
    const claimed = await prisma.adminPushDelivery.updateMany({
      where: { ...key, sentAt: null, dueAt: delivery.dueAt },
      data: { dueAt: lease, attempts: { increment: 1 } },
    });
    if (!claimed.count) return;
    const currentClaim = { ...key, dueAt: lease };
    if (delivery.device.admin.status !== 'active') {
      await prisma.adminPushDelivery.deleteMany({ where: currentClaim });
      return;
    }

    const { endpoint, p256dh, auth } = delivery.device;
    try {
      await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify({
        tag: delivery.eventId,
        path: delivery.path,
      }), { vapidDetails, TTL: 3600, urgency: 'high', timeout: 10_000 });
      await prisma.adminPushDelivery.updateMany({ where: currentClaim, data: { sentAt: new Date() } });
    } catch (error) {
      const status = (error as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await prisma.adminPushDevice.deleteMany({ where: { endpoint, p256dh, auth } });
      } else {
        const delay = Math.min(2 ** delivery.attempts, 60) * minute;
        await prisma.adminPushDelivery.updateMany({
          where: currentClaim,
          data: { dueAt: new Date(Date.now() + delay) },
        });
      }
    }
  }));
}

export function startBookingPushWorker() {
  if (!getBookingPushConfig()) return () => {};
  const run = () => { void sendDueBookingPush().catch(() => console.warn('[BookingPush] Delivery batch failed')); };
  run();
  const timer = setInterval(run, 5_000);
  return () => clearInterval(timer);
}
