'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiDelete } from '@/lib/api';
import { useAdminStore } from '@/store/useAdminStore';

export function DeleteSubscriptionButton({ id, cancelled, onDeleted, visit = false }: { id: string; cancelled: boolean; onDeleted: () => void; visit?: boolean }) {
  const canDelete = useAdminStore(state => state.hasPermission('subscriptions', 'delete'));
  const [deleting, setDeleting] = useState(false);

  if (!canDelete || (visit && !cancelled)) return null;

  const deleteSubscription = async () => {
    const message = visit
      ? `حذف زيارة الاشتراك الملغية ${id} نهائياً؟`
      : cancelled
      ? `حذف الاشتراك الملغي ${id} وزياراته الملغية نهائياً من قاعدة البيانات؟`
      : `إلغاء الاشتراك ${id} وإتاحة مواعيد زياراته المحجوزة؟`;
    if (!window.confirm(message)) return;
    setDeleting(true);
    try {
      const path = visit ? 'visits/' : '';
      const query = cancelled && !visit ? '?permanent=true' : '';
      const { data } = await apiDelete<{ deleted?: boolean; status?: string }>(
        `/subscriptions/admin/${path}${encodeURIComponent(id)}${query}`,
        { isAdmin: true }
      );
      if (cancelled && data?.deleted !== true) {
        throw new Error('الخادم لم يؤكد الحذف النهائي. حدّث القائمة وتحقق من حالة السجل.');
      }
      if (!cancelled && data?.status !== 'cancelled') {
        throw new Error('الخادم لم يؤكد إلغاء الاشتراك.');
      }
      toast.success(visit ? 'تم حذف الزيارة الملغية نهائياً' : cancelled ? 'تم حذف الاشتراك الملغي نهائياً' : 'تم إلغاء الاشتراك وإتاحة مواعيد الزيارات الملغاة');
      onDeleted();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر حذف الاشتراك');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={deleteSubscription}
      disabled={deleting}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold text-rose-700 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-400"
    >
      <Trash2 className="size-4" aria-hidden="true" />
      {deleting ? 'جاري التنفيذ…' : cancelled ? 'حذف نهائي' : 'إلغاء الاشتراك'}
    </button>
  );
}
