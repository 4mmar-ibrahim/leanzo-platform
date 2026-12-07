'use client';

import { TimeRangeDisplay } from '@/components/common/TimeRangeDisplay';
import { TimePicker12 } from '@/components/common/TimePicker12';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { AlertCircle, ArrowRight, Calendar, CalendarOff, CheckCircle2, Clock, Eye, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { useAdminStore } from '@/store/useAdminStore';

type Rule = {
  id: string;
  date: string;
  endDate?: string;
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
const card = 'rounded-3xl border border-slate-200/80 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900';
const input = 'min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white';
const field = 'grid min-w-0 gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300';
const touch = 'min-h-11';
const labelDate = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeZone: 'UTC' });

function lastDayOfMonth(date: string) {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function newRule(): Rule {
  return { id: '', date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo' }).format(new Date()), scope: 'all', mode: 'closed' };
}

export default function BookingExceptionsPage() {
  const canEdit = useAdminStore(state => state.hasPermission('settings', 'edit'));
  const [rules, setRules] = useState<Rule[]>([]);
  const [draft, setDraft] = useState(newRule);
  const today = newRule().date;
  const savedStart = rules.find(rule => rule.id === draft.id)?.date;
  const minStart = savedStart && savedStart < today ? savedStart : today;
  const [affected, setAffected] = useState<Affected[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<'preview' | 'save' | 'delete' | null>(null);
  const working = pendingAction !== null;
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
    setPendingAction(preview ? 'preview' : 'save');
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
      setPendingAction(null);
    }
  }

  async function remove(rule: Rule) {
    if (working || !canEdit || !window.confirm(`حذف استثناء ${rule.endDate ? `من ${rule.date} إلى ${rule.endDate}` : `يوم ${rule.date}`}؟ ستُعاد الإتاحة حسب جدول العمل والاستثناءات الأخرى.`)) return;
    setPendingAction('delete');
    try {
      await apiDelete(`${endpoint}/${rule.id}`, auth);
      setRules(current => current.filter(item => item.id !== rule.id));
      if (draft.id === rule.id) { setDraft(newRule()); setAffected(null); }
      window.dispatchEvent(new Event('cleanzo:settings-updated'));
      toast.success('تم حذف الاستثناء');
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'تعذر حذف الاستثناء');
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      <header className="space-y-2">
        <Link href="/admin/settings/booking"
          className="inline-flex min-h-11 items-center gap-2 text-xs font-bold text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400">
          <ArrowRight className="size-4" aria-hidden="true" />
          العودة لقواعد الحجز والمواعيد
        </Link>
        <h1 className="text-xl font-black text-slate-900 sm:text-2xl dark:text-white">استثناءات جدول الحجز</h1>
        <p className="max-w-2xl text-xs leading-relaxed text-slate-500 sm:text-sm dark:text-slate-400">
          اختار يوم أو نطاق تواريخ لتطبيق نفس الاستثناء يوميًا بتوقيت القاهرة. الحجوزات القائمة بتفضل محفوظة.
        </p>
      </header>

      <form id="exception-form" onSubmit={submit} className={`${card} overflow-hidden`} aria-busy={working}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-2xl bg-sky-500/10 text-sky-700 dark:text-sky-400">
              <Calendar className="size-5" aria-hidden="true" />
            </span>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">{draft.id ? 'تعديل الاستثناء' : 'إضافة استثناء'}</h2>
          </div>
          {draft.id && (
            <Button type="button" variant="outline" size="sm" className={touch} disabled={working}
              onClick={() => { setDraft(newRule()); setAffected(null); }}>
              <Plus className="size-4" aria-hidden="true" /> استثناء جديد
            </Button>
          )}
        </div>

        <div className="space-y-4 p-4 sm:p-5">
          <fieldset disabled={working} className="grid min-w-0 gap-4 sm:grid-cols-3">
            <label className={field}>تطبيق الاستثناء
              <select className={input} value={draft.endDate === undefined ? 'day' : 'range'}
                onChange={event => change({ endDate: event.target.value === 'range' ? draft.date : undefined })}>
                <option value="day">يوم واحد</option>
                <option value="range">فترة من تاريخ إلى تاريخ</option>
              </select>
            </label>
            <label className={field}>{draft.endDate === undefined ? 'التاريخ' : 'من تاريخ'}
              <input className={input} type="date" dir="ltr" min={minStart} value={draft.date} required
                onChange={event => {
                  const date = event.target.value;
                  change({ date, ...(draft.endDate !== undefined && draft.endDate < date ? { endDate: date } : {}) });
                }} />
            </label>
            {draft.endDate !== undefined && (
              <div className={field}>
                <label className={field}>إلى تاريخ
                  <input className={input} type="date" dir="ltr" min={draft.date > today ? draft.date : today}
                    value={draft.endDate} required onChange={event => change({ endDate: event.target.value })} />
                </label>
                <button type="button" disabled={!draft.date || lastDayOfMonth(draft.date) < today}
                  className="min-h-11 justify-self-start rounded-lg px-2 font-bold text-sky-700 hover:bg-sky-500/10 disabled:opacity-50 dark:text-sky-400"
                  onClick={() => change({ endDate: lastDayOfMonth(draft.date) })}>
                  لحد آخر الشهر
                </button>
              </div>
            )}
            <label className={field}>القسم
              <select className={input} value={draft.scope} onChange={event => change({ scope: event.target.value as Rule['scope'] })}>
                {Object.entries(scopes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className={field}>نوع الاستثناء
              <select className={input} value={draft.mode} onChange={event => change({ mode: event.target.value as Rule['mode'] })}>
                {Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
          </fieldset>

          {draft.mode !== 'closed' && (
            <fieldset disabled={working} className="grid min-w-0 gap-4 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3 sm:grid-cols-2 dark:border-slate-700 dark:bg-slate-800/40">
              <div className={field}>
                <span>{draft.mode === 'hours' ? 'بداية العمل' : 'بداية الحجب'}</span>
                <TimePicker12 label="بداية الاستثناء" required value={draft.start ?? ''} onChange={value => change({ start: value })} />
              </div>
              <div className={field}>
                <span>{draft.mode === 'hours' ? 'نهاية العمل' : 'نهاية الحجب'}</span>
                {draft.end === '24:00'
                  ? <div className="flex min-h-28 items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200">
                      <Clock className="size-4 shrink-0" aria-hidden="true" />
                      <span>منتصف الليل</span>
                      <TimeRangeDisplay start="24:00" />
                    </div>
                  : <TimePicker12 label="نهاية الاستثناء" required value={draft.end ?? ''} onChange={value => change({ end: value })} />}
                <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700/50">
                  <input type="checkbox" className="size-4 accent-sky-600" checked={draft.end === '24:00'}
                    onChange={event => change({ end: event.target.checked ? '24:00' : '' })} />
                  النهاية عند منتصف الليل
                </label>
              </div>
            </fieldset>
          )}

          {affected && (
            <section aria-live="polite" className={affected.length
              ? 'rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
              : 'rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'}>
              {affected.length ? (
                <>
                  <p className="flex items-start gap-2 font-bold">
                    <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                    الحجوزات والزيارات المتأثرة ({affected.length}) هتفضل قائمة.
                  </p>
                  <ul className="mt-2 divide-y divide-amber-200/70 dark:divide-amber-500/25">
                    {affected.map(row => (
                      <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
                        <Link className="inline-flex min-h-11 items-center font-bold underline underline-offset-2"
                          href={row.subscriptionId ? `/admin/subscriptions/${row.subscriptionId}` : `/admin/orders/${row.id}`}>
                          <bdi dir="ltr">{row.id}</bdi>
                        </Link>
                        <span><bdi dir="ltr">{row.date}</bdi> <TimeRangeDisplay start={row.start} end={row.end} /></span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" /> لا توجد حجوزات قائمة متأثرة بهذا الاستثناء.
                </p>
              )}
            </section>
          )}
        </div>

        <div className="grid gap-2 border-t border-slate-100 bg-slate-50/60 px-4 py-4 sm:flex sm:flex-wrap sm:px-5 dark:border-slate-800 dark:bg-slate-800/35">
          <Button type="submit" value="preview" variant="outline" className={touch} isLoading={pendingAction === 'preview'} disabled={working}>
            {pendingAction !== 'preview' && <Eye className="size-4" aria-hidden="true" />}
            معاينة الحجوزات المتأثرة
          </Button>
          {canEdit && (
            <Button type="submit" value="save" className={touch} isLoading={pendingAction === 'save'} disabled={working}>
              {pendingAction !== 'save' && <Save className="size-4" aria-hidden="true" />}
              {draft.id ? 'حفظ التعديل' : 'حفظ الاستثناء'}
            </Button>
          )}
        </div>
      </form>

      <section aria-labelledby="exceptions-heading" className={`${card} overflow-hidden`} aria-busy={loading}>
        <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-4 sm:px-5 dark:border-slate-800">
          <span className="grid size-10 place-items-center rounded-2xl bg-sky-500/10 text-sky-700 dark:text-sky-400">
            <CalendarOff className="size-5" aria-hidden="true" />
          </span>
          <h2 id="exceptions-heading" className="text-sm font-bold text-slate-900 dark:text-white">الاستثناءات المحفوظة</h2>
        </div>
        {loading ? (
          <div role="status" aria-label="جاري تحميل الاستثناءات" className="space-y-3 p-5">
            <div className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5 text-sm text-rose-700 dark:text-rose-300">
            <span className="inline-flex items-center gap-2"><AlertCircle className="size-4" aria-hidden="true" />{error}</span>
            <Button type="button" variant="outline" size="sm" className={touch} onClick={load}>إعادة المحاولة</Button>
          </div>
        ) : !rules.length ? (
          <p className="px-5 py-8 text-center text-sm text-slate-500 dark:text-slate-400">لا توجد استثناءات محفوظة.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {rules.map(rule => (
              <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0 space-y-1.5">
                  <time dateTime={rule.date} className="block text-sm font-bold text-slate-900 dark:text-white">
                    {labelDate.format(new Date(`${rule.date}T00:00:00Z`))}{rule.endDate && (<> إلى {labelDate.format(new Date(`${rule.endDate}T00:00:00Z`))}</>)}
                  </time>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <span className="rounded-lg bg-sky-500/10 px-2 py-1 font-bold text-sky-700 dark:text-sky-300">{modes[rule.mode]}</span>
                    <span>{scopes[rule.scope]}</span>
                    {rule.start && <span className="inline-flex items-center gap-1"><Clock className="size-3.5" aria-hidden="true" /><TimeRangeDisplay start={rule.start} end={rule.end} /></span>}
                  </div>
                </div>
                {canEdit && (
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" size="sm" className={touch} disabled={working || (rule.endDate ?? rule.date) < today}
                      onClick={() => { setDraft(rule); setAffected(null); document.getElementById('exception-form')?.scrollIntoView({ block: 'start' }); }}>
                      <Pencil className="size-3.5" aria-hidden="true" /> تعديل
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className={`${touch} text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10`}
                      disabled={working} onClick={() => remove(rule)}>
                      <Trash2 className="size-3.5" aria-hidden="true" /> حذف
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
