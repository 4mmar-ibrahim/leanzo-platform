'use client';

import { formatTimeTo12Hour } from '@/lib/timeUtils';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  User,
  HardHat,
  Eye,
  CheckCircle2,
  XCircle,
  Sparkles,
  RefreshCw,
  Filter,
  MapPin,
  Phone,
  AlertCircle,
  Tag,
  Check,
  CalendarDays,
  CalendarRange,
  Layers,
} from 'lucide-react';
import { apiGet } from '@/lib/api';
import { timeStringToMinutes } from '@/lib/bookingEngine';
import { TimeRangeDisplay } from '@/components/common/TimeRangeDisplay';
import { AdminCreatedBadge } from '@/components/admin/AdminCreatedBadge';
import { SubscriptionVisitDetailsModal } from '@/components/admin/orders/SubscriptionVisitDetailsModal';
import { cleanzoApi } from '@/lib/api/cleanzoApi';
import { useOrderStore } from '@/store/useOrderStore';
import { useAdminStore } from '@/store/useAdminStore';
import { canSetOrderStatus, hasPermission } from '@/lib/permissions';
import { Order, OrderStatus, TechnicianExtended } from '@/types';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const ARABIC_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

const ARABIC_WEEKDAYS = [
  'السبت',
  'الأحد',
  'الاثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
];

function formatYYYYMMDD(d: Date): string {
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getCairoToday(): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value);
  // UTC fields represent Cairo calendar dates so navigation is independent of the browser timezone.
  return new Date(Date.UTC(value('year'), value('month') - 1, value('day')));
}

type CalendarVisit = Pick<Order, 'id' | 'date' | 'time' | 'status' | 'scheduledStart' | 'scheduledEnd' |
  'customerName' | 'customerPhone' | 'technician' | 'serviceSnapshot'> & {
  subscriptionId: string;
  timeSlotStart?: string;
  category?: string;
  service?: Pick<Order['service'], 'title' | 'category'>;
  subscription?: { category?: string };
};
type CalendarEntry = Order | CalendarVisit;

function getAppointmentStart(entry: CalendarEntry): string {
  return entry.scheduledStart ||
    ('subscriptionId' in entry ? entry.timeSlotStart : undefined) ||
    entry.time?.split(/[-–—]/)[0].trim() || '';
}

export default function AdminCalendarPage() {
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'day'>('month');
  const [currentDate, setCurrentDate] = useState(getCairoToday);
  const [selectedBooking, setSelectedBooking] = useState<Order | null>(null);
  const bookingDialogRef = useRef<HTMLDialogElement>(null);
  const bookingDialogOpen = Boolean(selectedBooking);
  useEffect(() => {
    const dialog = bookingDialogRef.current;
    if (bookingDialogOpen && dialog && !dialog.open) dialog.showModal();
  }, [bookingDialogOpen]);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [technicianId, setTechnicianId] = useState('');
  const [technicianOptions, setTechnicianOptions] = useState<TechnicianExtended[]>([]);
  const [technicianLoad, setTechnicianLoad] = useState<'loading' | 'ready' | 'error'>('loading');
  const currentAdmin = useAdminStore((state) => state.currentAdmin);
  const technician = currentAdmin?.userType === 'technician' || currentAdmin?.role === 'technician';
  const canChangeStatus = (status: OrderStatus) => canSetOrderStatus(currentAdmin, status);
  const canReopen = ['reopen', 'edit', 'manage'].some(action => hasPermission(currentAdmin, `orders.${action}`));
  const bookingStatus = selectedBooking?.status;
  const hasTechnician = Boolean(selectedBooking?.technician?.id ||
    (selectedBooking as (Order & { assignedTechnicianId?: string }) | null)?.assignedTechnicianId);
  const canAssign = ['assign', hasTechnician ? 'change_technician' : 'assign_technician', 'edit', 'manage']
    .some(action => hasPermission(currentAdmin, `orders.${action}`));
  const nextAction = bookingStatus === 'pending'
    ? { status: 'confirmed', label: 'تأكيد الموعد' } as const
    : hasTechnician && (bookingStatus === 'assigned' || bookingStatus === 'on_the_way' || bookingStatus === 'confirmed')
      ? { status: 'in_progress', label: 'بدء التنفيذ' } as const
      : hasTechnician && bookingStatus === 'in_progress'
        ? { status: 'completed', label: 'إكمال الطلب' } as const
        : null;
  const canCancelBooking = bookingStatus !== 'completed' && bookingStatus !== 'cancelled';
  const canAssignBooking = canAssign && (bookingStatus === 'confirmed' || bookingStatus === 'assigned' || bookingStatus === 'on_the_way');
  const approvalPending = selectedBooking?.metadata?.cancellationRequest?.status === 'pending';
  const [selectedVisit, setSelectedVisit] = useState<CalendarVisit | null>(null);
  const [visits, setVisits] = useState<CalendarVisit[]>([]);
  const [ordersFailed, setOrdersFailed] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [showCancelled, setShowCancelled] = useState<boolean>(false);
  const [timeSort, setTimeSort] = useState<'asc' | 'desc'>('asc');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'car' | 'home'>('all');


  const currentYear = currentDate.getUTCFullYear();
  const currentMonthIndex = currentDate.getUTCMonth();
  const currentDateStr = formatYYYYMMDD(currentDate);
  const calendarRequest = useRef(0);

  const fetchCalendarOrders = useCallback(async () => {
    const requestId = ++calendarRequest.current;
    setIsLoading(true);
    setOrdersFailed(false);
    // Include the adjacent dates visible in the first and last weeks of the month.
    const dateFrom = formatYYYYMMDD(new Date(Date.UTC(currentYear, currentMonthIndex, -5)));
    const dateTo = formatYYYYMMDD(new Date(Date.UTC(currentYear, currentMonthIndex + 1, 6)));

    const loadOrders = async () => {
      const results: Order[] = [];
      let pages = 1;
      for (let page = 1; page <= pages && requestId === calendarRequest.current; page++) {
        const response = await cleanzoApi.admin.getOrders({
          bookingDateFrom: dateFrom, bookingDateTo: dateTo, limit: 100, page,
          sortBy: 'date', sortOrder: 'asc',
        });
        results.push(...response.bookings);
        pages = response.pagination.pages;
      }
      return results;
    };
    const loadVisits = async () => {
      const results: CalendarVisit[] = [];
      const query = new URLSearchParams({ dateFrom, dateTo, limit: '100' });
      let pages = 1;
      for (let page = 1; page <= pages && requestId === calendarRequest.current; page++) {
        query.set('page', String(page));
        const { data } = await apiGet<{ visits: CalendarVisit[]; pagination: { totalPages: number } }>(
          `/subscriptions/admin/visits/all?${query}`, { isAdmin: true },
        );
        results.push(...data.visits);
        pages = data.pagination.totalPages;
      }
      return results;
    };

    const [ordersResult, visitsResult] = await Promise.allSettled([loadOrders(), technician ? Promise.resolve([]) : loadVisits()]);
    if (requestId !== calendarRequest.current) return;
    if (ordersResult.status === 'fulfilled') {
      setOrders(ordersResult.value);
    } else {
      setOrders([]);
      setOrdersFailed(true);
    }
    setVisits(visitsResult.status === 'fulfilled' ? visitsResult.value : []);
    setIsLoading(false);
  }, [currentYear, currentMonthIndex, technician]);

  useEffect(() => {
    void fetchCalendarOrders();
    window.addEventListener('cleanzo:booking-changed', fetchCalendarOrders);
    return () => {
      calendarRequest.current++;
      window.removeEventListener('cleanzo:booking-changed', fetchCalendarOrders);
    };
  }, [fetchCalendarOrders]);

  const selectAppointment = (entry: CalendarEntry) => {
    if ('subscriptionId' in entry) setSelectedVisit(entry);
    else {
      setAssignOpen(false);
      setSelectedBooking(entry);
    }
  };

  // Navigation handlers
  const handlePrev = () => {
    const next = new Date(currentDate);
    if (viewMode === 'month') {
      next.setUTCMonth(next.getUTCMonth() - 1, 1);
    } else if (viewMode === 'week') {
      next.setUTCDate(next.getUTCDate() - 7);
    } else {
      next.setUTCDate(next.getUTCDate() - 1);
    }
    setCurrentDate(next);
  };

  const handleNext = () => {
    const next = new Date(currentDate);
    if (viewMode === 'month') {
      next.setUTCMonth(next.getUTCMonth() + 1, 1);
    } else if (viewMode === 'week') {
      next.setUTCDate(next.getUTCDate() + 7);
    } else {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    setCurrentDate(next);
  };

  const handleToday = () => {
    setCurrentDate(getCairoToday());
  };

  // Status visual mapping
  const statusConfig = (status: OrderStatus) => {
    switch (status) {
      case 'pending':
        return {
          label: 'قيد الانتظار',
          chip: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
          badge: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
        };
      case 'confirmed':
        return {
          label: 'مؤكد',
          chip: 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30',
          badge: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
        };
      case 'assigned':
        return {
          label: 'تم الإسناد',
          chip: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-400 border-indigo-500/30',
          badge: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
        };
      case 'in_progress':
        return {
          label: 'قيد التنفيذ',
          chip: 'bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30',
          badge: 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
        };
      case 'completed':
        return {
          label: 'مكتمل',
          chip: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
          badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
        };
      case 'cancelled':
        return {
          label: 'ملغي',
          chip: 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30 line-through opacity-75',
          badge: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 line-through',
        };
      default:
        return {
          label: status,
          chip: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
          badge: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300',
        };
    }
  };

  // Filter orders based on cancelled, status, and category toggles
  const filteredOrders = useMemo(() => {
    return [...orders, ...visits].filter((o) => {
      if (!showCancelled && o.status === 'cancelled') return false;
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (categoryFilter !== 'all') {
        const cat = o.category || o.service?.category || o.serviceSnapshot?.category ||
          ('subscriptionId' in o ? o.subscription?.category : undefined);
        if (cat !== categoryFilter) return false;
      }
      return true;
    }).sort((a, b) => {
      const difference = timeStringToMinutes(getAppointmentStart(a)) - timeStringToMinutes(getAppointmentStart(b));
      return (timeSort === 'asc' ? difference : -difference) || a.id.localeCompare(b.id);
    });
  }, [orders, visits, showCancelled, statusFilter, categoryFilter, timeSort]);

  // Calendar Month Grid Calculation
  const monthGridDays = useMemo(() => {
    const year = currentYear;
    const month = currentMonthIndex;
    const firstDay = new Date(Date.UTC(year, month, 1));
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    // Saturday is day 0 in our Arab week grid (JS: Sun=0, Mon=1... Sat=6)
    const startWeekdayOffset = (firstDay.getUTCDay() + 1) % 7;

    // Previous month padding
    const prevMonthDaysCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const cells: Array<{
      dayNum: number;
      dateStr: string;
      isCurrentMonth: boolean;
      orders: CalendarEntry[];
    }> = [];

    for (let i = startWeekdayOffset - 1; i >= 0; i--) {
      const dNum = prevMonthDaysCount - i;
      const prevDate = new Date(Date.UTC(year, month - 1, dNum));
      const dStr = formatYYYYMMDD(prevDate);
      const dayOrders = filteredOrders.filter((o) => (o.date || '').slice(0, 10) === dStr);
      cells.push({
        dayNum: dNum,
        dateStr: dStr,
        isCurrentMonth: false,
        orders: dayOrders,
      });
    }

    // Current month days
    for (let dNum = 1; dNum <= daysInMonth; dNum++) {
      const d = new Date(Date.UTC(year, month, dNum));
      const dStr = formatYYYYMMDD(d);
      const dayOrders = filteredOrders.filter((o) => (o.date || '').slice(0, 10) === dStr);
      cells.push({
        dayNum: dNum,
        dateStr: dStr,
        isCurrentMonth: true,
        orders: dayOrders,
      });
    }

    // Trailing next month padding to reach full rows of 7
    const remaining = (7 - (cells.length % 7)) % 7;
    for (let dNum = 1; dNum <= remaining; dNum++) {
      const nextDate = new Date(Date.UTC(year, month + 1, dNum));
      const dStr = formatYYYYMMDD(nextDate);
      const dayOrders = filteredOrders.filter((o) => (o.date || '').slice(0, 10) === dStr);
      cells.push({
        dayNum: dNum,
        dateStr: dStr,
        isCurrentMonth: false,
        orders: dayOrders,
      });
    }

    return cells;
  }, [currentYear, currentMonthIndex, filteredOrders]);

  // Calendar Week Grid Calculation (Saturday to Friday)
  const weekDays = useMemo(() => {
    const jsDay = currentDate.getUTCDay();
    const daysSinceSat = (jsDay + 1) % 7;
    const startOfWeek = new Date(currentDate);
    startOfWeek.setUTCDate(currentDate.getUTCDate() - daysSinceSat);
    startOfWeek.setUTCHours(0, 0, 0, 0);

    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(startOfWeek);
      d.setUTCDate(startOfWeek.getUTCDate() + i);
      const dStr = formatYYYYMMDD(d);
      const dayOrders = filteredOrders
        .filter((o) => (o.date || '').slice(0, 10) === dStr);
      return {
        date: d,
        dayNum: d.getUTCDate(),
        dateStr: dStr,
        weekdayName: ARABIC_WEEKDAYS[i],
        orders: dayOrders,
      };
    });
  }, [currentDate, filteredOrders]);

  // Calendar Day View Orders (Active single day)
  const dayViewOrders = useMemo(() => {
    return filteredOrders
      .filter((o) => (o.date || '').slice(0, 10) === currentDateStr);
  }, [filteredOrders, currentDateStr]);

  const runBookingAction = async (orderId: string, action: () => Promise<Order>, success: string) => {
    if (updatingStatus) return;
    setUpdatingStatus(true);
    try {
      const updated = await action();
      if (updated?.id !== orderId) throw new Error('تعذر تأكيد تحديث الطلب');
      const merge = (order: Order) => order.id === orderId ? { ...order, ...updated } : order;
      setOrders(previous => previous.map(merge));
      useOrderStore.setState(state => ({ orders: state.orders.map(merge) }));
      setSelectedBooking(previous => previous ? merge(previous) : previous);
      setAssignOpen(false);
      toast.success(success);
    } catch (err: any) {
      toast.error(err.message || 'فشل تحديث حالة الموعد');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleUpdateStatus = (orderId: string, newStatus: OrderStatus) => {
    if (!canChangeStatus(newStatus)) return;
    return runBookingAction(orderId, () => cleanzoApi.admin.updateOrderStatus(
      orderId, newStatus, undefined, newStatus === 'cancelled' && approvalPending ? true : undefined,
    ), 'تم تحديث حالة الموعد بنجاح');
  };

  const openTechnicianSelection = async () => {
    setTechnicianId('');
    setAssignOpen(true);
    setTechnicianLoad('loading');
    try {
      const options = await cleanzoApi.technicians.getAll({ active: true });
      setTechnicianOptions(options);
      setTechnicianLoad('ready');
    } catch {
      setTechnicianLoad('error');
    }
  };

  // Header Date Label
  const getHeaderDateLabel = () => {
    if (viewMode === 'month') {
      return `${ARABIC_MONTHS[currentMonthIndex]} ${currentYear}`;
    }
    if (viewMode === 'week') {
      const first = weekDays[0];
      const last = weekDays[6];
      if (first.date.getUTCMonth() === last.date.getUTCMonth()) {
        return `${first.dayNum} – ${last.dayNum} ${ARABIC_MONTHS[first.date.getUTCMonth()]} ${currentYear}`;
      }
      return `${first.dayNum} ${ARABIC_MONTHS[first.date.getUTCMonth()]} – ${last.dayNum} ${ARABIC_MONTHS[last.date.getUTCMonth()]} ${currentYear}`;
    }
    // Day view
    const jsDay = currentDate.getUTCDay();
    const dayName = ARABIC_WEEKDAYS[(jsDay + 1) % 7];
    return `${dayName}، ${currentDate.getUTCDate()} ${ARABIC_MONTHS[currentMonthIndex]} ${currentYear}`;
  };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      {/* Calendar Header Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
              جدول ومواعيد الحجوزات
            </h1>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-sky-100 text-sky-800 dark:bg-sky-950/80 dark:text-sky-300">
              {filteredOrders.length} حجز
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            استعراض المواعيد المحجوزة وتوزيع الفنيين ميدانياً في وضع الشهر والأسبوع واليوم
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Quick Refresh Button */}
          <button
            onClick={fetchCalendarOrders}
            disabled={isLoading}
            className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:text-sky-500 transition-colors"
            title="تحديث البيانات"
          >
            <RefreshCw className={cn('w-4 h-4', isLoading && 'animate-spin text-sky-500')} />
          </button>

          {/* Today Button */}
          <button
            onClick={handleToday}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-2xs"
          >
            اليوم
          </button>

          {/* Date Navigation */}
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold shadow-2xs">
            <button
              onClick={handlePrev}
              className="p-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-500 transition-colors"
              title="السابق"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <span className="px-2 text-slate-900 dark:text-white font-black min-w-[120px] text-center">
              {getHeaderDateLabel()}
            </span>
            <button
              onClick={handleNext}
              className="p-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-500 transition-colors"
              title="التالي"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-[11px] font-bold">
            {[-1, 0, 1].map(offset => {
              const month = new Date(Date.UTC(currentYear, currentMonthIndex + offset, 1));
              return (
                <button
                  key={offset}
                  type="button"
                  aria-pressed={offset === 0}
                  onClick={() => { if (offset !== 0) setCurrentDate(month); }}
                  className={cn(
                    'px-2 py-1 rounded-lg transition-colors',
                    offset === 0 ? 'bg-sky-500 text-white shadow-xs' : 'text-slate-600 dark:text-slate-300 hover:text-sky-500'
                  )}
                >
                  {ARABIC_MONTHS[month.getUTCMonth()]}
                </button>
              );
            })}
          </div>

          {/* Category Filter Selector */}
          <div className="flex items-center p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs shadow-2xs">
            <button
              onClick={() => setCategoryFilter('all')}
              className={cn(
                'px-2.5 py-1 rounded-lg font-bold transition-all',
                categoryFilter === 'all'
                  ? 'bg-[#0866C6] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              جميع الأقسام
            </button>
            <button
              onClick={() => setCategoryFilter('car')}
              className={cn(
                'px-2.5 py-1 rounded-lg font-bold transition-all',
                categoryFilter === 'car'
                  ? 'bg-[#0866C6] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              السيارات 🚗
            </button>
            <button
              onClick={() => setCategoryFilter('home')}
              className={cn(
                'px-2.5 py-1 rounded-lg font-bold transition-all',
                categoryFilter === 'home'
                  ? 'bg-[#0866C6] text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              المنازل 🏠
            </button>
          </div>

          {/* View Mode Toggle */}
          <div className="flex items-center p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs shadow-2xs">
            <button
              onClick={() => setViewMode('month')}
              className={cn(
                'px-3 py-1 rounded-lg font-bold transition-all',
                viewMode === 'month'
                  ? 'bg-sky-500 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              شهر
            </button>
            <button
              onClick={() => setViewMode('week')}
              className={cn(
                'px-3 py-1 rounded-lg font-bold transition-all',
                viewMode === 'week'
                  ? 'bg-sky-500 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              أسبوع
            </button>
            <button
              onClick={() => setViewMode('day')}
              className={cn(
                'px-3 py-1 rounded-lg font-bold transition-all',
                viewMode === 'day'
                  ? 'bg-sky-500 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              يوم
            </button>
          </div>

          <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            ترتيب المواعيد
            <select
              value={timeSort}
              onChange={(event) => setTimeSort(event.target.value === 'desc' ? 'desc' : 'asc')}
              className="min-h-11 cursor-pointer rounded-lg bg-transparent font-bold text-slate-900 dark:text-slate-200"
            >
              <option className="dark:bg-slate-900" value="asc">من الأبكر للأحدث</option>
              <option className="dark:bg-slate-900" value="desc">من الأحدث للأبكر</option>
            </select>
          </label>

          {/* Show Cancelled Filter */}
          <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showCancelled}
              onChange={(e) => setShowCancelled(e.target.checked)}
              className="rounded-sm text-sky-500 focus:ring-sky-500 w-3.5 h-3.5"
            />
            <span>إظهار الملغية</span>
          </label>
        </div>
      </div>

      {viewMode !== 'day' && (
        <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs md:hidden dark:border-slate-800 dark:bg-slate-900">
          <div className="grid grid-cols-7 border-b border-slate-100 bg-slate-50 py-2 text-center text-[10px] font-bold text-slate-600 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
            {ARABIC_WEEKDAYS.map((name, index) => (
              <abbr key={name} title={name} className="no-underline">{['سبت', 'أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع'][index]}</abbr>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {(viewMode === 'month' ? monthGridDays : weekDays).map(day => {
              const selected = day.dateStr === currentDateStr;
              const count = day.orders.length;
              return (
                <button
                  key={day.dateStr}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`${day.dateStr}، ${count} موعد`}
                  onClick={() => setCurrentDate(new Date(`${day.dateStr}T00:00:00Z`))}
                  className={cn(
                    'flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 border-b border-e border-slate-100 px-0.5 text-sm font-bold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500 dark:border-slate-800',
                    selected ? 'bg-sky-600 text-white' : 'text-slate-800 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800',
                    'isCurrentMonth' in day && !day.isCurrentMonth && !selected && 'text-slate-400 dark:text-slate-500'
                  )}
                >
                  <span>{day.dayNum}</span>
                  {count > 0 && (
                    <span className={cn('rounded-full px-1.5 text-[10px] leading-4',
                      selected ? 'bg-white/20 text-white' : 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300')}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 1. MONTH VIEW GRID                                            */}
      {/* ------------------------------------------------------------- */}
      {viewMode === 'month' && (
        <div className="hidden md:block rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 overflow-hidden shadow-xs">
          {/* Days of week header */}
          <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 text-center text-xs font-bold text-slate-500 dark:text-slate-400 py-3 bg-slate-50/70 dark:bg-slate-900/60">
            {ARABIC_WEEKDAYS.map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>

          {/* Days grid */}
          <div className="grid grid-cols-7 divide-x divide-y divide-slate-100 dark:divide-slate-800/80 text-right">
            {monthGridDays.map((day, idx) => {
              const isTodayOrSelected =
                day.isCurrentMonth && day.dateStr === currentDateStr;

              return (
                <div
                  key={`${day.dateStr}-${idx}`}
                  onClick={() => {
                    const [y, m, d] = day.dateStr.split('-').map(Number);
                    setCurrentDate(new Date(Date.UTC(y, m - 1, d)));
                  }}
                  className={cn(
                    'min-h-[110px] sm:min-h-[130px] p-2 sm:p-2.5 transition-colors flex flex-col justify-between cursor-pointer',
                    day.isCurrentMonth
                      ? 'bg-white dark:bg-slate-900 hover:bg-slate-50/80 dark:hover:bg-slate-800/30'
                      : 'bg-slate-50/40 dark:bg-slate-950/40 opacity-40',
                    isTodayOrSelected &&
                      'bg-sky-50/40 dark:bg-sky-950/30 ring-1 ring-sky-500/40'
                  )}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span
                      className={cn(
                        'text-xs font-bold w-6 h-6 flex items-center justify-center rounded-lg transition-colors',
                        isTodayOrSelected
                          ? 'bg-sky-500 text-white shadow-xs'
                          : 'text-slate-700 dark:text-slate-300'
                      )}
                    >
                      {day.dayNum}
                    </span>
                    {day.orders.length > 0 && (
                      <span className="text-[10px] font-bold text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/50 px-1.5 py-0.5 rounded-full">
                        {day.orders.length} حجز
                      </span>
                    )}
                  </div>

                  {/* Day Orders Chips */}
                  <div className="space-y-1 flex-1 overflow-y-auto max-h-[90px] scrollbar-thin">
                    {day.orders.map((o) => {
                      const cfg = statusConfig(o.status);
                      const sTitle =
                        o.service?.title ||
                        (o as any).serviceSnapshot?.title ||
                        'خدمة كلينزو';

                      return (
                        <div
                          key={o.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectAppointment(o);
                          }}
                          className={cn(
                            'p-1.5 rounded-lg border text-[10px] font-medium truncate cursor-pointer transition-transform hover:scale-[1.02] shadow-2xs',
                            cfg.chip
                          )}
                          title={`${sTitle} - ${o.customerName || ''} (${o.time ? formatTimeTo12Hour(o.time, { locale: 'ar' }) : ''})`}
                        >
                          <TimeRangeDisplay className="font-bold" start={getAppointmentStart(o)} format12 /> - {sTitle}{'subscriptionId' in o && ' · اشتراك'}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 2. WEEK VIEW GRID                                             */}
      {/* ------------------------------------------------------------- */}
      {viewMode === 'week' && (
        <div className="hidden md:block rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 overflow-hidden shadow-xs">
          {/* Week Days Header Row */}
          <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 text-center bg-slate-50/70 dark:bg-slate-900/60 divide-x divide-slate-100 dark:divide-slate-800">
            {weekDays.map((wd) => {
              const isSelectedDay = wd.dateStr === currentDateStr;
              return (
                <div
                  key={wd.dateStr}
                  onClick={() => setCurrentDate(wd.date)}
                  className={cn(
                    'py-3 px-2 cursor-pointer transition-colors',
                    isSelectedDay
                      ? 'bg-sky-50/70 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 font-black'
                      : 'hover:bg-slate-100/50 dark:hover:bg-slate-800/40'
                  )}
                >
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {wd.weekdayName}
                  </p>
                  <p className="text-base font-black text-slate-900 dark:text-white mt-0.5">
                    {wd.dayNum}
                  </p>
                  <span className="text-[10px] font-medium text-slate-400 block mt-0.5">
                    {ARABIC_MONTHS[wd.date.getUTCMonth()]}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Week Days Content Columns */}
          <div className="grid grid-cols-7 divide-x divide-slate-100 dark:divide-slate-800 min-h-[380px] p-2 bg-slate-50/20 dark:bg-slate-950/20">
            {weekDays.map((wd) => (
              <div
                key={`col-${wd.dateStr}`}
                className={cn(
                  'p-2 space-y-2 flex flex-col',
                  wd.dateStr === currentDateStr &&
                    'bg-sky-50/30 dark:bg-sky-950/20 rounded-2xl'
                )}
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-400 pb-1.5 border-b border-slate-100 dark:border-slate-800">
                  <span>{wd.orders.length} موعد</span>
                  {wd.dateStr === currentDateStr && (
                    <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse" />
                  )}
                </div>

                {wd.orders.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-center p-3 text-slate-400 dark:text-slate-500">
                    <p className="text-[11px]">لا توجد حجوزات</p>
                  </div>
                ) : (
                  <div className="space-y-2 flex-1 overflow-y-auto">
                    {wd.orders.map((o) => {
                      const cfg = statusConfig(o.status);
                      const sTitle =
                        o.service?.title ||
                        (o as any).serviceSnapshot?.title ||
                        'خدمة كلينزو';

                      return (
                        <div
                          key={o.id}
                          onClick={() => selectAppointment(o)}
                          className={cn(
                            'p-2.5 rounded-2xl border text-xs cursor-pointer transition-all hover:scale-[1.02] shadow-2xs space-y-1.5 bg-white dark:bg-slate-900',
                            cfg.chip
                          )}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-black text-[11px] text-slate-900 dark:text-white flex items-center gap-1">
                              <Clock className="w-3 h-3 text-sky-500 inline" />
                              <TimeRangeDisplay time={o.time} start={getAppointmentStart(o)} end={o.scheduledEnd} format12 />
                            </span>
                            <span className={cn('text-[9px] px-1.5 py-0.5 rounded-full font-bold', cfg.badge)}>
                              {cfg.label}
                            </span>
                          </div>
                          <p className="font-bold text-slate-900 dark:text-white truncate">
                            {sTitle}{'subscriptionId' in o && ' · اشتراك'}
                          </p>
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                            {o.customerName || 'عميل كلينزو'}
                          </p>
                          <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                            <span>#{o.id}</span>
                            {!('subscriptionId' in o) && <span className="font-black text-sky-600 dark:text-sky-400">{o.finalPrice || 0} ج.م</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 3. DAY VIEW TIMELINE                                          */}
      {/* ------------------------------------------------------------- */}
      <div className={cn(
        'min-w-0 space-y-3 rounded-2xl border border-slate-200/80 bg-white p-3 shadow-xs sm:p-5 md:space-y-4 md:rounded-3xl dark:border-[#133B61] dark:bg-slate-900',
        viewMode !== 'day' && 'md:hidden'
      )}>
        <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="text-sm leading-snug sm:text-base font-black text-slate-900 dark:text-white">
              مواعيد اليوم ({new Intl.DateTimeFormat('ar-EG', {
                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
              }).format(currentDate)})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              إجمالي المواعيد المحجوزة لهذا اليوم: {dayViewOrders.length} حجز
            </p>
          </div>
          {viewMode === 'day' && (
            <button type="button" onClick={() => setViewMode('month')}
              className="min-h-11 shrink-0 text-xs font-bold text-sky-600 hover:text-sky-700 dark:text-sky-400">
              العودة للشهر
            </button>
          )}
        </div>

        {dayViewOrders.length === 0 ? (
          <div className="py-16 text-center text-slate-400 dark:text-slate-500 space-y-3">
            <CalendarDays className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600" />
            <p className="text-sm font-semibold">{isLoading ? 'جاري تحميل المواعيد…' : 'لا توجد حجوزات مجدولة في هذا اليوم'}</p>
            <button
              onClick={handleToday}
              className="px-3.5 py-1.5 rounded-xl bg-sky-500 text-white text-xs font-bold shadow-xs hover:bg-sky-600 transition-colors"
            >
              الانتقال لليوم
            </button>
          </div>
        ) : (
          <div className="space-y-2.5 sm:space-y-3">
            {dayViewOrders.map((o) => {
              const cfg = statusConfig(o.status);
              const sTitle =
                o.service?.title ||
                (o as any).serviceSnapshot?.title ||
                'خدمة كلينزو';

              return (
                <div
                  key={o.id}
                  onClick={() => selectAppointment(o)}
                  className={cn(
                    'flex min-w-0 cursor-pointer flex-col justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50/40 px-3 pb-1 pt-2.5 shadow-xs dark:border-[#133B61] dark:bg-[#101827] md:flex-row md:items-center md:gap-4 md:bg-white md:p-4 md:dark:bg-slate-900',
                    o.status === 'cancelled' && 'opacity-75'
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="inline-flex items-center gap-1 text-xs font-black text-slate-900 sm:text-sm dark:text-white">
                        <Clock className="size-3.5 shrink-0 text-sky-500" />
                        <TimeRangeDisplay time={o.time} start={getAppointmentStart(o)} end={o.scheduledEnd} format12 />
                      </span>
                      <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-bold', cfg.badge)}>
                        {cfg.label}
                      </span>
                      <bdi dir="ltr" className="break-all font-mono text-[10px] text-slate-500 dark:text-slate-400">#{o.id}</bdi>
                    </div>

                    <h3 className="break-words text-sm font-bold leading-snug text-slate-900 dark:text-white">
                      {sTitle}{'subscriptionId' in o && ' · اشتراك'}
                    </h3>

                    {!('subscriptionId' in o) && <AdminCreatedBadge createdVia={o.metadata?.createdVia} />}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 md:gap-4 md:text-xs">
                      <span className="flex min-w-0 items-center gap-1 wrap-anywhere">
                        <User className="w-3.5 h-3.5 text-slate-400" />
                        {o.customerName || 'عميل كلينزو'}
                      </span>
                      {o.customerPhone && (
                        <span className="flex items-center gap-1 font-mono" dir="ltr">
                          <Phone className="w-3.5 h-3.5 text-slate-400" />
                          {o.customerPhone}
                        </span>
                      )}
                      <span className="flex min-w-0 items-center gap-1 wrap-anywhere">
                        <HardHat className="w-3.5 h-3.5 text-indigo-500" />
                        {o.technician?.name || 'فني غير محدد'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-0.5 dark:border-[#133B61] md:flex-col md:items-end md:border-0 md:pt-0">
                    {!('subscriptionId' in o) && <bdi dir="ltr" className="text-sm font-black text-sky-700 dark:text-sky-400">{o.finalPrice || 0} ج.م</bdi>}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectAppointment(o);
                      }}
                      className="ms-auto inline-flex min-h-11 items-center rounded-xl px-0.5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-sky-500 md:ms-0"
                    >
                      <span className="rounded-full bg-[#0866C6] px-3 py-1.5 text-white hover:bg-[#06529E]">عرض التفاصيل</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 4. SELECTED BOOKING DETAILS MODAL                             */}
      {/* ------------------------------------------------------------- */}
      <SubscriptionVisitDetailsModal
        visit={selectedVisit}
        isOpen={Boolean(selectedVisit)}
        onClose={() => setSelectedVisit(null)}
      />
      {ordersFailed && <p role="alert" className="rounded-xl border p-3 text-sm">
        تعذر تحميل الحجوزات. <button type="button" className="min-h-11 px-2 font-bold text-sky-600"
          onClick={() => void fetchCalendarOrders()}>إعادة المحاولة</button>
      </p>}

      {selectedBooking && (
        <dialog
          ref={bookingDialogRef}
          role="dialog"
          aria-labelledby="calendar-booking-title"
          onCancel={event => { event.preventDefault(); if (!updatingStatus) setSelectedBooking(null); }}
          className="fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-md overflow-x-hidden overflow-y-auto overscroll-contain rounded-3xl border border-slate-200 bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/60 backdrop:backdrop-blur-xs dark:border-slate-800 dark:bg-slate-900 dark:text-white"
        >
          <div className="min-w-0 space-y-4 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex min-w-0 items-start gap-2">
                <CalendarIcon className="mt-0.5 size-4 shrink-0 text-sky-500" />
                <h3 id="calendar-booking-title" className="min-w-0 text-sm font-bold text-slate-900 dark:text-white">
                  تفاصيل موعد الحجز <bdi dir="ltr" className="inline-block break-all">#{selectedBooking.id}</bdi>
                </h3>
              </div>
              <button
                onClick={() => setSelectedBooking(null)}
                disabled={updatingStatus}
                className="min-h-11 min-w-11 shrink-0 text-slate-500 hover:text-slate-600 dark:hover:text-white text-xs font-bold"
              >
                إغلاق ✕
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 p-3 dark:bg-slate-800/50">
                <div className="min-w-0 wrap-anywhere">
                  <p className="font-bold text-slate-900 dark:text-white">
                    {selectedBooking.service?.title ||
                      (selectedBooking as any).serviceSnapshot?.title ||
                      'خدمة كلينزو'}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    العميل: {selectedBooking.customerName || 'عميل كلينزو'}
                    {selectedBooking.customerPhone && <> <bdi dir="ltr">({selectedBooking.customerPhone})</bdi></>}
                  </p>
                </div>
                <span className="font-black text-sky-600 dark:text-sky-400 text-sm">
                  {selectedBooking.finalPrice || 0} ج.م
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2 text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/30">
                  <Clock className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                  <span>
                    <TimeRangeDisplay time={selectedBooking.time} start={getAppointmentStart(selectedBooking)} end={selectedBooking.scheduledEnd} format12 />
                  </span>
                </div>
                <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/30">
                  <HardHat className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  <span className="truncate">
                    {selectedBooking.technician ? selectedBooking.technician.name : 'فني غير محدد'}
                  </span>
                </div>
              </div>

              {/* Service Duration & Travel Buffer breakdown */}
              <div className="p-2.5 rounded-xl bg-slate-100/70 dark:bg-slate-800/80 border border-slate-200/50 dark:border-slate-700/50 text-[11px] space-y-1">
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>التاريخ المحجوز:</span>
                  <span className="font-bold text-slate-900 dark:text-white font-mono">
                    {selectedBooking.date}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>مدة الخدمة الفعلية:</span>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {selectedBooking.serviceDurationMinutes || selectedBooking.duration || 60} دقيقة
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                  <span>الحالة الحالية:</span>
                  <span className={cn('px-2 py-0.5 rounded-full font-bold text-[10px]', statusConfig(selectedBooking.status).badge)}>
                    {statusConfig(selectedBooking.status).label}
                  </span>
                </div>
              </div>

              <p className="text-slate-500 dark:text-slate-400 text-[11px]">
                العنوان:{' '}
                {selectedBooking.address
                  ? `${selectedBooking.address.governorate || ''}، ${selectedBooking.address.city || ''} ${selectedBooking.address.area ? `- ${selectedBooking.address.area}` : ''}`
                  : 'غير محدد'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <Link
                href={`/admin/orders/${selectedBooking.id}`}
                className="inline-flex min-h-11 items-center gap-1.5 text-xs font-bold text-sky-500 hover:text-sky-600"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>فتح صفحة الطلب الكاملة</span>
              </Link>

              <div className="flex flex-wrap items-center gap-2">
                {canAssignBooking && !assignOpen && (
                  <button type="button" disabled={updatingStatus} onClick={() => void openTechnicianSelection()}
                    className="min-h-11 rounded-xl bg-indigo-600 px-3 text-xs font-bold text-white disabled:opacity-50">
                    {hasTechnician ? 'تغيير الفني' : 'تعيين فني'}
                  </button>
                )}
                {canChangeStatus('on_the_way') && bookingStatus === 'assigned' && hasTechnician && (
                  <button type="button" disabled={updatingStatus}
                    onClick={() => void handleUpdateStatus(selectedBooking.id, 'on_the_way')}
                    className="min-h-11 rounded-xl bg-sky-600 px-3 text-xs font-bold text-white disabled:opacity-50">
                    الفني في الطريق
                  </button>
                )}
                {nextAction && canChangeStatus(nextAction.status) && (
                  <button
                    onClick={() => handleUpdateStatus(selectedBooking.id, nextAction.status)}
                    disabled={updatingStatus}
                    className="min-h-11 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors disabled:opacity-50"
                  >
                    {nextAction.label}
                  </button>
                )}
                {canReopen && bookingStatus === 'cancelled' && selectedBooking.cancellationSource === 'admin' && (
                  <Link href={`/admin/orders/${selectedBooking.id}#undo-cancellation`}
                    className="inline-flex min-h-11 items-center rounded-xl border px-3 text-xs font-bold">
                    التراجع عن الإلغاء
                  </Link>
                )}
                {canChangeStatus('cancelled') && canCancelBooking && (
                  <button
                    onClick={() => handleUpdateStatus(selectedBooking.id, 'cancelled')}
                    disabled={updatingStatus}
                    className="min-h-11 px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 text-rose-600 text-xs font-bold transition-colors disabled:opacity-50"
                  >
                    {approvalPending ? 'الموافقة على طلب الإلغاء' : 'إلغاء الموعد'}
                  </button>
                )}
              </div>
            </div>
            {canAssignBooking && assignOpen && (
              <form className="space-y-2 rounded-xl border p-3" onSubmit={event => {
                event.preventDefault();
                if (!technicianId || technicianLoad !== 'ready') return;
                void runBookingAction(selectedBooking.id, () => cleanzoApi.admin.assignTechnician(
                  selectedBooking.id, technicianId, bookingStatus === 'confirmed' ? 'confirmed' : undefined,
                ), 'تم تعيين الفني بنجاح');
              }}>
                <label className="grid gap-1 text-xs font-bold">
                  الفني المسؤول
                  <select value={technicianId} onChange={event => setTechnicianId(event.target.value)}
                    disabled={updatingStatus || technicianLoad !== 'ready'} required
                    className="min-h-11 min-w-0 rounded-xl border bg-white px-2 dark:bg-slate-900">
                    <option value="">{technicianLoad === 'loading' ? 'جاري التحميل…' : 'اختر فنيًا'}</option>
                    {technicianOptions.map(tech => <option key={tech.id} value={tech.id}>{tech.name}</option>)}
                  </select>
                </label>
                {technicianLoad === 'error' && <button type="button" className="min-h-11 text-xs font-bold text-sky-600"
                  onClick={() => void openTechnicianSelection()}>تعذر تحميل الفنيين، إعادة المحاولة</button>}
                {technicianLoad === 'ready' && !technicianOptions.length && <p className="text-xs">لا يوجد فنيون نشطون.</p>}
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={updatingStatus || !technicianId || technicianLoad !== 'ready'}
                    className="min-h-11 rounded-xl bg-indigo-600 px-3 text-xs font-bold text-white disabled:opacity-50">حفظ التعيين</button>
                  <button type="button" disabled={updatingStatus} onClick={() => setAssignOpen(false)}
                    className="min-h-11 rounded-xl border px-3 text-xs font-bold">رجوع</button>
                </div>
              </form>
            )}
          </div>
        </dialog>
      )}
    </div>
  );
}
