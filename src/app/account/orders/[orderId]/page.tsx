'use client';

import { InvoiceAdjustmentLines } from '@/components/orders/InvoiceAdjustmentLines';

import { useSupportWhatsApp } from '@/lib/supportWhatsApp';
import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Calendar,
  Clock,
  MapPin,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Phone,
  Star,
  UserCheck,
  RotateCcw,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { useLocaleStore } from '@/store/useLocaleStore';
import { useOrderStore } from '@/store/useOrderStore';
import { StatusBadge } from '@/components/common/StatusBadge';
import { PriceDisplay } from '@/components/common/PriceDisplay';
import { TimeRangeDisplay } from '@/components/common/TimeRangeDisplay';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EditBookingServices } from '@/components/orders/EditBookingServices';
import { RescheduleModal } from '@/components/orders/RescheduleModal';
import { toast } from 'sonner';
import { cleanzoApi } from '@/lib/api/cleanzoApi';
import { Order } from '@/types';

export default function OrderDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const supportWhatsApp = useSupportWhatsApp();
  const { t, locale, direction } = useLocaleStore();
  const { getOrderById, addOrder } = useOrderStore();
  const isAr = locale === 'ar';
  const ArrowIcon = direction === 'rtl' ? ArrowLeft : ArrowRight;

  const orderId = params?.orderId as string;
  const order = getOrderById(orderId);
  const [retry, setRetry] = useState(0);

  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [isEditServicesOpen, setIsEditServicesOpen] = useState(false);
  const [isRescheduleModalOpen, setIsRescheduleModalOpen] = useState(false);
  const [isSupportModalOpen, setIsSupportModalOpen] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [loadResult, setLoadResult] = useState<{ id: string; error?: string } | null>(null);

  const dialogOpen = isCancelModalOpen || isEditServicesOpen || isRescheduleModalOpen;
  useEffect(() => {
    if (dialogOpen) return;
    let request: AbortController | undefined;
    function refresh() {
      if (document.hidden || request) return;
      const controller = new AbortController();
      request = controller;
      void cleanzoApi.bookings.getBookingById(orderId, controller.signal)
        .then(booking => {
          if (controller.signal.aborted) return;
          if (booking?.id !== orderId) throw new Error();
          addOrder({ ...booking, service: booking.service || booking.serviceSnapshot });
          setLoadResult({ id: orderId });
        })
        .catch(error => {
          if (controller.signal.aborted) return;
          setLoadResult(previous => previous?.id === orderId && previous.error === undefined
            ? previous : { id: orderId, error: error instanceof Error ? error.message : '' });
        })
        .finally(() => { request = undefined; });
    }
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [orderId, addOrder, retry, dialogOpen]);

  if (loadResult?.id !== orderId) {
    return <p role="status" className="p-8 text-sm">{isAr ? 'جارٍ تحميل الحجز…' : 'Loading booking…'}</p>;
  }

  if (!order || loadResult.error !== undefined) {
    return (
      <div className="p-10 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-4">
        <p className="text-sm text-slate-500">{loadResult.error || (isAr ? 'لم يتم العثور على هذا الطلب' : 'Order not found')}</p>
        <Button variant="outline" size="sm" onClick={() => { setLoadResult(null); setRetry(count => count + 1); }}>
          {isAr ? 'إعادة المحاولة' : 'Try again'}
        </Button>
        <Link href="/account/orders">
          <Button variant="outline" size="sm">
            <span>{isAr ? 'العودة لقائمة الطلبات' : 'Back to orders'}</span>
          </Button>
        </Link>
      </div>
    );
  }

  const handleConfirmCancel = async () => {
    setIsCancelling(true);
    try {
      const updated = await cleanzoApi.bookings.cancel(order.id, 'إلغاء من قبل العميل');
      if (updated?.id !== order.id || updated.metadata?.cancellationRequest?.status !== 'pending' && updated.status !== 'cancelled') {
        throw new Error(isAr ? 'تعذر تأكيد إلغاء الحجز من الخادم' : 'The server did not confirm cancellation');
      }
      addOrder({ ...order, ...updated });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (isAr ? 'تعذر إلغاء الحجز' : 'Unable to cancel booking'));
      if (error instanceof Error && 'code' in error && error.code === 'CANCELLATION_RESTRICTED_6H') {
        setIsCancelModalOpen(false);
        setIsSupportModalOpen(true);
      }
      return;
    } finally {
      setIsCancelling(false);
    }
    setIsCancelModalOpen(false);
    toast.success(isAr ? 'تم إرسال طلب الإلغاء للإدارة' : 'Cancellation request submitted');
  };

  const cancellationPending = order.metadata?.cancellationRequest?.status === 'pending';
  const canEditServices = order.status === 'pending' && !cancellationPending && !order.metadata?.confirmedOnce &&
    !order.timeline?.some(event => event.status === 'confirmed');
  const editLocked = isAr ? 'الطلب أصبح مؤكدًا. ارجع للإدارة للتعديل.' : 'This booking is confirmed. Contact support to make changes.';
  const openEditServices = () => {
    if (canEditServices) setIsEditServicesOpen(true);
    else toast.info(editLocked);
  };
  const isCancellable = !cancellationPending && ['pending', 'confirmed', 'assigned', 'on_the_way'].includes(order.status);

  return (
    <div className="space-y-8 text-start">
      {cancellationPending && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-200">{isAr ? 'طلب الإلغاء بانتظار موافقة الإدارة' : 'Cancellation request awaiting approval'}</p>}
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-3">
            <Link
              href="/account/orders"
              className="text-xs text-sky-600 hover:underline flex items-center gap-1 font-semibold"
            >
              <ArrowIcon className="w-3.5 h-3.5 rotate-180" />
              <span>{isAr ? 'الطلبات' : 'Orders'}</span>
            </Link>
            <span className="text-slate-300">/</span>
            <span className="font-mono text-sm font-black text-slate-900 dark:text-white">
              {order.id}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white mt-1">
            {isAr
              ? order.service?.title || (order as any).serviceSnapshot?.title || (order as any).serviceName || 'خدمة كلينزو المتميزة'
              : order.service?.titleEn || (order as any).serviceSnapshot?.titleEn || (order as any).serviceNameEn || order.service?.title || 'Cleanzo Premium Service'}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={order.status} />
          {order.metadata?.editedByAdminAt && (
            <span className="rounded-full bg-sky-500/10 px-2 py-1 text-xs font-bold text-sky-700 dark:text-sky-300">
              {isAr ? 'معدل بواسطة الإدارة' : 'Edited by admin'}
            </span>
          )}
          {isCancellable && <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={openEditServices}>
            {isAr ? 'تعديل الخدمات' : 'Edit services'}
          </Button>}
          {isCancellable && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => canEditServices ? setIsRescheduleModalOpen(true) : toast.info(editLocked)}
                className="text-xs flex items-center gap-1.5 border-sky-300 dark:border-sky-800 text-[#0866C6] dark:text-[#83AED0] hover:bg-sky-50 dark:hover:bg-slate-800"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isAr ? 'تعديل الموعد' : 'Reschedule'}</span>
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setIsCancelModalOpen(true)}
                className="text-xs"
              >
                {isAr ? 'طلب إلغاء الحجز' : 'Request cancellation'}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Visual Timeline Stepper */}
      <div className="p-6 sm:p-8 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-6">
        <h3 className="text-base font-bold text-slate-900 dark:text-white">
          {isAr ? 'مراحل تنفيذ الخدمة' : 'Service Execution Timeline'}
        </h3>

        <div className="relative ps-6 sm:ps-8 space-y-8 border-s-2 border-slate-200 dark:border-slate-800 ms-3 sm:ms-4">
          {order.timeline.map((event, idx) => (
            <div key={idx} className="relative group">
              {/* Dot Icon */}
              <div
                className={`absolute -start-[31px] sm:-start-[39px] top-0 w-8 h-8 rounded-full border-2 flex items-center justify-center transition-colors ${
                  event.completed
                    ? 'border-emerald-500 bg-emerald-500 text-white shadow-md shadow-emerald-500/25'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400'
                }`}
              >
                {event.completed ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <span className="text-xs font-bold">{idx + 1}</span>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h4
                    className={`text-sm font-bold ${
                      event.completed
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {isAr ? event.label : event.labelEn}
                  </h4>
                  <span className="text-[11px] text-slate-400 font-medium">
                    {event.timestamp}
                  </span>
                </div>

                {(event.description || event.descriptionEn) && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {isAr ? event.description : event.descriptionEn}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Grid: Technician Info & Location/Pricing */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Technician Card */}
        {order.technician && (
          <div className="p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              {t.account.technicianAssigned}
            </h3>

            <div className="flex items-center gap-4">
              <img
                src={order.technician.avatar}
                alt={order.technician.name}
                className="w-14 h-14 rounded-full object-cover border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0"
              />
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {order.technician.name}
                </h4>
                <p className="text-xs text-sky-600 dark:text-sky-400 font-medium">
                  {order.technician.specialty}
                </p>
                <div className="flex items-center gap-1 text-xs text-amber-500 font-bold">
                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                  <span>{order.technician.rating}</span>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <a
                href={`tel:${order.technician.phone}`}
                className="inline-flex items-center gap-2 text-xs font-bold text-[#0866C6] dark:text-[#83AED0] hover:underline"
              >
                <Phone className="w-3.5 h-3.5" />
                <span dir="ltr">{order.technician.phone}</span>
              </a>
            </div>
          </div>
        )}

        {/* Location & Time Card */}
        <div className="p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            {isAr ? 'تفاصيل الموعد والمكان' : 'Schedule & Location'}
          </h3>

          <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-sky-500 shrink-0" />
              <span>{order.date}</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#0866C6] shrink-0" />
              <TimeRangeDisplay time={order.time} locale={locale} format12 />
            </div>
            {order.rescheduledFrom && (
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 p-2 rounded-xl border border-amber-200/80 dark:border-amber-800/80">
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? `تم تعديل الموعد (السابق: ${order.rescheduledFrom})` : `Rescheduled from ${order.rescheduledFrom}`}</span>
              </div>
            )}
            {isCancellable && (
              <button
                type="button"
                onClick={() => canEditServices ? setIsRescheduleModalOpen(true) : toast.info(editLocked)}
                className="mt-1 w-full py-2 px-3 rounded-xl border border-sky-300 dark:border-sky-800 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isAr ? 'تعديل موعد الحجز' : 'Reschedule Appointment'}</span>
              </button>
            )}
            <div className="flex items-start gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <MapPin className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-slate-900 dark:text-white">{order.address?.label || (isAr ? 'العنوان' : 'Address')}</p>
                <p>{order.address?.governorate || ''} — {order.address?.city || ''}, {order.address?.area || ''}</p>
                <p>{[
                  order.address?.building && (isAr ? `مبنى ${order.address.building}` : `Building ${order.address.building}`),
                  order.address?.floor && (isAr ? `طابق ${order.address.floor}` : `Floor ${order.address.floor}`),
                  order.address?.apartment && (isAr ? `شقة ${order.address.apartment}` : `Apartment ${order.address.apartment}`),
                  order.address?.landmark,
                ].filter(Boolean).join(' · ')}</p>
                {(order.customerName || order.customerPhone) && (
                  <p>{order.customerName} {order.customerPhone && <bdi dir="ltr">{order.customerPhone}</bdi>}</p>
                )}
                {order.address?.details && <p className="italic text-slate-400">"{order.address.details}"</p>}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Service Itemized List if multiple services exist */}
      {(() => {
        const compositeServices: any[] =
          Array.isArray((order as any).serviceSnapshot?.services) && (order as any).serviceSnapshot.services.length > 0
            ? (order as any).serviceSnapshot.services
            : Array.isArray((order as any).metadata?.services) && (order as any).metadata.services.length > 0
            ? (order as any).metadata.services
            : [];

        if (compositeServices.length <= 1) return null;

        return (
          <div className="p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              {isAr ? `الخدمات المشمولة بالطلب (${compositeServices.length})` : `Included Services (${compositeServices.length})`}
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {compositeServices.map((subSrv: any, idx: number) => (
                <div key={idx} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white">
                      #{idx + 1} {isAr ? subSrv.title : (subSrv.titleEn || subSrv.title)}
                    </span>
                    {(subSrv.packageSnapshot || subSrv.package) && (
                      <span className="text-sky-600 dark:text-sky-400 block text-[11px]">
                        {isAr
                          ? `باقة: ${(subSrv.packageSnapshot || subSrv.package).name}`
                          : `Package: ${(subSrv.packageSnapshot || subSrv.package).name}`}
                      </span>
                    )}
                    {subSrv.addons && subSrv.addons.length > 0 && (
                      <span className="text-amber-600 dark:text-amber-400 block text-[10px]">
                        +{subSrv.addons.length} {isAr ? 'إضافات' : 'add-ons'}
                      </span>
                    )}
                  </div>
                  <div className="text-end font-mono">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {subSrv.itemTotal ?? subSrv.subtotal ?? subSrv.price} {isAr ? 'ج.م' : 'EGP'}
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      {subSrv.duration} {isAr ? 'دقيقة' : 'min'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Financial Summary */}
      <div className="p-6 rounded-3xl bg-slate-100 dark:bg-slate-800/60 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
          {isAr ? 'تفاصيل الفاتورة والدفع' : 'Billing & Payment Details'}
        </h3>

        {/* Selected Package Details */}
        {order.packageSnapshot && (
          <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1">
            <div className="flex justify-between items-center text-xs">
              <span className="font-bold text-slate-900 dark:text-white">
                {isAr ? 'الباقة المختارة:' : 'Selected Package:'} {isAr ? order.packageSnapshot.name : (order.packageSnapshot.nameEn || order.packageSnapshot.name)}
              </span>
              <span className="font-black text-[#0866C6] dark:text-[#83AED0]">
                {order.packageSnapshot.price} {isAr ? 'ج.م' : 'EGP'}
              </span>
            </div>
            {order.packageSnapshot.originalPrice && order.packageSnapshot.originalPrice > order.packageSnapshot.price && (
              <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold">
                {isAr
                  ? `وفرت ${order.packageSnapshot.originalPrice - order.packageSnapshot.price} ج.م مقارنة بالسعر الأصلي (${order.packageSnapshot.originalPrice} ج.م)`
                  : `Saved ${order.packageSnapshot.originalPrice - order.packageSnapshot.price} EGP vs original (${order.packageSnapshot.originalPrice} EGP)`}
              </p>
            )}
          </div>
        )}

        {/* Selected Add-ons Details */}
        {order.addons && order.addons.length > 0 && (
          <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1.5">
            <span className="text-[11px] font-bold text-slate-500 block">
              {isAr ? 'الإضافات الاختيارية:' : 'Optional Add-ons:'}
            </span>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {order.addons.map((addon: any, idx: number) => (
                <div key={addon.id || idx} className="py-1 flex justify-between items-center text-xs">
                  <span className="text-slate-700 dark:text-slate-300">
                    {isAr ? addon.name : (addon.nameEn || addon.name)}
                    {addon.durationMinutes > 0 && (
                      <span className="text-[10px] text-slate-400 mx-1">
                        (+{addon.durationMinutes} {isAr ? 'دقيقة' : 'min'})
                      </span>
                    )}
                  </span>
                  <span className="font-bold text-amber-600 dark:text-amber-400">
                    +{addon.price} {isAr ? 'ج.م' : 'EGP'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
          <span>{order.packageSnapshot ? (isAr ? 'المجموع الأساسي' : 'Subtotal') : t.booking.basePrice}</span>
          <span className="font-bold">{order.basePrice} {isAr ? 'ج.م' : 'EGP'}</span>
        </div>

        {(() => {
          const coupon = order.couponSnapshot || (order as any).coupon;
          const totalDiscount = Number(order.discount) || 0;
          const couponDiscount = Number(coupon?.actualDiscountAmount || coupon?.discountAmount) || 0;
          const catalogDiscount = Math.max(0, totalDiscount - couponDiscount);

          return (
            <>
              {catalogDiscount > 0 && (
                <div className="flex justify-between text-xs text-emerald-600 dark:text-emerald-400 font-bold">
                  <span>{isAr ? 'خصم الخدمة المباشر' : 'Direct Service Discount'}</span>
                  <span>-{catalogDiscount} {isAr ? 'ج.م' : 'EGP'}</span>
                </div>
              )}

              {couponDiscount > 0 && (
                <div className="flex justify-between text-xs text-emerald-600 dark:text-emerald-400 font-bold">
                  <span>
                    {t.booking.discount}{' '}
                    {coupon?.couponCode || order.promoCode
                      ? `(${coupon?.couponCode || order.promoCode})`
                      : ''}
                  </span>
                  <span>-{couponDiscount} {isAr ? 'ج.م' : 'EGP'}</span>
                </div>
              )}

              {catalogDiscount === 0 && couponDiscount === 0 && totalDiscount > 0 && (
                <div className="flex justify-between text-xs text-emerald-600 dark:text-emerald-400 font-bold">
                  <span>{t.booking.discount}</span>
                  <span>-{totalDiscount} {isAr ? 'ج.م' : 'EGP'}</span>
                </div>
              )}
            </>
          );
        })()}

        <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
          <span>{t.booking.serviceFee}</span>
          <span className="text-[#0866C6] dark:text-[#83AED0] font-bold">
            {order.serviceFee ? <bdi dir="ltr">{order.serviceFee} {isAr ? 'ج.م' : 'EGP'}</bdi> : t.booking.free}
          </span>
        </div>

        <InvoiceAdjustmentLines order={order} isAr={isAr} />
        <div className="pt-3 border-t border-slate-200 dark:border-slate-700 flex justify-between items-baseline">
          <span className="text-sm font-bold text-slate-900 dark:text-white">
            {t.booking.finalTotal}
          </span>
          <PriceDisplay price={order.finalPrice} size="lg" />
        </div>
      </div>

      {/* Cancel Order Modal */}
      <Dialog
        isOpen={isCancelModalOpen}
        onClose={() => setIsCancelModalOpen(false)}
        title={isAr ? 'إرسال طلب إلغاء الحجز' : 'Request booking cancellation'}
        description={isAr ? 'الموعد هيفضل محجوز لحد ما الإدارة توافق على طلب الإلغاء.' : 'Your appointment remains reserved until the cancellation request is approved.'}
        maxWidth="sm"
      >
        <div className="flex justify-end gap-2 pt-4">
          <Button variant="ghost" size="sm" onClick={() => setIsCancelModalOpen(false)}>
            {t.common.cancel}
          </Button>
          <Button variant="danger" size="sm" onClick={handleConfirmCancel} isLoading={isCancelling}>
            {isAr ? 'إرسال الطلب' : 'Send request'}
          </Button>
        </div>
      </Dialog>

      {/* 6-Hour Policy Support Dialog */}
      <Dialog
        isOpen={isSupportModalOpen}
        onClose={() => setIsSupportModalOpen(false)}
        title={isAr ? 'سياسة إلغاء وتعديل المواعيد' : 'Cancellation & Reschedule Policy'}
        description={
          isAr
            ? 'مدة الإشعار قبل الموعد غير كافية للإلغاء من الحساب. تواصل مع الدعم للمساعدة.'
            : 'The cancellation notice period has passed. Contact support for assistance.'
        }
        maxWidth="sm"
      >
        <div className="space-y-4 pt-2">
          <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
            {isAr
              ? 'فريق الدعم الفني وخدمة العملاء جاهز لمساعدتك في الحالات الطارئة عبر واتساب أو الهاتف.'
              : 'Our customer support team is available to assist you via WhatsApp or phone.'}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setIsSupportModalOpen(false)}>
              {isAr ? 'إغلاق' : 'Close'}
            </Button>
            {supportWhatsApp && <a
              href={supportWhatsApp}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 transition"
            >
              {isAr ? 'تواصل مع الدعم عبر واتساب' : 'Contact Support'}
            </a>}
          </div>
        </div>
      </Dialog>

      {/* Reschedule Modal */}
      {isEditServicesOpen && (
        <EditBookingServices order={order} isAr={isAr} onClose={() => setIsEditServicesOpen(false)}
          onSaved={updated => { addOrder(updated); toast.success(isAr ? 'تم تعديل خدمات الحجز' : 'Booking services updated'); }} />
      )}
      <RescheduleModal
        isOpen={isRescheduleModalOpen}
        onClose={() => setIsRescheduleModalOpen(false)}
        order={order}
        onSuccess={() => {
          // React state in useOrderStore is already updated, order details refresh seamlessly
        }}
      />
    </div>
  );
}
