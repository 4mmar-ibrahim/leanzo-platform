'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiDelete } from '@/lib/api';
import { useAdminStore } from '@/store/useAdminStore';

export function DeleteSubscriptionButton({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const canDelete = useAdminStore(state => state.hasPermission('subscriptions', 'delete'));
  const [deleting, setDeleting] = useState(false);

  if (!canDelete) return null;

  const deleteSubscription = async () => {
    if (!window.confirm(`حذف الاشتراك ${id}؟ هيتم إلغاء الزيارات المحجوزة وإتاحة مواعيدها. الزيارات المكتملة هتفضل في السجل.`)) return;
    setDeleting(true);
    try {
      await apiDelete(`/subscriptions/admin/${encodeURIComponent(id)}`, { isAdmin: true });
      toast.success('تم إلغاء الاشتراك وإتاحة مواعيد الزيارات الملغاة');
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
      {deleting ? 'جاري الحذف…' : 'حذف الاشتراك'}
    </button>
  );
}
