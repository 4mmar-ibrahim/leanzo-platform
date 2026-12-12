'use client';

import type { FormEvent } from 'react';
import { Dialog } from '@/components/ui/Dialog';

export type ExpenseDraft = { id: string; date: string; amount: string; category: string; note: string; kind: 'expense' | 'income' };

export function readEntryAmount(input: string) {
  const normalized = input.trim().replace(/[٠-٩۰-۹]/g, digit =>
    String(digit.charCodeAt(0) - (digit <= '٩' ? 0x660 : 0x6f0))
  ).replace('٫', '.');
  const amount = Number(normalized);
  return /^\d+(?:\.\d{1,2})?$/.test(normalized) && amount > 0 && amount <= 1_000_000 ? amount : null;
}

export function currentLedgerDate() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo' }).format(new Date());
}

export function notifyLedgerChange() {
  try {
    localStorage.setItem('cleanzo:ledger-change', window.crypto.randomUUID());
  } catch {
    // Storage can be restricted in private browsing.
  }
}

export function EntryDialog({ draft, setDraft, saving, onClose, onSubmit, editing = false }: {
  draft: ExpenseDraft;
  setDraft: (draft: ExpenseDraft) => void;
  saving: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  editing?: boolean;
}) {
  const isIncome = draft.kind === 'income';
  return (
    <Dialog isOpen onClose={onClose} maxWidth="md"
      title={editing ? 'تعديل الحركة المالية' : isIncome ? 'تسجيل مبلغ وارد' : 'تسجيل مصروف'}>
      <form onSubmit={onSubmit} className="space-y-4">
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
          {editing && <label className="grid gap-1 text-xs font-bold">نوع الحركة
            <select className="min-h-11 rounded-lg border bg-transparent px-2" value={draft.kind}
              onChange={event => setDraft({ ...draft, kind: event.target.value === 'income' ? 'income' : 'expense' })}>
              <option value="expense">مصروف</option>
              <option value="income">مبلغ وارد</option>
            </select>
          </label>}
          <label className="grid min-w-0 gap-1 text-xs font-bold">التاريخ
            <input required type="date" dir="ltr" className="min-h-11 min-w-0 rounded-lg border bg-transparent px-2"
              value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} />
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-bold">المبلغ (ج.م)
            <input required type="text" inputMode="decimal" dir="ltr" maxLength={16}
              className="min-h-11 min-w-0 rounded-lg border bg-transparent px-2" value={draft.amount}
              onChange={event => setDraft({ ...draft, amount: event.target.value })} />
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-bold">التصنيف
            <input required maxLength={80} placeholder={isIncome ? 'مثال: إيراد إضافي' : 'عمولة أو مواصلات'} className="min-h-11 min-w-0 rounded-lg border bg-transparent px-2"
              value={draft.category} onChange={event => setDraft({ ...draft, category: event.target.value })} />
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-bold">ملاحظة اختيارية
            <input maxLength={250} className="min-h-11 min-w-0 rounded-lg border bg-transparent px-2"
              value={draft.note} onChange={event => setDraft({ ...draft, note: event.target.value })} />
          </label>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className="min-h-11 rounded-xl bg-[#0866C6] px-4 text-sm font-bold text-white disabled:opacity-50">
            {saving ? 'جاري الحفظ…' : editing ? 'حفظ التعديل' : isIncome ? 'حفظ المبلغ الوارد' : 'حفظ المصروف'}
          </button>
          <button type="button" disabled={saving} onClick={onClose} className="min-h-11 rounded-xl border px-4 text-sm font-bold">إلغاء</button>
        </div>
      </form>
    </Dialog>
  );
}
