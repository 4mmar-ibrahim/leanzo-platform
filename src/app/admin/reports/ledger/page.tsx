'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { BookOpen, Lock, Unlock, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { EntryDialog, currentLedgerDate, notifyLedgerChange, readEntryAmount, type ExpenseDraft } from '@/components/admin/EntryDialog';
import { Dialog } from '@/components/ui/Dialog';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '@/lib/api';
import { hasPermission } from '@/lib/permissions';
import { useAdminStore } from '@/store/useAdminStore';

type Entry = Omit<ExpenseDraft, 'amount' | 'note'> & { amount: number; note: string | null; reversedAt: string | null };
type Ledger = { entries: Entry[]; page: number; totalPages: number; closedDays: string[] };
const adminOptions = { isAdmin: true };
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-bold disabled:opacity-50 dark:border-[#133B61]';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0866C6] px-4 text-sm font-bold text-white disabled:opacity-50';

export default function OperatingLedgerPage() {
  const admin = useAdminStore(state => state.currentAdmin);
  const canView = hasPermission(admin, 'reports.view');
  const canEdit = hasPermission(admin, 'reports.edit');
  const [date, setDate] = useState('');
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<{ draft: ExpenseDraft; editing: boolean } | null>(null);
  const [confirm, setConfirm] = useState<{ message: string; action: () => Promise<unknown>; success: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const closed = !!date && !!ledger?.closedDays.includes(date);
  const refresh = () => setVersion(value => value + 1);

  useEffect(() => {
    if (!canView) return;
    let active = true;
    const query = new URLSearchParams({ page: String(page) });
    if (date) query.set('date', date);
    setFailed(false);
    setLedger(null);
    void apiGet<Ledger>(`/reports/entries?${query}`, { ...adminOptions, cache: 'no-store' })
      .then(({ data }) => { if (active) setLedger(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [canView, date, page, version]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'cleanzo:ledger-change') setVersion(value => value + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  async function mutate(action: () => Promise<unknown>, success: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
      setForm(null);
      setConfirm(null);
      refresh();
      notifyLedgerChange();
      toast.success(success);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'تعذر تنفيذ الإجراء');
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  function chooseDate(value: string) {
    setLedger(null);
    setDate(value);
    setPage(1);
    refresh();
  }

  function create(kind: ExpenseDraft['kind']) {
    setForm({ editing: false, draft: {
      id: window.crypto.randomUUID(), date: date || currentLedgerDate(), kind, amount: '', category: '', note: '',
    } });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const amount = readEntryAmount(form.draft.amount);
    if (amount === null) {
      toast.error('أدخل مبلغًا موجبًا بحد أقصى خانتين عشريتين');
      return;
    }
    const payload = { ...form.draft, amount };
    void mutate(async () => {
      if (form.editing) await apiPatch(`/reports/entries/${form.draft.id}`, payload, adminOptions);
      else await apiPost('/reports/entries', payload, adminOptions);
      if (date && date !== payload.date) chooseDate(payload.date);
    }, form.editing ? 'تم حفظ التعديل' : 'تم تسجيل الحركة');
  }

  function changeDay() {
    const nextClosed = !closed;
    setConfirm({
      message: nextClosed ? `قفل يوم ${date} يمنع تسجيل الحركات اليدوية أو تعديلها في هذا التاريخ حتى تعيد فتحه.` : `إعادة فتح يوم ${date} تسمح بتسجيل الحركات اليدوية وتعديلها.`,
      action: () => apiPut(`/reports/ledger-days/${date}`, { closed: nextClosed }, adminOptions),
      success: nextClosed ? 'تم قفل اليوم' : 'تمت إعادة فتح اليوم',
    });
  }

  function changeEntry(entry: Entry, deleting: boolean) {
    const endpoint = `/reports/entries/${encodeURIComponent(entry.id)}`;
    setConfirm(deleting ? {
      message: 'سيتم حذف هذه الحركة نهائيًا من السجل وإعادة حساب التقارير. لا يمكن استعادتها من السجل.',
      action: () => apiDelete(endpoint, adminOptions),
      success: 'تم حذف الحركة نهائيًا',
    } : {
      message: entry.reversedAt ? 'ستعود الحركة إلى حسابات التقارير.' : 'ستظل الحركة في السجل بحالة «تم التراجع» وتُستبعد من حسابات التقارير.',
      action: () => apiPatch(endpoint, { reversed: !entry.reversedAt }, adminOptions),
      success: entry.reversedAt ? 'تمت إعادة اعتماد الحركة' : 'تم التراجع عن الحركة',
    });
  }

  if (!canView) return <p className="p-4">سجل الحركات متاح للمستخدمين بصلاحية عرض التقارير.</p>;

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-[#133B61] dark:bg-[#082845] sm:p-6">
        <div className="flex min-w-0 items-start gap-3">
          <span className="rounded-xl bg-sky-500/10 p-3 text-sky-600 dark:text-sky-300"><BookOpen size={22} /></span>
          <div>
            <h1 className="text-xl font-black sm:text-2xl">سجل الحركات المالية</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">المصاريف والمبالغ الواردة المسجّلة يدويًا</p>
          </div>
        </div>
        <Link href="/admin/reports" className={button}>التقارير</Link>
      </header>
      <section aria-label="تصفية الحركات وإدارة اليوم" className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-4 dark:border-[#133B61] dark:bg-[#082845]">
        <label className="grid gap-1 text-sm font-bold">تاريخ الحركة
          <input type="date" dir="ltr" value={date} onChange={event => chooseDate(event.target.value)} className={button} />
        </label>
        <button type="button" className={button} onClick={() => chooseDate(currentLedgerDate())}>اليوم</button>
        <button type="button" className={button} onClick={() => chooseDate('')}>كل التواريخ</button>
        {date && ledger && <>
          <span className="self-center rounded-full bg-slate-500/10 px-3 py-1 text-xs font-bold">{closed ? 'يوم مقفل' : 'يوم مفتوح'}</span>
          {canEdit && <button type="button" onClick={changeDay} className={button}>
            {closed ? <Unlock size={16} /> : <Lock size={16} />}{closed ? 'إعادة فتح اليوم' : 'قفل اليوم'}
          </button>}
        </>}
        {canEdit && !closed && <>
          <button type="button" className={primary} onClick={() => create('expense')}>تسجيل مصروف</button>
          <button type="button" className={button} onClick={() => create('income')}>تسجيل مبلغ وارد</button>
        </>}
      </section>
      {failed ? <p role="alert" className="p-4">تعذر تحميل السجل. <button className={button} onClick={refresh}>إعادة المحاولة</button></p>
        : !ledger ? <div role="status" aria-label="جاري تحميل السجل" className="h-32 animate-pulse rounded-2xl bg-slate-200 dark:bg-[#082845]" />
        : ledger.entries.length === 0 ? <p className="rounded-2xl border p-5 text-sm">لا توجد حركات مالية في الفترة المحددة.</p>
        : <ul className="grid gap-3 lg:grid-cols-2">
          {ledger.entries.map(entry => {
            const locked = ledger.closedDays.includes(entry.date);
            const income = entry.kind === 'income';
            return <li key={entry.id} className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-[#133B61] dark:bg-[#082845]">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="break-words font-black">{entry.category}</h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-300"><bdi dir="ltr">{entry.date}</bdi> · {income ? 'مبلغ وارد' : 'مصروف'}</p>
                </div>
                <bdi dir="ltr" className={income ? 'font-black text-emerald-600 dark:text-emerald-300' : 'font-black text-rose-700 dark:text-rose-300'}>
                  {income ? '+' : '−'}{entry.amount.toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ج.م
                </bdi>
              </div>
              {entry.note && <p className="break-words text-sm">{entry.note}</p>}
              {entry.reversedAt && <p className="text-xs font-bold text-amber-700 dark:text-amber-300">تم التراجع</p>}
              {locked ? <button type="button" className={button} onClick={() => chooseDate(entry.date)}><Lock size={15} /> عرض اليوم المقفل</button>
                : canEdit && <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 dark:border-[#133B61]">
                  <button type="button" className={button} onClick={() => setForm({ editing: true, draft: { id: entry.id, kind: entry.kind, date: entry.date, category: entry.category, amount: String(entry.amount), note: entry.note ?? '' } })}><Pencil size={15} /> تعديل</button>
                  <button type="button" className={button} onClick={() => changeEntry(entry, false)}><RotateCcw size={15} /> {entry.reversedAt ? 'إعادة اعتماد' : 'تراجع'}</button>
                  <button type="button" className={`${button} text-rose-700 dark:text-rose-300`} onClick={() => changeEntry(entry, true)}><Trash2 size={15} /> حذف نهائي</button>
                </div>}
            </li>;
          })}
        </ul>}
      {ledger && ledger.totalPages > 1 && <nav aria-label="صفحات السجل" className="flex items-center justify-center gap-3 text-sm">
        <button className={button} disabled={ledger.page <= 1} onClick={() => setPage(ledger.page - 1)}>السابق</button>
        <bdi>{ledger.page} / {ledger.totalPages}</bdi>
        <button className={button} disabled={ledger.page >= ledger.totalPages} onClick={() => setPage(ledger.page + 1)}>التالي</button>
      </nav>}
      {form && <EntryDialog draft={form.draft} editing={form.editing} saving={busy} onSubmit={save}
        onClose={() => { if (!busy) setForm(null); }} setDraft={draft => setForm({ ...form, draft })} />}
      {confirm && <Dialog isOpen maxWidth="md" title="تأكيد الإجراء" onClose={() => { if (!busy) setConfirm(null); }}>
        <p className="mb-4 text-sm">{confirm.message}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy} onClick={() => void mutate(confirm.action, confirm.success)}>{busy ? 'جاري التنفيذ…' : 'تأكيد'}</button>
          <button type="button" className={button} disabled={busy} onClick={() => setConfirm(null)}>إلغاء</button>
        </div>
      </Dialog>}
    </div>
  );
}
