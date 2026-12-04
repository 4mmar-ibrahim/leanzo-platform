'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { useAdminStore } from '@/store/useAdminStore';

type Rule = {
  id: string;
  date: string;
  scope: 'all' | 'car' | 'home';
  mode: 'closed' | 'blocked' | 'hours';
  start?: string;
  end?: string;
};
type Affected = { id: string; subscriptionId: string | null; date: string; start: string; end: string };
type RuleResult = { rule: Rule; affected: Affected[] };

const endpoint = '/settings/admin/booking-exceptions';
const auth = { isAdmin: true };
const scopes = { all: 'كل الأقسام', car: 'السيارات', home: 'المنازل' };
const modes = { closed: 'إغلاق اليوم بالكامل', blocked: 'حجب فترة', hours: 'تقصير ساعات العمل' };
const input = 'min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm';
const action = 'min-h-11 rounded-lg border border-border px-3 text-sm font-semibold disabled:opacity-50';

function newRule(): Rule {
  return { id: '', date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo' }).format(new Date()), scope: 'all', mode: 'closed' };
}

export default function BookingExceptionsPage() {
  const canEdit = useAdminStore(state => state.hasPermission('settings', 'edit'));
  const [rules, setRules] = useState<Rule[]>([]);
  const [draft, setDraft] = useState(newRule);
  const [affected, setAffected] = useState<Affected[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await apiGet<Rule[]>(endpoint, auth);
      setRules(data);
    } catch {
      setError('تعذر تحميل استثناءات جدول الحجز');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function change(values: Partial<Rule>) {
    setDraft(current => ({ ...current, ...values }));
    setAffected(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working) return;
    const preview = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview';
    if (!preview && !canEdit) return;
    setWorking(true);
    try {
      if (preview) {
        const { data } = await apiPost<{ affected: Affected[] }>(`${endpoint}/preview`, draft, auth);
        setAffected(data.affected);
        return;
      }
      const { data } = draft.id
        ? await apiPut<RuleResult>(`${endpoint}/${draft.id}`, draft, auth)
        : await apiPost<RuleResult>(endpoint, draft, auth);
      setDraft(data.rule);
      setAffected(data.affected);
      setRules(current => [...current.filter(rule => rule.id !== data.rule.id), data.rule].sort((a, b) => a.date.localeCompare(b.date)));
      window.dispatchEvent(new Event('cleanzo:settings-updated'));
      toast.success('تم حفظ استثناء الحجز');
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'تعذر تنفيذ العملية');
    } finally {
      setWorking(false);
    }
  }

  async function remove(rule: Rule) {
    if (working || !canEdit || !window.confirm(`حذف استثناء يوم ${rule.date}؟ ستُعاد الإتاحة حسب جدول العمل والاستثناءات الأخرى.`)) return;
    setWorking(true);
    try {
      await apiDelete(`${endpoint}/${rule.id}`, auth);
      setRules(current => current.filter(item => item.id !== rule.id));
      if (draft.id === rule.id) { setDraft(newRule()); setAffected(null); }
      window.dispatchEvent(new Event('cleanzo:settings-updated'));
      toast.success('تم حذف الاستثناء');
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'تعذر حذف الاستثناء');
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      <header>
        <Link href="/admin/settings/booking" className="text-sm font-semibold text-primary">قواعد الحجز والمواعيد</Link>
        <h1 className="mt-2 text-2xl font-black">استثناءات جدول الحجز</h1>
        <p className="mt-1 text-sm text-muted-foreground">حدد تاريخًا وفترة بتوقيت القاهرة. الاستثناء يمنع الحجوزات الجديدة ويُبقي الحجوزات القائمة.</p>
      </header>
      <form onSubmit={submit} className="space-y-4 rounded-2xl border border-border bg-card p-4">
        <fieldset disabled={working} className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm">التاريخ
            <input className={input} type="date" dir="ltr" min={newRule().date} value={draft.date} required onChange={event => change({ date: event.target.value })} />
          </label>
          <label className="grid gap-1 text-sm">القسم
            <select className={input} value={draft.scope} onChange={event => change({ scope: event.target.value as Rule['scope'] })}>
              {Object.entries(scopes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">نوع الاستثناء
            <select className={input} value={draft.mode} onChange={event => change({ mode: event.target.value as Rule['mode'] })}>
              {Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {draft.mode !== 'closed' && <>
            <label className="grid gap-1 text-sm">{draft.mode === 'hours' ? 'بداية العمل' : 'بداية الحجب'}
              <input className={input} type="time" dir="ltr" required value={draft.start ?? ''} onChange={event => change({ start: event.target.value })} />
            </label>
            <label className="grid gap-1 text-sm">{draft.mode === 'hours' ? 'نهاية العمل' : 'نهاية الحجب'}
              {draft.end === '24:00'
                ? <span className="flex min-h-11 items-center">منتصف الليل</span>
                : <input className={input} type="time" dir="ltr" required value={draft.end ?? ''} onChange={event => change({ end: event.target.value })} />}
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm sm:self-end">
              <input type="checkbox" checked={draft.end === '24:00'} onChange={event => change({ end: event.target.checked ? '24:00' : '' })} />
              النهاية عند منتصف الليل
            </label>
          </>}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" value="preview" disabled={working} className={action}>معاينة الحجوزات المتأثرة</button>
          {canEdit && <button type="submit" value="save" disabled={working} className={`${action} bg-primary text-primary-foreground`}>{draft.id ? 'حفظ التعديل' : 'حفظ الاستثناء'}</button>}
          {draft.id && <button type="button" disabled={working} className={action} onClick={() => { setDraft(newRule()); setAffected(null); }}>استثناء جديد</button>}
        </div>
        {affected && (
          <section aria-live="polite" className="rounded-xl border border-border p-3 text-sm">
            {affected.length ? (
              <>
                <p className="font-semibold">تنبيه. {affected.length} حجز أو زيارة داخل الفترة المتأثرة، وستظل قائمة.</p>
                <ul className="mt-2 space-y-1">
                  {affected.map(row => (
                    <li key={row.id}>
                      <Link className="text-primary underline" href={row.subscriptionId ? `/admin/subscriptions/${row.subscriptionId}` : `/admin/orders/${row.id}`}>
                        {row.id}
                      </Link>{' '}
                      <bdi dir="ltr">{row.date} {row.start}–{row.end}</bdi>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p>لا توجد حجوزات قائمة متأثرة بهذا الاستثناء.</p>}
          </section>
        )}
      </form>

      <section aria-labelledby="exceptions-heading" className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h2 id="exceptions-heading" className="font-bold">الاستثناءات المحفوظة</h2>
        {loading ? <div aria-label="جاري التحميل" className="h-14 animate-pulse rounded-lg bg-muted" /> : error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            {error} <button type="button" className={action} onClick={load}>إعادة المحاولة</button>
          </div>
        ) : !rules.length ? <p className="text-sm text-muted-foreground">لا توجد استثناءات محفوظة.</p> : (
          <ul className="divide-y divide-border">
            {rules.map(rule => (
              <li key={rule.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <bdi dir="ltr" className="font-semibold">{rule.date}</bdi>
                  <span>{scopes[rule.scope]} · {modes[rule.mode]}</span>
                  {rule.start && <bdi dir="ltr">{rule.start}–{rule.end}</bdi>}
                </div>
                {canEdit && <div className="flex gap-2">
                  <button type="button" className={action} disabled={working || rule.date < newRule().date} onClick={() => { setDraft(rule); setAffected(null); }}>تعديل</button>
                  <button type="button" className={`${action} text-rose-600`} disabled={working} onClick={() => remove(rule)}>حذف</button>
                </div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
