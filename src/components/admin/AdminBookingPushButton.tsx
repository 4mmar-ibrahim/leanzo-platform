'use client';

import { useEffect, useState } from 'react';
import { BellRing, BellOff } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/lib/api/apiClient';

const pushApi = '/notifications/admin/push';

function decodeKey(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
}

async function registerBookingWorker() {
  const registration = await navigator.serviceWorker.register('/booking-push-sw.js', { scope: '/admin' });
  if (registration.active) return registration;
  const worker = registration.installing ?? registration.waiting;
  if (!worker) throw new Error('تعذر تشغيل إشعارات هذا الجهاز');

  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      worker.removeEventListener('statechange', check);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (worker.state === 'activated') finish();
      if (worker.state === 'redundant') finish(new Error('تعذر تشغيل إشعارات هذا الجهاز'));
    };
    const timer = setTimeout(() => finish(new Error('انتهت مهلة تفعيل الإشعارات، حاول مرة أخرى')), 15_000);
    worker.addEventListener('statechange', check);
    check();
  });
  return registration;
}

function isChromePushServiceError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError' &&
    error.message.toLowerCase().includes('push service error');
}

async function subscribeToBookingPush(manager: PushManager, publicKey: string) {
  const options = { userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) };
  try {
    return await manager.subscribe(options);
  } catch (error) {
    if (!isChromePushServiceError(error)) throw error;
    const existing = await manager.getSubscription();
    return existing ?? manager.subscribe(options);
  }
}

export function AdminBookingPushButton() {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!window.isSecureContext || !('serviceWorker' in navigator) ||
        !('PushManager' in window) || !('Notification' in window)) return;

    let active = true;
    void Promise.all([
      apiRequest<{ publicKey: string | null }>(`${pushApi}/config`, { isAdmin: true }),
      navigator.serviceWorker.getRegistration('/admin/orders').then(registration => registration?.pushManager.getSubscription()),
    ]).then(async ([config, subscription]) => {
      const status = config.publicKey && subscription && Notification.permission === 'granted'
        ? await apiRequest<{ enabled: boolean }>(`${pushApi}/device/status`, {
            method: 'POST',
            isAdmin: true,
            body: JSON.stringify({ endpoint: subscription.endpoint }),
          })
        : { enabled: false };
      if (!active) return;
      setPublicKey(config.publicKey);
      setEnabled(status.enabled);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function toggle() {
    if (!publicKey || busy) return;
    setBusy(true);
    let created: PushSubscription | undefined;
    try {
      if (enabled) {
        const registration = await navigator.serviceWorker.getRegistration('/admin/orders');
        const subscription = await registration?.pushManager.getSubscription();
        if (subscription) {
          await apiRequest(`${pushApi}/device`, {
            method: 'DELETE',
            isAdmin: true,
            body: JSON.stringify({ endpoint: subscription.endpoint }),
          });
          await subscription.unsubscribe();
        }
        setEnabled(false);
        toast.success('تم إيقاف إشعارات الطلبات على هذا الجهاز');
        return;
      }

      if (await Notification.requestPermission() !== 'granted') {
        toast.error('اسمح بالإشعارات لهذا الموقع من إعدادات Chrome');
        return;
      }
      const registration = await registerBookingWorker();
      const manager = registration.pushManager;
      let subscription = await manager.getSubscription();
      if (!subscription) {
        created = await subscribeToBookingPush(manager, publicKey);
        subscription = created;
      }
      await apiRequest(`${pushApi}/device`, {
        method: 'PUT',
        isAdmin: true,
        body: JSON.stringify(subscription.toJSON()),
      });
      setEnabled(true);
      toast.success('تم تفعيل إشعارات الطلبات على هذا الجهاز');
    } catch (error) {
      if (created) await created.unsubscribe().catch(() => {});
      if (isChromePushServiceError(error)) {
        toast.error('Chrome تعذّر عليه تسجيل الجهاز في خدمة الإشعارات. جرّب شبكة تانية واضغط تفعيل مرة أخرى.');
      } else {
        toast.error(error instanceof Error ? error.message : 'تعذر تغيير إشعارات الطلبات');
      }
    } finally {
      setBusy(false);
    }
  }

  if (!publicKey) return null;
  const Icon = enabled ? BellOff : BellRing;
  return (
    <button type="button" onClick={toggle} disabled={busy} aria-pressed={enabled}
      className="mb-3 inline-flex min-h-11 items-center gap-2 rounded-xl border border-sky-500/30 px-3 text-xs font-bold text-sky-700 hover:bg-sky-500/10 disabled:opacity-50 dark:text-sky-300">
      <Icon className="size-4" aria-hidden="true" />
      {enabled ? 'إيقاف إشعارات الطلبات على هذا الجهاز' : 'تفعيل إشعارات الطلبات على هذا الجهاز'}
    </button>
  );
}
