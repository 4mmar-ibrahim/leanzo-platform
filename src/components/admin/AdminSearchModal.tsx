'use client';

import { TimeRangeDisplay } from '@/components/common/TimeRangeDisplay';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  X,
  ShoppingBag,
  Users,
  Sparkles,
  HardHat,
  ArrowLeft,
} from 'lucide-react';
import { useOrderStore } from '@/store/useOrderStore';
import { cleanzoApi } from '@/lib/api/cleanzoApi';
import type { CustomerProfile } from '@/types';
import { useServiceStore } from '@/store/useServiceStore';
import { useOfferStore } from '@/store/useOfferStore';
import { useTechnicianStore } from '@/store/useTechnicianStore';
import { useAdminStore } from '@/store/useAdminStore';
import { hasPermission } from '@/lib/permissions';

interface AdminSearchModalProps {
  open: boolean;
  onClose: () => void;
}

export function AdminSearchModal({ open, onClose }: AdminSearchModalProps) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [customerResult, setCustomerResult] = useState<{ query: string; customers: CustomerProfile[]; failed?: boolean } | null>(null);

  const currentAdmin = useAdminStore((s) => s.currentAdmin);
  const orders = useOrderStore((s) => s.orders);
  const services = useServiceStore((s) => s.services);
  const offers = useOfferStore((s) => s.offers);
  const technicians = useTechnicianStore((s) => s.technicians);

  const canViewOrders = hasPermission(currentAdmin, 'orders.view');
  const canViewCustomers = hasPermission(currentAdmin, 'customers.view');
  const canViewServices = hasPermission(currentAdmin, 'services.view');
  const canViewOffers = hasPermission(currentAdmin, 'offers.view');
  const canViewTechnicians = hasPermission(currentAdmin, 'orders.view');

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    dialog.showModal();

    const viewport = window.visualViewport;
    const syncViewport = () => {
      if (!viewport) return;
      dialog.style.top = `${viewport.offsetTop}px`;
      dialog.style.height = `${viewport.height}px`;
    };
    syncViewport();
    viewport?.addEventListener('resize', syncViewport);
    viewport?.addEventListener('scroll', syncViewport);

    return () => {
      viewport?.removeEventListener('resize', syncViewport);
      viewport?.removeEventListener('scroll', syncViewport);
      dialog.close();
    };
  }, [open]);

  const trimmed = query.trim().toLowerCase();
  useEffect(() => {
    setCustomerResult(null);
    if (!open || !canViewCustomers || !trimmed) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void cleanzoApi.admin.getCustomers({ search: trimmed, limit: 3 })
        .then(response => { if (current) setCustomerResult({ query: trimmed, customers: response.customers }); })
        .catch(() => { if (current) setCustomerResult({ query: trimmed, customers: [], failed: true }); });
    }, 200);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [open, canViewCustomers, trimmed]);

  if (!open) return null;

  const filteredOrders = (trimmed && canViewOrders)
    ? orders.filter(
        (o) =>
          o.id.toLowerCase().includes(trimmed) ||
          o.service.title.toLowerCase().includes(trimmed) ||
          o.address.area.toLowerCase().includes(trimmed)
      ).slice(0, 3)
    : [];

  const filteredCustomers = trimmed && canViewCustomers && customerResult?.query === trimmed
    ? customerResult.customers : [];
  const searchingCustomers = Boolean(trimmed && canViewCustomers && customerResult?.query !== trimmed);

  const filteredServices = (trimmed && canViewServices)
    ? services.filter(
        (s) =>
          s.title.toLowerCase().includes(trimmed) ||
          s.titleEn.toLowerCase().includes(trimmed) ||
          s.shortDescription.toLowerCase().includes(trimmed)
      ).slice(0, 3)
    : [];

  const filteredOffers = (trimmed && canViewOffers)
    ? offers.filter(
        (o) =>
          o.title.toLowerCase().includes(trimmed) ||
          o.code.toLowerCase().includes(trimmed)
      ).slice(0, 3)
    : [];

  const filteredTechnicians = (trimmed && canViewTechnicians)
    ? technicians.filter(
        (t) =>
          t.name.toLowerCase().includes(trimmed) ||
          t.phone.includes(trimmed) ||
          t.specialty.toLowerCase().includes(trimmed)
      ).slice(0, 3)
    : [];

  const hasResults =
    filteredOrders.length > 0 ||
    filteredCustomers.length > 0 ||
    filteredServices.length > 0 ||
    filteredOffers.length > 0 ||
    filteredTechnicians.length > 0;

  const navigateTo = (url: string) => {
    router.push(url);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="بحث لوحة الأدمن"
      dir="rtl"
      className="fixed inset-x-0 top-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:p-4 sm:pt-20 backdrop:bg-slate-950/60 backdrop:backdrop-blur-xs"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="mx-auto flex max-h-full min-w-0 w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xl dark:border-[#133B61] dark:bg-[#072540]">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-100 bg-slate-50/80 px-2 py-2 sm:gap-3 sm:px-4 dark:border-[#133B61] dark:bg-[#041728]/70">
          <Search className="size-5 shrink-0 text-[#0866C6]" aria-hidden="true" />
          <input
            type="search"
            aria-label="ابحث في الطلبات والعملاء والخدمات"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="رقم الطلب، الاسم أو الهاتف"
            className="min-h-11 min-w-0 flex-1 border-none bg-transparent px-1 text-base font-medium text-[#07345C] outline-hidden placeholder:text-slate-500 sm:text-sm dark:text-white dark:placeholder:text-slate-400 [&::-webkit-search-cancel-button]:hidden"
            autoFocus
          />
          {query && (
            <button type="button" aria-label="مسح البحث"
              onClick={() => { setQuery(''); dialogRef.current?.querySelector('input')?.focus(); }}
              className="grid size-11 shrink-0 place-items-center rounded-xl text-slate-500 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-[#133B61]">
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="إغلاق البحث"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-slate-200/80 px-2 text-slate-700 hover:bg-slate-300 dark:bg-[#0A2E50] dark:text-slate-200 dark:hover:bg-[#133B61]">
            <X className="size-5" aria-hidden="true" />
            <kbd className="hidden font-mono text-xs sm:inline" aria-hidden="true">Esc</kbd>
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3 sm:p-4" aria-live="polite">
          {!query.trim() && (
            <div className="text-center py-8 text-slate-400">
              <p className="text-xs">ابدأ بالكتابة للبحث الفوري في قاعدة بيانات كلينزو.</p>
              <div className="flex flex-wrap items-center justify-center gap-2 mt-3 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#041728] border border-slate-200/60 dark:border-[#133B61]">رقم طلب</span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#041728] border border-slate-200/60 dark:border-[#133B61]">عميل</span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#041728] border border-slate-200/60 dark:border-[#133B61]">خدمة</span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#041728] border border-slate-200/60 dark:border-[#133B61]">فني</span>
              </div>
            </div>
          )}

          {query.trim() && !hasResults && !searchingCustomers && !customerResult?.failed && (
            <div className="text-center py-8 text-slate-400">
              <p className="break-all text-xs">لا توجد نتائج مطابقة لـ &quot;{query}&quot;</p>
            </div>
          )}

          {/* Orders */}
          {filteredOrders.length > 0 && (
            <div>
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[#0866C6] dark:text-sky-400 mb-1.5 px-2">
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>الطلبات والحجوزات</span>
              </div>
              <div className="space-y-1">
                {filteredOrders.map((o) => (
                  <button
                    type="button"
                    key={o.id}
                    onClick={() => navigateTo(`/admin/orders/${o.id}`)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl p-2.5 text-start hover:bg-slate-100/80 dark:hover:bg-[#0A2E50]/70 cursor-pointer transition-colors"
                  >
                    <span className="min-w-0 break-words">
                      <span className="block text-xs font-bold text-[#07345C] dark:text-white">{o.id}</span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">{o.service.title} — {o.date} <TimeRangeDisplay time={o.time} /></span>
                    </span>
                    <span className="text-xs font-bold text-[#0866C6] dark:text-sky-400">{o.finalPrice} ج.م</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Customers */}
          {searchingCustomers && <p role="status" className="px-2 text-xs text-slate-500">جاري البحث عن العملاء…</p>}
          {customerResult?.query === trimmed && customerResult?.failed && (
            <p role="alert" className="px-2 text-xs text-slate-500">تعذر تحميل نتائج العملاء.</p>
          )}
          {filteredCustomers.length > 0 && (
            <div>
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1.5 px-2">
                <Users className="w-3.5 h-3.5" />
                <span>العملاء المسجلين</span>
              </div>
              <div className="space-y-1">
                {filteredCustomers.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => navigateTo(`/admin/customers/${c.id}`)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl p-2.5 text-start hover:bg-slate-100/80 dark:hover:bg-[#0A2E50]/70 cursor-pointer transition-colors"
                  >
                    <span className="min-w-0 break-words">
                      <span className="block text-xs font-bold text-[#07345C] dark:text-white">{c.name}</span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">{c.phone} — {c.ordersCount} طلبات</span>
                      {c.latestAddress && (
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          {[c.latestAddress.governorate, c.latestAddress.city, c.latestAddress.area].filter(Boolean).join('، ')}
                        </span>
                      )}
                    </span>
                    <ArrowLeft className="w-4 h-4 text-slate-400" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Services */}
          {filteredServices.length > 0 && (
            <div>
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[#0866C6] dark:text-sky-400 mb-1.5 px-2">
                <Sparkles className="w-3.5 h-3.5" />
                <span>الخدمات المتاحة</span>
              </div>
              <div className="space-y-1">
                {filteredServices.map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() => navigateTo(`/admin/services/${s.id}`)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl p-2.5 text-start hover:bg-slate-100/80 dark:hover:bg-[#0A2E50]/70 cursor-pointer transition-colors"
                  >
                    <span className="min-w-0 break-words">
                      <span className="block text-xs font-bold text-[#07345C] dark:text-white">{s.title}</span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">{s.category === 'car' ? 'خدمات السيارات' : 'خدمات المنازل'}</span>
                    </span>
                    <span className="text-xs font-bold text-[#07345C] dark:text-slate-200">{s.price} ج.م</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Technicians */}
          {filteredTechnicians.length > 0 && (
            <div>
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 mb-1.5 px-2">
                <HardHat className="w-3.5 h-3.5" />
                <span>الفنيين الميدانيين</span>
              </div>
              <div className="space-y-1">
                {filteredTechnicians.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    onClick={() => navigateTo(`/admin/technicians`)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl p-2.5 text-start hover:bg-slate-100/80 dark:hover:bg-[#0A2E50]/70 cursor-pointer transition-colors"
                  >
                    <span className="min-w-0 break-words">
                      <span className="block text-xs font-bold text-[#07345C] dark:text-white">{t.name}</span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">{t.specialty} — تقييم {t.rating} ⭐</span>
                    </span>
                    <span className="text-xs font-bold text-slate-500 dark:text-slate-400">{t.status}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
