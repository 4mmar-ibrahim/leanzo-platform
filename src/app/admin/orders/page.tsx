'use client';

import { formatTimeTo12Hour } from '@/lib/timeUtils';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Search,
  Filter,
  Download,
  Plus,
  Eye,
  CheckCircle2,
  XCircle,
  HardHat,
  Trash2,
  Calendar,
  Layers,
  ArrowUpDown,
  RefreshCw,
  Loader2,
  ChevronRight,
  ChevronLeft,
  Printer,
  PlayCircle,
} from 'lucide-react';
import { useOrderStore } from '@/store/useOrderStore';
import { useTechnicianStore } from '@/store/useTechnicianStore';
import { generateOfficialInvoiceHtml, printHtmlDocument } from '@/lib/printUtils';
import { OrderStatus, ServiceCategory } from '@/types';
import { Sparkles, ShoppingBag } from 'lucide-react';
import { apiDelete, apiGet } from '@/lib/api';
import { cleanzoApi } from '@/lib/api/cleanzoApi';
import { Dialog } from '@/components/ui/Dialog';
import { TimeRangeDisplay } from '@/components/common/TimeRangeDisplay';
import { AdminCreatedBadge } from '@/components/admin/AdminCreatedBadge';
import { SubscriptionVisitDetailsModal } from '@/components/admin/orders/SubscriptionVisitDetailsModal';
import GlobalFilterEngine, {
  GlobalFilterValues,
  computeDatesForPreset,
  DynamicFilterField,
  StatusOption,
} from '@/components/admin/GlobalFilterEngine';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useAdminStore } from '@/store/useAdminStore';
import { useServiceStore } from '@/store/useServiceStore';
import { canSetOrderStatus, hasPermission } from '@/lib/permissions';
import { getCategoryDisplayName, computeOrderCategory } from '@/lib/services/categoryUtils';
import { doesOrderInvolveCategory } from '@/lib/bookingEngine';

const ORDER_STATUS_OPTIONS: StatusOption[] = [
  { label: 'الكل', value: 'all' },
  { label: 'قيد المراجعة', value: 'pending', colorClass: 'bg-amber-500 text-white' },
  { label: 'مؤكد', value: 'confirmed', colorClass: 'bg-sky-500 text-white' },
  { label: 'تم تعيين فني', value: 'assigned', colorClass: 'bg-indigo-500 text-white' },
  { label: 'قيد التنفيذ', value: 'in_progress', colorClass: 'bg-blue-600 text-white' },
  { label: 'مكتمل', value: 'completed', colorClass: 'bg-emerald-600 text-white' },
  { label: 'ملغي', value: 'cancelled', colorClass: 'bg-rose-600 text-white' },
];

export default function AdminOrdersPage() {
  const currentAdmin = useAdminStore((s) => s.currentAdmin);
  const canChangeStatus = (status: OrderStatus) => canSetOrderStatus(currentAdmin, status);
  const canReopen = ['reopen', 'edit', 'manage'].some(action => hasPermission(currentAdmin, `orders.${action}`));
  const canEditBooking = hasPermission(currentAdmin, 'orders.edit') && currentAdmin?.role !== 'technician';
  const canAssignTechnician = ['assign', 'assign_technician', 'change_technician', 'edit', 'manage']
    .some(action => hasPermission(currentAdmin, `orders.${action}`));
  const canDeleteVisit = hasPermission(currentAdmin, 'subscriptions.delete');
  const canDeleteOrder = hasPermission(currentAdmin, 'orders.delete');
  const canExportCSV = hasPermission(currentAdmin, 'reports.export') || hasPermission(currentAdmin, 'orders.view');

  const orders = useOrderStore((s) => s.orders);
  const fetchAdminOrders = useOrderStore((s) => s.fetchAdminOrders);
  const updateOrderStatusApi = useOrderStore((s) => s.updateOrderStatusApi);
  const deleteOrder = useOrderStore((s) => s.deleteOrder);
  const isLoading = useOrderStore((s) => s.isLoading);
  const technicians = useTechnicianStore((s) => s.technicians);
  const fetchTechnicians = useTechnicianStore((s) => s.fetchTechnicians);

  const categories = useServiceStore((s) => s.categories);
  const fetchCategories = useServiceStore((s) => s.fetchCategories);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  const dynamicFields = React.useMemo<DynamicFilterField[]>(() => {
    const baseCatOptions = (categories && categories.length > 0)
      ? categories.map((c) => ({
          label: `${c.name} (${c.slug})`,
          value: c.slug,
        }))
      : [
          { label: 'خدمات غسيل وتنظيف السيارات (Car)', value: 'car' },
          { label: 'خدمات تنظيف المنازل والأثاث (Home)', value: 'home' },
        ];

    const catOptions = [
      ...baseCatOptions,
      { label: 'طلبات مدمجة ومختلطة (Mixed)', value: 'mixed' },
    ];

    return [
      {
        id: 'category',
        label: 'نوع الخدمة',
        type: 'select' as const,
        placeholder: 'كافة التصنيفات',
        options: catOptions,
      },
      {
        id: 'priceRange',
        label: 'نطاق السعر الإجمالي (ج.م)',
        type: 'number-range' as const,
        minPlaceholder: 'أدنى سعر',
        maxPlaceholder: 'أعلى سعر',
      },
    ];
  }, [categories]);

  const [filterValues, setFilterValues] = useState<GlobalFilterValues>(() => ({
    search: '',
    datePreset: 'today',
    ...computeDatesForPreset('today'),
    status: 'all',
    dynamicFilters: {},
    sortBy: 'createdAt',
    sortOrder: 'desc',
  }));

  const [orderType, setOrderType] = useState<'all' | 'normal' | 'subscription'>('all');
  const [subscriptionVisits, setSubscriptionVisits] = useState<any[]>([]);
  const [selectedVisitForModal, setSelectedVisitForModal] = useState<any | null>(null);

  const [loadingVisits, setLoadingVisits] = useState(true);
  const visitRequest = useRef(0);
  const { dateFrom, dateTo } = filterValues;
  const fetchSubscriptionVisits = useCallback(async () => {
    const requestId = ++visitRequest.current;
    setLoadingVisits(true);
    try {
      const query = new URLSearchParams({ limit: '100', dateFrom, dateTo });
      const visits: any[] = [];
      let pages = 1;
      for (let page = 1; page <= pages && requestId === visitRequest.current; page++) {
        query.set('page', String(page));
        const { data } = await apiGet<{ visits: any[]; pagination: { totalPages: number } }>(
          `/subscriptions/admin/visits/all?${query}`, { isAdmin: true }
        );
        visits.push(...data.visits);
        pages = data.pagination.totalPages;
      }
      if (requestId === visitRequest.current) setSubscriptionVisits(visits);
    } catch (error) {
      if (requestId === visitRequest.current) console.warn('Failed to load subscription visits:', error);
    } finally {
      if (requestId === visitRequest.current) setLoadingVisits(false);
    }
  }, [dateFrom, dateTo]);

  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);
  const [bulkTechnicianId, setBulkTechnicianId] = useState('');
  const [page, setPage] = useState(1);
  const itemsPerPage = 10;
  const [orderToDelete, setOrderToDelete] = useState<{ id: string; itemType: 'normal' | 'subscription'; serviceTitle: string; customerName: string; price: number } | null>(null);
  const [isDeletingOrder, setIsDeletingOrder] = useState<boolean>(false);

  const handleDeleteOrder = async () => {
    if (!orderToDelete) return;
    setIsDeletingOrder(true);
    try {
      if (orderToDelete.itemType === 'subscription') {
        const { data } = await apiDelete<{ deleted: boolean }>(
          `/subscriptions/admin/visits/${encodeURIComponent(orderToDelete.id)}`, { isAdmin: true }
        );
        if (data?.deleted !== true) {
          throw new Error('الخادم لم يؤكد حذف الزيارة نهائيًا.');
        }
        setSubscriptionVisits(visits => visits.filter(visit => visit.id !== orderToDelete.id));
        void fetchSubscriptionVisits();
      } else {
        await deleteOrder(orderToDelete.id);
      }
      toast.success(orderToDelete.itemType === 'subscription' ? 'تم حذف الزيارة الملغية نهائياً' : 'تم حذف الطلب نهائياً');
      setOrderToDelete(null);
    } catch (err: any) {
      toast.error(err.message || 'فشل حذف الطلب');
    } finally {
      setIsDeletingOrder(false);
    }
  };


  // Query server when filters change
  const loadOrders = useCallback(() => {
    const params: any = {
      sortBy: 'createdAt',
      sortOrder: 'desc',
    };
    if (filterValues.search.trim()) params.search = filterValues.search.trim();
    if (filterValues.status && filterValues.status !== 'all') params.status = filterValues.status;
    if (filterValues.dateFrom) params.bookingDateFrom = filterValues.dateFrom;
    if (filterValues.dateTo) params.bookingDateTo = filterValues.dateTo;
    if (filterValues.dynamicFilters.category && filterValues.dynamicFilters.category !== 'all') {
      params.category = filterValues.dynamicFilters.category;
    }
    if (filterValues.dynamicFilters.priceRange?.min !== undefined) {
      params.minPrice = filterValues.dynamicFilters.priceRange.min;
    }
    if (filterValues.dynamicFilters.priceRange?.max !== undefined) {
      params.maxPrice = filterValues.dynamicFilters.priceRange.max;
    }

    fetchAdminOrders(params, { allPages: true });
  }, [filterValues, fetchAdminOrders]);

  useEffect(() => {
    loadOrders();
    fetchTechnicians();
    fetchSubscriptionVisits();

    const handleBookingChanged = () => {
      loadOrders();
      fetchSubscriptionVisits();
    };

    window.addEventListener('cleanzo:booking-changed', handleBookingChanged);
    window.addEventListener('focus', handleBookingChanged);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        bc = new BroadcastChannel('cleanzo_availability');
        bc.onmessage = (event) => {
          if (event.data?.type?.startsWith('BOOKING_') || event.data?.type === 'BOOKING_CHANGED') {
            handleBookingChanged();
          }
        };
      }
    } catch {}

    return () => {
      window.removeEventListener('cleanzo:booking-changed', handleBookingChanged);
      window.removeEventListener('focus', handleBookingChanged);
      if (bc) {
        try {
          bc.close();
        } catch {}
      }
    };
  }, [loadOrders, fetchTechnicians, fetchSubscriptionVisits]);

  const handleFilterChange = useCallback((newValues: GlobalFilterValues) => {
    setFilterValues(newValues);
    setPage(1);
  }, []);

  const matchesAppointmentDate = (date: string) => {
    const day = date?.slice(0, 10);
    return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
  };

  // Filter and sort locally if store has in-memory modifications or offline
  const filtered = orders.filter((o) => {
    const matchStatus = filterValues.status === 'all' || o.status === filterValues.status;
    const cat = filterValues.dynamicFilters.category;
    const computedCat = computeOrderCategory(o);
    const matchCategory =
      !cat ||
      cat === 'all' ||
      computedCat === cat ||
      o.category === cat ||
      doesOrderInvolveCategory(o, cat);
    const q = filterValues.search.trim().toLowerCase();
    const matchSearch =
      !q ||
      o.id.toLowerCase().includes(q) ||
      o.service.title.toLowerCase().includes(q) ||
      (o.address?.area && o.address.area.toLowerCase().includes(q)) ||
      (o.notes && o.notes.toLowerCase().includes(q));

    const minP = filterValues.dynamicFilters.priceRange?.min;
    const maxP = filterValues.dynamicFilters.priceRange?.max;
    const price = Number(o.finalPrice) || 0;
    const matchPrice =
      (minP === undefined || price >= minP) && (maxP === undefined || price <= maxP);

    return matchesAppointmentDate(o.date) && matchStatus && matchCategory && matchSearch && matchPrice;
  });

  // Filter Subscription Visits (TASK 05)
  const filteredVisits = subscriptionVisits.filter((v: any) => {
    const matchStatus = filterValues.status === 'all' || v.status === filterValues.status;
    const cat = filterValues.dynamicFilters.category;
    const matchCategory = !cat || cat === 'all' || v.category === cat || v.service?.category === cat;
    const q = filterValues.search.trim().toLowerCase();
    const matchSearch =
      !q ||
      v.id.toLowerCase().includes(q) ||
      (v.subscriptionId && v.subscriptionId.toLowerCase().includes(q)) ||
      (v.customerName && v.customerName.toLowerCase().includes(q)) ||
      (v.customerPhone && v.customerPhone.includes(q)) ||
      (v.service?.title && v.service.title.toLowerCase().includes(q));

    return matchesAppointmentDate(v.date) && matchStatus && matchCategory && matchSearch;
  });

  // Unified items list
  const combinedItems: Array<{
    id: string;
    itemType: 'normal' | 'subscription';
    serviceTitle: string;
    category: string;
    date: string;
    time: string;
    area: string;
    price: number;
    status: OrderStatus;
    technicianName: string;
    raw: any;
  }> = [];

  if (orderType === 'all' || orderType === 'normal') {
    filtered.forEach((o) => {
      combinedItems.push({
        id: o.id,
        itemType: 'normal',
        serviceTitle: o.service?.title || (o as any).serviceSnapshot?.title || 'خدمة كلينزو',
        category: o.category || 'car',
        date: o.date,
        time: o.time,
        area: o.address?.area || 'المنطقة',
        price: Number(o.finalPrice) || 0,
        status: o.status,
        technicianName: o.technician?.name || 'لم يُعيّن فني',
        raw: o,
      });
    });
  }

  if (orderType === 'all' || orderType === 'subscription') {
    filteredVisits.forEach((v) => {
      combinedItems.push({
        id: v.id,
        itemType: 'subscription',
        serviceTitle: `${v.service?.title || 'خدمة كلينزو'} (${v.subscription?.plan?.name || (v.subscription?.planSnapshot as any)?.name || 'باقة اشتراك'})`,
        category: v.category || v.service?.category || 'car',
        date: v.date,
        time: v.time,
        area: (v.address as any)?.area || (v.subscription?.address as any)?.area || 'المنطقة',
        price: Math.round((v.subscription?.price || 0) / (v.subscription?.totalVisits || 1)),
        status: v.status as OrderStatus,
        technicianName: (v.technician as any)?.name || 'لم يُعيّن فني',
        raw: v,
      });
    });
  }

  combinedItems.sort((a, b) =>
    (Date.parse(b.raw.createdAt) || 0) - (Date.parse(a.raw.createdAt) || 0) ||
    a.id.localeCompare(b.id)
  );

  const loadingAppointments = (orderType !== 'subscription' && isLoading) || (orderType !== 'normal' && loadingVisits);
  const totalPages = Math.ceil(combinedItems.length / itemsPerPage) || 1;
  const visiblePage = Math.min(page, totalPages);
  const paginatedOrders = combinedItems.slice((visiblePage - 1) * itemsPerPage, visiblePage * itemsPerPage);

  const visibleNormalOrders = paginatedOrders.filter(order => order.itemType === 'normal');
  const selectedOrders = visibleNormalOrders.filter(order => selectedOrderIds.includes(order.id));
  const allVisibleSelected = visibleNormalOrders.length > 0 && selectedOrders.length === visibleNormalOrders.length;
  const pendingOrders = selectedOrders.filter(order => order.status === 'pending');
  const confirmedOrders = selectedOrders.filter(order => order.status === 'confirmed');
  const readyOrders = selectedOrders.filter(order => order.status === 'assigned' || order.status === 'on_the_way');
  const executingOrders = selectedOrders.filter(order => order.status === 'in_progress');
  const cancellableOrders = selectedOrders.filter(order => order.status !== 'completed' && order.status !== 'cancelled');

  const toggleSelectAll = () => {
    setSelectedOrderIds(allVisibleSelected ? [] : visibleNormalOrders.map(order => order.id));
  };

  const toggleSelectOrder = (id: string) => {
    setSelectedOrderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleQuickStatus = async (orderId: string, status: OrderStatus, note?: string) => {
    try {
      const canAddNote = ['add_note', 'edit_note', 'edit', 'manage'].some(action => hasPermission(currentAdmin, `orders.${action}`));
      await updateOrderStatusApi(orderId, status, canAddNote ? note : undefined);
      const statusLabelsAr: Record<string, string> = {
        pending: 'قيد المراجعة',
        confirmed: 'مؤكد',
        assigned: 'تم تعيين فني',
        in_progress: 'قيد التنفيذ',
        completed: 'مكتمل',
        cancelled: 'ملغي',
      };
      toast.success(`تم تحديث حالة الطلب #${orderId} إلى: ${statusLabelsAr[status] || status}`);
    } catch (err: any) {
      toast.error(err?.message || 'فشل تحديث حالة الطلب');
    }
  };

  const runBulkAction = async (targets: { id: string }[], update: (id: string) => Promise<unknown>) => {
    if (bulkBusy || targets.length === 0) return;
    setBulkBusy(true);
    const succeeded = new Set<string>();
    const failures: string[] = [];
    try {
      for (const { id } of targets) {
        try {
          await update(id);
          succeeded.add(id);
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'تعذر تنفيذ الإجراء';
          failures.push(`#${id.slice(-6)}: ${reason}`);
        }
      }
      setSelectedOrderIds(ids => ids.filter(id => !succeeded.has(id)));
      if (succeeded.size) toast.success(`تم تحديث ${succeeded.size} من ${targets.length} طلبات`);
      if (failures.length) toast.error(`تعذر تحديث ${failures.length} طلبات`, { description: failures[0] });
      loadOrders();
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkStatusActions = [
    { targets: pendingOrders, status: 'confirmed', label: 'استلام' },
    { targets: readyOrders, status: 'in_progress', label: 'بدء التنفيذ' },
    { targets: executingOrders, status: 'completed', label: 'إكمال' },
    { targets: cancellableOrders, status: 'cancelled', label: 'إلغاء' },
  ] as const;

  const handleExportCSV = () => {
    const header = 'رقم الطلب,الخدمة,التصنيف,التاريخ,الوقت,السعر,الحالة\n';
    const rows = filtered
      .map(
        (o) =>
          `"${o.id}","${o.service.title}","${o.category}","${o.date}","${formatTimeTo12Hour(o.time, { locale: 'ar' })}","${o.finalPrice}","${o.status}"`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cleanzo-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    toast.success('تم تصدير ملف الطلبات (CSV) بنجاح');
  };

  const statusBadge = (status: OrderStatus) => {
    switch (status) {
      case 'pending':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400">
            قيد المراجعة
          </span>
        );
      case 'confirmed':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400">
            مؤكد
          </span>
        );
      case 'assigned':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            تم تعيين فني
          </span>
        );
      case 'in_progress':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-blue-500/10 text-blue-600 dark:text-blue-400">
            قيد التنفيذ
          </span>
        );
      case 'completed':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            مكتمل
          </span>
        );
      case 'cancelled':
        return (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400">
            ملغي
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
            إدارة الطلبات والحجوزات
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            إجمالي {filtered.length} حجز مسجل عبر المنصة
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/admin/orders/new"
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-black bg-[#0866C6] hover:bg-[#07529E] text-white shadow-md shadow-[#0866C6]/20 transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>إنشاء حجز جديد</span>
          </Link>
          <button
            onClick={() => { loadOrders(); void fetchSubscriptionVisits(); }}
            disabled={loadingAppointments}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-xs"
          >
            <RefreshCw className={cn('w-4 h-4', loadingAppointments && 'animate-spin text-sky-500')} />
            <span>تحديث</span>
          </button>
          {canExportCSV && (
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-xs"
            >
              <Download className="w-4 h-4 text-slate-500" />
              <span>تصدير CSV</span>
            </button>
          )}
        </div>
      </div>

      {/* Order Type Tabs (TASK 05 & 06) */}
      <div className="flex items-center gap-2 p-1.5 rounded-2xl bg-slate-100 dark:bg-slate-800/60 w-fit">
        <button
          type="button"
          onClick={() => {
            setOrderType('all');
            setPage(1);
          }}
          className={cn(
            'flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all',
            orderType === 'all'
              ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          )}
        >
          <span>الكل</span>
          <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-slate-200 dark:bg-slate-800">
            {orders.length + subscriptionVisits.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            setOrderType('normal');
            setPage(1);
          }}
          className={cn(
            'flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all',
            orderType === 'normal'
              ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          )}
        >
          <span>الطلبات العادية</span>
          <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-slate-200 dark:bg-slate-800">
            {orders.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            setOrderType('subscription');
            setPage(1);
          }}
          className={cn(
            'flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all',
            orderType === 'subscription'
              ? 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          )}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>زيارات الاشتراكات</span>
          <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400">
            {subscriptionVisits.length}
          </span>
        </button>
      </div>

      {/* Global Filter Engine */}
      <GlobalFilterEngine
        initialValues={filterValues}
        searchPlaceholder="بحث برقم الطلب أو الزيارة، اسم العميل، الهاتف، أو الخدمة..."
        statusOptions={ORDER_STATUS_OPTIONS}
        dynamicFields={dynamicFields}
        onFilterChange={handleFilterChange}
      />

      {selectedOrders.length > 0 && (bulkStatusActions.some(action => action.targets.length > 0 && canChangeStatus(action.status)) || canAssignTechnician) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50 p-3 text-xs dark:border-sky-800 dark:bg-sky-950/40">
          <span className="font-bold text-sky-700 dark:text-sky-300">تم تحديد {selectedOrders.length} طلبات</span>
          <div className="flex flex-wrap items-center gap-2">
            {canAssignTechnician && confirmedOrders.length > 0 && (
              <button type="button" disabled={bulkBusy}
                onClick={() => { setBulkTechnicianId(''); setBulkAssignOpen(true); }}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-indigo-600 px-3 font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
                <HardHat className="size-4" aria-hidden="true" />
                تعيين فني ({confirmedOrders.length})
              </button>
            )}
            {bulkStatusActions.filter(action => action.targets.length > 0 && canChangeStatus(action.status)).map(action => (
              <button key={action.status} type="button" disabled={bulkBusy}
                onClick={() => void runBulkAction(action.targets, id => updateOrderStatusApi(id, action.status))}
                className={cn('min-h-11 rounded-xl px-3 font-bold text-white disabled:opacity-50',
                  action.status === 'cancelled' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-sky-600 hover:bg-sky-700')}>
                {action.label} ({action.targets.length})
              </button>
            ))}
          </div>
        </div>
      )}

      {bulkAssignOpen && (
        <Dialog isOpen onClose={() => { if (!bulkBusy) setBulkAssignOpen(false); }}
          title="تعيين فني للطلبات المؤكدة" maxWidth="sm">
          <form className="space-y-4" onSubmit={async event => {
            event.preventDefault();
            if (!canAssignTechnician || !bulkTechnicianId || bulkBusy) return;
            await runBulkAction(confirmedOrders, id => cleanzoApi.admin.assignTechnician(id, bulkTechnicianId, 'confirmed'));
            setBulkAssignOpen(false);
          }}>
            <label className="block space-y-1 text-sm font-semibold">
              <span>الفني المسؤول</span>
              <select required disabled={bulkBusy} value={bulkTechnicianId}
                onChange={event => setBulkTechnicianId(event.target.value)}
                className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-900">
                <option value="">{technicians.length ? 'اختر فنيًا' : 'لا يوجد فنيون متاحون للاختيار'}</option>
                {technicians.map(technician => <option key={technician.id} value={technician.id}>{technician.name}</option>)}
              </select>
            </label>
            <button type="submit" disabled={bulkBusy || !bulkTechnicianId || confirmedOrders.length === 0}
              className="min-h-11 rounded-xl bg-indigo-600 px-4 text-sm font-bold text-white disabled:opacity-50">
              {bulkBusy ? 'جاري التعيين…' : `تعيين الفني لـ ${confirmedOrders.length} طلبات`}
            </button>
          </form>
        </Dialog>
      )}

      {/* Orders List Container */}
      <div className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 overflow-hidden shadow-xs">
        {/* MOBILE CARDS VIEW (< 768px) */}
        <div className="block md:hidden divide-y divide-slate-100 dark:divide-slate-800">
          {paginatedOrders.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              {loadingAppointments ? 'جاري تحميل المواعيد…' : 'لا توجد طلبات أو زيارات مطابقة لمعايير البحث الحالية.'}
            </div>
          ) : (
            paginatedOrders.map((order) => {
              const isSelected = selectedOrderIds.includes(order.id);
              const isSub = order.itemType === 'subscription';

              return (
                <div
                  key={`${order.itemType}-${order.id}`}
                  className={cn(
                    'p-4 space-y-3 transition-colors',
                    isSelected ? 'bg-sky-50/50 dark:bg-sky-950/20' : ''
                  )}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {!isSub && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={bulkBusy}
                          onChange={() => toggleSelectOrder(order.id)}
                          className="rounded-sm border-slate-400"
                        />
                      )}
                      <span className="font-bold text-slate-900 dark:text-white font-mono text-xs">
                        #{String(order.id).slice(-6)}
                      </span>
                      {isSub && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20">
                          زيارة اشتراك
                        </span>
                      )}
                    </div>
                    <div>{statusBadge(order.status)}{order.itemType === 'normal' && <span className="ms-1"><AdminCreatedBadge createdVia={order.raw.metadata?.createdVia} /></span>}{order.raw.metadata?.editedByAdminAt && <span className="ms-1 inline-flex rounded-full bg-sky-500/10 px-2 py-1 text-xs font-bold text-sky-700 dark:text-sky-300">معدل</span>}</div>
                  </div>

                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {order.serviceTitle}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      {order.date} — <TimeRangeDisplay time={order.time} start={order.raw.scheduledStart} end={order.raw.scheduledEnd} format12 /> ({order.area})
                    </span>
                    <span className="font-bold text-sky-600 dark:text-sky-400 font-mono">
                      {order.price} ج.م {isSub && <span className="text-[9px] font-normal text-slate-400">(زيارة)</span>}
                    </span>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400">
                      {order.technicianName}
                    </span>
                    <div className="flex items-center gap-2">
                          {!isSub && (
                            order.status === 'cancelled' && order.raw.cancellationSource === 'admin' && canReopen
                              ? <Link href={`/admin/orders/${order.id}#undo-cancellation`} className="inline-flex min-h-11 items-center rounded-lg border px-2 text-xs font-bold">تراجع عن الإلغاء</Link>
                              : canEditBooking && !['cancelled', 'completed', 'in_progress'].includes(order.status) && order.raw.metadata?.cancellationRequest?.status !== 'pending' &&
                                <Link href={`/admin/orders/${order.id}#edit-order`} className="inline-flex min-h-11 items-center rounded-lg border px-2 text-xs font-bold">تعديل الطلب</Link>
                          )}
                      {isSub && canDeleteVisit && order.status === 'cancelled' && (
                        <button type="button" title="حذف الزيارة الملغية نهائياً" aria-label="حذف الزيارة الملغية نهائياً"
                          onClick={() => setOrderToDelete({ ...order, customerName: order.raw.customerName || 'العميل' })}
                          className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg bg-rose-500/10 px-2 text-[11px] font-bold text-rose-600 hover:bg-rose-600 hover:text-white dark:text-rose-400">
                          <Trash2 className="size-4" aria-hidden="true" />
                          <span>حذف نهائي</span>
                        </button>
                      )}
                      {isSub ? (
                        <button
                          type="button"
                          onClick={() => setSelectedVisitForModal(order.raw)}
                          className="px-3 py-1.5 rounded-lg bg-sky-500 text-white text-[11px] font-bold hover:bg-sky-600 transition-colors cursor-pointer flex items-center gap-1.5"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>تفاصيل الزيارة بالكامل</span>
                        </button>
                      ) : (
                        <>
                          <Link
                            href={`/admin/orders/${order.id}`}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-300"
                          >
                            تفاصيل
                          </Link>
                          {canDeleteOrder && (
                            <button
                              type="button"
                              onClick={() => setOrderToDelete({ ...order, customerName: order.raw.customerName || 'العميل' })}
                              className="min-h-11 rounded-lg bg-rose-500/10 px-2.5 text-[11px] font-bold text-rose-600 dark:text-rose-400"
                            >
                              حذف نهائياً
                            </button>
                          )}
                          {order.status === 'pending' && canChangeStatus('confirmed') && (
                            <button
                              onClick={() => handleQuickStatus(order.id, 'confirmed', 'تم استلام الطلب وتأكيده')}
                              className="px-2.5 py-1 rounded-lg bg-[#0866C6]/10 text-[#0866C6] text-[11px] font-bold hover:bg-[#0866C6] hover:text-white transition-colors cursor-pointer"
                            >
                              استلام
                            </button>
                          )}
                          {order.status === 'confirmed' && canAssignTechnician && (
                            <Link
                              href={`/admin/orders/${order.id}`}
                              className="px-2.5 py-1 rounded-lg bg-indigo-500/10 text-indigo-600 text-[11px] font-bold hover:bg-indigo-500 hover:text-white transition-colors cursor-pointer"
                            >
                              تعيين فني
                            </Link>
                          )}
                          {(order.status === 'assigned' || order.status === 'on_the_way') && canChangeStatus('in_progress') && (
                            <button
                              onClick={() => handleQuickStatus(order.id, 'in_progress', 'بدء تنفيذ الخدمة')}
                              className="px-2.5 py-1 rounded-lg bg-blue-500/10 text-blue-600 text-[11px] font-bold hover:bg-blue-600 hover:text-white transition-colors cursor-pointer"
                            >
                              بدء التنفيذ
                            </button>
                          )}
                          {order.status === 'in_progress' && canChangeStatus('completed') && (
                            <button
                              onClick={() => handleQuickStatus(order.id, 'completed', 'تم الانتهاء من تنفيذ الطلب بنجاح')}
                              className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 text-[11px] font-bold hover:bg-emerald-500 hover:text-white transition-colors cursor-pointer"
                            >
                              تم الانتهاء
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* DESKTOP TABLE VIEW (>= 768px) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 text-slate-400 font-semibold">
                <th className="py-3.5 px-4 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    disabled={bulkBusy || visibleNormalOrders.length === 0}
                    aria-label="تحديد الطلبات العادية الظاهرة"
                    onChange={toggleSelectAll}
                    className="rounded-sm border-slate-400 cursor-pointer"
                  />
                </th>
                <th className="py-3.5 px-4">رقم المعاملة</th>
                <th className="py-3.5 px-4">النوع والخدمة</th>
                <th className="py-3.5 px-4">الموعد</th>
                <th className="py-3.5 px-4">العنوان</th>
                <th className="py-3.5 px-4">السعر</th>
                <th className="py-3.5 px-4">الحالة</th>
                <th className="py-3.5 px-4">الفني</th>
                <th className="py-3.5 px-4 text-center">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {paginatedOrders.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-16 text-center text-slate-400">
                    {loadingAppointments ? 'جاري تحميل المواعيد…' : 'لا توجد طلبات أو زيارات مطابقة للبحث أو الفلاتر المختارة.'}
                  </td>
                </tr>
              ) : (
                paginatedOrders.map((order) => {
                  const isSelected = selectedOrderIds.includes(order.id);
                  const isSub = order.itemType === 'subscription';

                  return (
                    <tr
                      key={`${order.itemType}-${order.id}`}
                      className={cn(
                        'hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors',
                        isSelected ? 'bg-sky-50/40 dark:bg-sky-950/20' : ''
                      )}
                    >
                      <td className="py-3.5 px-4 text-center">
                        {!isSub ? (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={bulkBusy}
                          onChange={() => toggleSelectOrder(order.id)}
                            className="rounded-sm border-slate-400 cursor-pointer"
                          />
                        ) : (
                          <span className="text-[10px] text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                        {isSub ? (
                          <button
                            type="button"
                            onClick={() => setSelectedVisitForModal(order.raw)}
                            className="hover:text-sky-500 font-mono text-right"
                          >
                            #{String(order.id).slice(-6)}
                          </button>
                        ) : (
                          <Link
                            href={`/admin/orders/${order.id}`}
                            className="hover:text-sky-500 font-mono"
                          >
                            #{String(order.id).slice(-6)}
                          </Link>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {order.serviceTitle}
                          </span>
                          {isSub && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20">
                              اشتراك
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400">
                          {getCategoryDisplayName(computeOrderCategory(order), true)}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="text-slate-800 dark:text-slate-200">{order.date}</div>
                        <span className="text-[10px] text-slate-400"><TimeRangeDisplay time={order.time} start={order.raw.scheduledStart} end={order.raw.scheduledEnd} format12 /></span>
                      </td>
                      <td className="py-3.5 px-4 max-w-[160px] truncate text-slate-600 dark:text-slate-300">
                        {order.area}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                        {order.price} ج.م {isSub && <span className="text-[9px] font-normal text-slate-400">(زيارة)</span>}
                      </td>
                      <td className="py-3.5 px-4">{statusBadge(order.status)}{order.itemType === 'normal' && <span className="ms-1"><AdminCreatedBadge createdVia={order.raw.metadata?.createdVia} /></span>}{order.raw.metadata?.editedByAdminAt && <span className="ms-1 inline-flex rounded-full bg-sky-500/10 px-2 py-1 text-xs font-bold text-sky-700 dark:text-sky-300">معدل</span>}</td>
                      <td className="py-3.5 px-4">
                        {order.technicianName !== 'لم يُعيّن فني' ? (
                          <div className="font-semibold text-sky-600 dark:text-sky-400">
                            {order.technicianName}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">لم يُعيّن</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          {!isSub && (
                            order.status === 'cancelled' && order.raw.cancellationSource === 'admin' && canReopen
                              ? <Link href={`/admin/orders/${order.id}#undo-cancellation`} className="inline-flex min-h-11 items-center rounded-lg border px-2 text-xs font-bold">تراجع عن الإلغاء</Link>
                              : canEditBooking && !['cancelled', 'completed', 'in_progress'].includes(order.status) && order.raw.metadata?.cancellationRequest?.status !== 'pending' &&
                                <Link href={`/admin/orders/${order.id}#edit-order`} className="inline-flex min-h-11 items-center rounded-lg border px-2 text-xs font-bold">تعديل الطلب</Link>
                          )}
                          {isSub && canDeleteVisit && order.status === 'cancelled' && (
                            <button type="button" title="حذف الزيارة الملغية نهائياً" aria-label="حذف الزيارة الملغية نهائياً"
                              onClick={() => setOrderToDelete({ ...order, customerName: order.raw.customerName || 'العميل' })}
                              className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg bg-rose-500/10 px-2 text-[11px] font-bold text-rose-600 hover:bg-rose-600 hover:text-white dark:text-rose-400">
                              <Trash2 className="size-4" aria-hidden="true" />
                              <span>حذف نهائي</span>
                            </button>
                          )}
                          {isSub ? (
                            <button
                              type="button"
                              onClick={() => setSelectedVisitForModal(order.raw)}
                              className="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500 hover:text-white transition-colors flex items-center gap-1 font-semibold text-[11px] cursor-pointer"
                              title="عرض تفاصيل الزيارة الكاملة"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>عرض التفاصيل</span>
                            </button>
                          ) : (
                            <>
                              <Link
                                href={`/admin/orders/${order.id}`}
                                className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-sky-500 hover:text-white transition-colors"
                                title="تفاصيل الطلب"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </Link>
                              <button
                                type="button"
                                onClick={() => {
                                  const html = generateOfficialInvoiceHtml(order.raw);
                                  printHtmlDocument(`فاتورة رسمية - ${order.id}`, html);
                                }}
                                className="p-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 hover:bg-[#0866C6] hover:text-white transition-colors cursor-pointer"
                                title="طباعة الفاتورة الضريبية الرسمية"
                              >
                                <Printer className="w-3.5 h-3.5" />
                              </button>
                              {order.status === 'pending' && canChangeStatus('confirmed') && (
                                <button
                                  onClick={() => handleQuickStatus(order.id, 'confirmed', 'تم استلام الطلب وتأكيده')}
                                  className="p-1.5 rounded-lg bg-[#0866C6]/10 text-[#0866C6] hover:bg-[#0866C6] hover:text-white transition-colors cursor-pointer"
                                  title="استلام الطلب"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {order.status === 'confirmed' && canAssignTechnician && (
                                <Link
                                  href={`/admin/orders/${order.id}`}
                                  className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-600 hover:bg-indigo-600 hover:text-white transition-colors cursor-pointer"
                                  title="تعيين فني للطلب"
                                >
                                  <HardHat className="w-3.5 h-3.5" />
                                </Link>
                              )}
                              {(order.status === 'assigned' || order.status === 'on_the_way') && canChangeStatus('in_progress') && (
                                <button
                                  onClick={() =>
                                    handleQuickStatus(order.id, 'in_progress', 'بدء تنفيذ الخدمة')
                                  }
                                  className="p-1.5 rounded-lg bg-blue-500/10 text-blue-600 hover:bg-blue-600 hover:text-white transition-colors cursor-pointer"
                                  title="بدء التنفيذ"
                                >
                                  <PlayCircle className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {order.status === 'in_progress' && canChangeStatus('completed') && (
                                <button
                                  onClick={() =>
                                    handleQuickStatus(order.id, 'completed', 'تم الانتهاء من تنفيذ الطلب بنجاح')
                                  }
                                  className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500 hover:text-white transition-colors cursor-pointer"
                                  title="تم الانتهاء"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {order.status !== 'cancelled' && order.status !== 'completed' && canChangeStatus('cancelled') && (
                                <button
                                  onClick={() =>
                                    handleQuickStatus(order.id, 'cancelled', 'إلغاء بواسطة الإدارة')
                                  }
                                  className="p-1.5 rounded-lg bg-rose-500/10 text-rose-500 hover:bg-rose-500 hover:text-white transition-colors"
                                  title="إلغاء الطلب"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {canDeleteOrder && (
                                <button
                                  onClick={() => setOrderToDelete({ ...order, customerName: order.raw.customerName || 'العميل' })}
                                  className="p-1.5 rounded-lg bg-rose-500/10 text-rose-500 hover:bg-rose-500 hover:text-white transition-colors"
                                  title="حذف الطلب نهائياً"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
          <span>
            عرض {(visiblePage - 1) * itemsPerPage + 1} إلى{' '}
            {Math.min(visiblePage * itemsPerPage, combinedItems.length)} من إجمالي {combinedItems.length} عنصر
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage(Math.max(1, visiblePage - 1))}
              disabled={visiblePage === 1}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              السابق
            </button>
            <span className="px-3 font-semibold text-slate-700 dark:text-slate-300">
              {visiblePage} / {totalPages}
            </span>
            <button
              onClick={() => setPage(Math.min(totalPages, visiblePage + 1))}
              disabled={visiblePage === totalPages}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              التالي
            </button>
          </div>
        </div>
      </div>

      {/* Delete Order Confirmation Modal */}
      {orderToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-in fade-in">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center gap-3 text-rose-500">
              <div className="w-10 h-10 rounded-2xl bg-rose-500/10 flex items-center justify-center">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  تأكيد حذف {orderToDelete.itemType === 'subscription' ? 'الزيارة الملغية' : 'الطلب'} #{String(orderToDelete.id).slice(-6)}
                </h3>
                <p className="text-xs text-slate-400">سيتم مسح هذا السجل نهائياً</p>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 text-xs space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-500">الخدمة:</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {orderToDelete.serviceTitle}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">العميل:</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {orderToDelete.customerName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">المبلغ:</span>
                <span className="font-bold text-slate-900 dark:text-white">{orderToDelete.price} ج.م</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={() => setOrderToDelete(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={handleDeleteOrder}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white flex items-center gap-2 shadow-xs transition-colors"
              >
                {isDeletingOrder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>تأكيد الحذف نهائياً</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dedicated Subscription Visit Details Modal (TASK 06) */}
      <SubscriptionVisitDetailsModal
        visit={selectedVisitForModal}
        isOpen={Boolean(selectedVisitForModal)}
        onClose={() => setSelectedVisitForModal(null)}
      />
    </div>
  );
}
