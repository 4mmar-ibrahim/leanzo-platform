'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { TimeRangeDisplay } from '@/components/common/TimeRangeDisplay';
import { getCategoryDisplayName } from '@/lib/services/categoryUtils';
import { cleanzoApi } from '@/lib/api/cleanzoApi';
import type { Order, Service } from '@/types';

type Item = { serviceId: string; packageId?: string; addonIds: string[]; title?: string };
type Quote = { finalPrice: number; discount: number; beforeDiscount: number; scheduledStart?: string; scheduledEnd?: string; totalOccupiedMinutes?: number };

function initialItems(order: Order): Item[] {
  const snapshot = order.serviceSnapshot as (Service & { services?: Array<{
    serviceId?: string; id?: string; title?: string; packageId?: string;
    packageSnapshot?: { id?: string }; addons?: Array<{ id: string }>;
  }> }) | undefined;
  const items = snapshot?.services || order.metadata?.services;
  if (Array.isArray(items) && items.length) {
    return items.map(item => ({
      serviceId: item.serviceId || item.id,
      title: item.title,
      packageId: item.packageId || item.packageSnapshot?.id,
      addonIds: Array.isArray(item.addons) ? item.addons.map((addon: { id: string }) => addon.id) : [],
    }));
  }
  return [{ serviceId: order.serviceId, title: snapshot?.title ?? order.service?.title,
    packageId: order.packageId || order.packageSnapshot?.id, addonIds: order.addons?.map(addon => addon.id) ?? [] }];
}

const addressFields = [
  ['governorate', 'المحافظة'], ['city', 'المدينة'], ['area', 'الشارع / الحي'],
  ['building', 'المبنى'], ['floor', 'الطابق'], ['apartment', 'الشقة'],
  ['landmark', 'علامة مميزة'], ['details', 'ملاحظات العنوان'],
] as const;

const field = 'min-h-11 w-full rounded-xl border border-slate-200 bg-white px-2 text-sm dark:border-slate-700 dark:bg-slate-800';

export function EditBookingServices({ order, isAdmin, isAr = true, onClose, onSaved }: {
  order: Order; isAdmin?: boolean; isAr?: boolean; onClose: () => void; onSaved: (order: Order) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [catalog, setCatalog] = useState<Service[]>([]);
  const [items, setItems] = useState(() => initialItems(order));
  const [customerName, setCustomerName] = useState(order.customerName || '');
  const [customerPhone, setCustomerPhone] = useState(order.customerPhone || '');
  const [address, setAddress] = useState(() => Object.fromEntries(
    addressFields.map(([key]) => [key, order.address?.[key] || '']),
  ));
  const changedAddress = Object.fromEntries(addressFields
    .filter(([key]) => address[key].trim() !== (order.address?.[key] || ''))
    .map(([key]) => [key, address[key].trim()]));
  const orderDetails = {
    ...(customerName.trim() !== (order.customerName || '') ? { customerName: customerName.trim() } : {}),
    ...(customerPhone.trim() !== (order.customerPhone || '') ? { customerPhone: customerPhone.trim() } : {}),
    ...(Object.keys(changedAddress).length ? { address: changedAddress } : {}),
  };
  const detailsChanged = Object.keys(orderDetails).length > 0;
  const [removeCoupon, setRemoveCoupon] = useState(false);
  const savedAdjustment = order.metadata?.invoiceAdjustment;
  const [addition, setAddition] = useState(String(savedAdjustment?.addition ?? ''));
  const [deduction, setDeduction] = useState(String(savedAdjustment?.discount ?? ''));
  const [reason, setReason] = useState('');
  const adjustmentChanged = Number(addition) !== (savedAdjustment?.addition ?? 0) ||
    Number(deduction) !== (savedAdjustment?.discount ?? 0);
  const resetQuote = () => { setQuote(undefined); setError(''); };
  const [quote, setQuote] = useState<Quote>();
  const [busy, setBusy] = useState<'preview' | 'save'>();
  const [error, setError] = useState('');

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    let active = true;
    setCatalogState('loading');
    void cleanzoApi.services.getServices().then(services => {
      if (!active) return;
      setCatalog(services);
      setCatalogState('ready');
    }).catch(() => { if (active) setCatalogState('failed'); });
    return () => { active = false; };
  }, [catalogRetry]);

  const updateItems = (next: Item[]) => {
    setItems(next);
    setQuote(undefined);
    setError('');
  };

  async function submit(preview: boolean) {
    if (busy || !items.length) return;
    setBusy(preview ? 'preview' : 'save');
    setError('');
    try {
      const data = { services: items.map(({ serviceId, packageId, addonIds }) => ({ serviceId, packageId, addonIds })),
        removeCoupon, preview, updatedAt: order.updatedAt,
        ...(isAdmin ? {
          invoiceAdjustment: { addition: Number(addition), discount: Number(deduction), reason },
          adjustmentOnly: (adjustmentChanged || detailsChanged) && !removeCoupon &&
            JSON.stringify(items) === JSON.stringify(initialItems(order)),
          ...(detailsChanged ? { orderDetails } : {}),
        } : {}),
      };
      if (preview) setQuote(await cleanzoApi.bookings.editServices<Quote>(order.id, data, isAdmin));
      else {
        const updated = await cleanzoApi.bookings.editServices(order.id, data, isAdmin);
        if (updated.id !== order.id) throw new Error(isAr ? 'تعذر تأكيد التعديل' : 'Could not confirm the update');
        onSaved({ ...order, ...updated, service: updated.service || updated.serviceSnapshot || order.service });
        window.dispatchEvent(new CustomEvent('cleanzo:booking-changed', { detail: { date: order.date } }));
        onClose();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : (isAr ? 'تعذر تعديل الطلب' : 'Could not edit booking'));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <dialog ref={dialog} dir={isAr ? 'rtl' : 'ltr'} aria-labelledby="edit-booking-services-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-xl overflow-y-auto rounded-3xl bg-white p-4 shadow-2xl backdrop:bg-slate-950/60 sm:p-6 dark:bg-slate-900">
      <header className="mb-4 flex items-center justify-between gap-2">
        <h2 id="edit-booking-services-title" className="text-lg font-black">{isAdmin ? (isAr ? 'تعديل الطلب' : 'Edit booking') : (isAr ? 'تعديل خدمات الطلب' : 'Edit booking services')}</h2>
        <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={onClose} aria-label={isAr ? 'إغلاق' : 'Close'} className="min-h-11">
          <X className="size-5" />
        </Button>
      </header>
      <div className="space-y-3">
        {isAdmin && (
          <section className="space-y-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-700">
            <h3 className="text-sm font-bold">بيانات الحجز وعنوان التنفيذ</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-bold">اسم العميل
                <input className={field} disabled={Boolean(busy)} value={customerName}
                  onChange={event => { setCustomerName(event.target.value); resetQuote(); }} />
              </label>
              <label className="grid gap-1 text-xs font-bold">هاتف التواصل للطلب
                <input className={field} type="tel" dir="ltr" disabled={Boolean(busy)} value={customerPhone}
                  onChange={event => { setCustomerPhone(event.target.value); resetQuote(); }} />
              </label>
              {addressFields.map(([key, label]) => <label key={key} className="grid gap-1 text-xs font-bold">{label}
                <input className={field} maxLength={250} disabled={Boolean(busy)} value={address[key]}
                  onChange={event => { setAddress({ ...address, [key]: event.target.value }); resetQuote(); }} />
              </label>)}
            </div>
          </section>
        )}
        {items.map((item, index) => {
          const service = catalog.find(entry => entry.id === item.serviceId);
          const update = (change: Partial<Item>) => updateItems(items.map((entry, i) => i === index ? { ...entry, ...change } : entry));
          return (
            <section key={`${item.serviceId}-${index}`} className="space-y-2 rounded-2xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-bold">{(isAr ? service?.title : service?.titleEn) || service?.title || item.title || item.serviceId}</h3>
                <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={Boolean(busy)}
                  onClick={() => updateItems(items.filter((_, i) => i !== index))}>{isAr ? 'حذف' : 'Remove'}</Button>
              </div>
              {(service?.packages?.length || item.packageId) && (
                <label className="grid gap-1 text-xs font-semibold">{isAr ? 'الباقة' : 'Package'}
                  <select className={field} disabled={Boolean(busy)} value={item.packageId || ''} onChange={event => update({ packageId: event.target.value || undefined })}>
                    <option value="">{isAr ? 'الخدمة الأساسية' : 'Base service'}</option>
                    {item.packageId && !service?.packages?.some(pkg => pkg.id === item.packageId && pkg.active !== false) &&
                      <option value={item.packageId}>{isAr ? 'الباقة الحالية' : 'Current package'}</option>}
                    {service?.packages?.filter(pkg => pkg.active !== false).map(pkg =>
                      <option key={pkg.id} value={pkg.id}>{isAr ? pkg.name : pkg.nameEn || pkg.name}</option>)}
                  </select>
                </label>
              )}
              {service?.addons?.filter(addon => addon.active !== false).map(addon => (
                <label key={addon.id} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={item.addonIds.includes(addon.id)} disabled={Boolean(busy)}
                    onChange={event => update({ addonIds: event.target.checked ? [...item.addonIds, addon.id] : item.addonIds.filter(id => id !== addon.id) })} />
                  {isAr ? addon.name : addon.nameEn || addon.name}
                </label>
              ))}
            </section>
          );
        })}
        <label className="grid gap-1 text-xs font-bold">{isAr ? 'إضافة خدمة من أي قسم' : 'Add a service from either category'}
          <select className={field} value="" disabled={Boolean(busy) || catalogState !== 'ready'} onChange={event => {
            const picked = catalog.find(service => service.id === event.target.value);
            if (picked) updateItems([...items, { serviceId: picked.id, title: picked.title, addonIds: [] }]);
          }}>
            <option value="">{isAr ? 'اختر خدمة' : 'Choose a service'}</option>
            {catalog.filter(service => service.available !== false && !items.some(item => item.serviceId === service.id)).map(service => (
              <option key={service.id} value={service.id}>{isAr ? service.title : service.titleEn || service.title} · {getCategoryDisplayName(service.category, isAr)}</option>
            ))}
          </select>
        </label>
        {catalogState === 'loading' && <p role="status" className="text-xs">{isAr ? 'جاري تحميل الخدمات…' : 'Loading services…'}</p>}
        {catalogState === 'failed' && (
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => setCatalogRetry(count => count + 1)}>
            {isAr ? 'تعذر تحميل الخدمات، أعد المحاولة' : 'Could not load services. Retry'}
          </Button>
        )}
        {order.promoCode && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={removeCoupon} disabled={Boolean(busy)} onChange={event => {
              setRemoveCoupon(event.target.checked); setQuote(undefined); setError('');
            }} />
            {isAr ? 'إزالة كوبون الخصم من الطلب' : 'Remove the discount code from this booking'}
          </label>
        )}
        {isAdmin && (
          <section className="space-y-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-700">
            <h3 className="text-sm font-bold">{isAr ? 'تعديل قيمة الفاتورة' : 'Adjust invoice amount'}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-bold">{isAr ? 'إضافة مبلغ (ج.م)' : 'Add amount (EGP)'}
                <input className={field} type="number" inputMode="decimal" dir="ltr" min="0" step="0.01" value={addition}
                  disabled={Boolean(busy)} onChange={event => { setAddition(event.target.value); resetQuote(); }} />
              </label>
              <label className="grid gap-1 text-xs font-bold">{isAr ? 'خصم مبلغ (ج.م)' : 'Deduct amount (EGP)'}
                <input className={field} type="number" inputMode="decimal" dir="ltr" min="0" step="0.01" value={deduction}
                  disabled={Boolean(busy)} onChange={event => { setDeduction(event.target.value); resetQuote(); }} />
              </label>
            </div>
            {adjustmentChanged && (
              <label className="grid gap-1 text-xs font-bold">{isAr ? 'سبب التعديل' : 'Reason for adjustment'}
                <input className={field} maxLength={250} required value={reason} disabled={Boolean(busy)}
                  onChange={event => setReason(event.target.value)} />
              </label>
            )}
          </section>
        )}
        {error && <p role="alert" className="rounded-xl bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">{error}</p>}
        {quote && (
          <div role="status" className="space-y-1 rounded-xl bg-sky-500/10 p-3 text-sm">
            <p>{isAr ? 'الإجمالي بعد التعديل' : 'Updated total'} <bdi dir="ltr">{quote.finalPrice} {isAr ? 'ج.م' : 'EGP'}</bdi></p>
            <p>{isAr ? 'قبل الإضافات اليدوية والخصم' : 'Before manual additions and discounts'} <bdi dir="ltr">{quote.beforeDiscount} {isAr ? 'ج.م' : 'EGP'}</bdi></p>
            <p>{isAr ? 'خصومات الخدمات والكوبون' : 'Service and coupon discounts'} <bdi dir="ltr">{quote.discount} {isAr ? 'ج.م' : 'EGP'}</bdi></p>
            {isAdmin && Number(addition) > 0 && <p>{isAr ? 'الإضافة اليدوية' : 'Manual addition'} <bdi dir="ltr">+{Number(addition)} {isAr ? 'ج.م' : 'EGP'}</bdi></p>}
            {isAdmin && Number(deduction) > 0 && <p>{isAr ? 'الخصم اليدوي' : 'Manual deduction'} <bdi dir="ltr">−{Number(deduction)} {isAr ? 'ج.م' : 'EGP'}</bdi></p>}
            {quote.scheduledStart && <p><TimeRangeDisplay start={quote.scheduledStart} end={quote.scheduledEnd} format12 locale={isAr ? 'ar' : 'en'} /> · {quote.totalOccupiedMinutes} {isAr ? 'دقيقة' : 'min'}</p>}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={!items.length || Boolean(busy)} isLoading={busy === 'preview'}
            onClick={() => void submit(true)}>{isAr ? 'راجع السعر والموعد' : 'Review price and time'}</Button>
          <Button type="button" className="min-h-11" disabled={!quote || Boolean(busy) || (isAdmin && adjustmentChanged && !reason.trim())} isLoading={busy === 'save'}
            onClick={() => void submit(false)}>{isAr ? 'حفظ التعديل' : 'Save changes'}</Button>
        </div>
      </div>
    </dialog>
  );
}
