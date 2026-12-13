'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Order, OrderStatus, Technician } from '@/types';
import { cleanzoApi } from '@/lib/api/cleanzoApi';
import { useNotificationStore } from './useNotificationStore';
import { useCustomerNotificationStore } from './useCustomerNotificationStore';
import { findConflictingOrder } from '@/lib/bookingEngine';
import { getCanonicalBookingServiceTitle } from '@/lib/services/categoryUtils';

interface OrderState {
  orders: Order[];
  isLoading: boolean;
  customerOrdersStale: boolean;
  setOrders: (orders: Order[]) => void;
  addOrder: (order: Order) => void;
  fetchMyOrders: (options?: { silent?: boolean }) => Promise<Order[]>;
  fetchAdminOrders: (params?: any, options?: { allPages?: boolean }) => Promise<Order[]>;
  updateOrderStatus: (orderId: string, status: OrderStatus, note?: string, actor?: string) => void;
  updateOrderStatusApi: (orderId: string, status: OrderStatus, note?: string, approveCancellationRequest?: boolean) => Promise<Order>;
  assignTechnician: (orderId: string, technician: Technician) => void;
  bulkUpdateStatus: (orderIds: string[], status: OrderStatus) => void;
  cancelOrder: (orderId: string, reason?: string) => void;
  rescheduleOrder: (orderId: string, newDate: string, newTime: string, reason?: string, isAdmin?: boolean) => Promise<Order>;
  deleteOrder: (orderId: string) => Promise<void> | void;
  updateOrderNotes: (orderId: string, notes: string) => void;
  getOrderById: (orderId: string) => Order | undefined;
  getOrdersByStatus: (status?: OrderStatus | 'all') => Order[];
}

interface CustomerStatusNotifMeta {
  ar: string;
  en: string;
  descAr: string;
  descEn: string;
  titleAr: string;
  titleEn: string;
  getMsgAr: (orderId: string, srvTitle: string, extra?: { date?: string; time?: string; techName?: string; note?: string; area?: string }) => string;
  getMsgEn: (orderId: string, srvTitleEn: string, extra?: { date?: string; time?: string; techName?: string; note?: string; area?: string }) => string;
}

const statusLabels: Record<OrderStatus, CustomerStatusNotifMeta> = {
  pending: {
    ar: 'قيد المراجعة',
    en: 'Pending Review',
    descAr: 'تم استلام طلب الحجز وبانتظار المراجعة والتأكيد.',
    descEn: 'Order received and pending review.',
    titleAr: '⏳ تم استلام طلبك وبانتظار المراجعة',
    titleEn: '⏳ Booking Received & Under Review',
    getMsgAr: (id, srv, extra) =>
      `تم استلام طلبك رقم #${id} لخدمة (${srv}) بنجاح. فريق العمليات يراجع التفاصيل لتأكيد الموعد (${extra?.date || ''}${extra?.time ? ` - ${extra?.time}` : ''}). سنوافيك بالتأكيد قريباً.${extra?.note ? `\nملاحظة: ${extra.note}` : ''}`,
    getMsgEn: (id, srvEn, extra) =>
      `Your booking #${id} for (${srvEn}) was received. Our operations team is reviewing details for (${extra?.date || ''}${extra?.time ? ` at ${extra?.time}` : ''}). We will confirm shortly.${extra?.note ? `\nNote: ${extra.note}` : ''}`,
  },
  confirmed: {
    ar: 'تم تأكيد الحجز',
    en: 'Booking Confirmed',
    descAr: 'تم تأكيد موعد الحجز وتثبيت الموعد في جدول الزيارات.',
    descEn: 'Booking confirmed and scheduled.',
    titleAr: '✅ تم تأكيد موعد حجزك بنجاح',
    titleEn: '✅ Booking Confirmed Successfully',
    getMsgAr: (id, srv, extra) =>
      `يسعدنا إبلاغك بتأكيد حجزك للطلب #${id} لخدمة (${srv}) ليوم ${extra?.date || ''}${extra?.time ? ` في تمام ${extra?.time}` : ''}. أسطول كلينزو جاهز للزيارة في الموعد المحدد!${extra?.note ? `\nملاحظة: ${extra.note}` : ''}`,
    getMsgEn: (id, srvEn, extra) =>
      `Great news! Your booking #${id} for (${srvEn}) is confirmed for ${extra?.date || ''}${extra?.time ? ` at ${extra?.time}` : ''}. The Cleanzo fleet is scheduled for your visit!${extra?.note ? `\nNote: ${extra.note}` : ''}`,
  },
  assigned: {
    ar: 'تم تعيين الفني المختص',
    en: 'Technician Assigned',
    descAr: 'تم إسناد الطلب للفني المختص وتجهيز المعدات اللازمة.',
    descEn: 'Specialist technician assigned and preparing.',
    titleAr: '👷‍♂️ تم تعيين الفني المختص لخدمتك',
    titleEn: '👷‍♂️ Specialist Assigned to Your Booking',
    getMsgAr: (id, srv, extra) =>
      `تم إسناد طلبك #${id} إلى الكابتن (${extra?.techName || 'الفني المختص'}). تم تجهيز سيارة الخدمة المتنقلة بأحدث معدات ومواد النظافة والتعقيم الفندقية لزيارتك.${extra?.note ? `\nملاحظة: ${extra.note}` : ''}`,
    getMsgEn: (id, srvEn, extra) =>
      `Captain (${extra?.techName || 'our specialist'}) has been assigned to your booking #${id}. The mobile unit is equipped with top cleaning and sanitization gear for your visit.${extra?.note ? `\nNote: ${extra.note}` : ''}`,
  },
  on_the_way: {
    ar: 'الفني في الطريق إليك',
    en: 'Technician On The Way',
    descAr: 'انطلقت وحدة الخدمة المتنقلة وهي متجهة إلى الموقع الآن.',
    descEn: 'Mobile service unit en route to your location.',
    titleAr: '🚗 الفني في الطريق إلى موقعك الآن!',
    titleEn: '🚗 Technician is on the Way!',
    getMsgAr: (id, srv, extra) =>
      `انطلقت سيارة الخدمة المتنقلة بقيادة الكابتن (${extra?.techName || 'الفني'}) وهي متجهة الآن إلى عنوانك (${extra?.area || 'موقعك'}) لتنفيذ طلبك #${id}. يُرجى التواجد لاستقبال الفريق.${extra?.note ? `\nملاحظة: ${extra.note}` : ''}`,
    getMsgEn: (id, srvEn, extra) =>
      `Our mobile unit with Captain (${extra?.techName || 'our technician'}) is en route to your address (${extra?.area || 'your location'}) for booking #${id}. Please be ready to welcome the team.${extra?.note ? `\nNote: ${extra.note}` : ''}`,
  },
  in_progress: {
    ar: 'الخدمة جارية الآن',
    en: 'Service In Progress',
    descAr: 'بدأ فريق العمل تنفيذ أعمال النظافة والتعقيم بالموقع.',
    descEn: 'Service execution in progress at location.',
    titleAr: '✨ بدأ تنفيذ خدمة النظافة الآن',
    titleEn: '✨ Cleaning Service in Progress',
    getMsgAr: (id, srv, extra) =>
      `بدأ فريق كلينزو الآن تنفيذ أعمال (${srv}) لطلبك #${id} في موقعك. نحرص على تقديم أعلى معايير العناية والتألق لمكانك!${extra?.note ? `\nملاحظة: ${extra.note}` : ''}`,
    getMsgEn: (id, srvEn, extra) =>
      `Our team has started performing (${srvEn}) for your booking #${id}. We are dedicated to delivering pristine results and premium care!${extra?.note ? `\nNote: ${extra.note}` : ''}`,
  },
  completed: {
    ar: 'تم إتمام الخدمة بنجاح',
    en: 'Completed Successfully',
    descAr: 'تم تسليم العمل بالكامل بأعلى معايير الجودة والنظافة.',
    descEn: 'Service completed to the highest standards.',
    titleAr: '🎉 تم اكتمال خدمتك بنجاح.. نعيماً!',
    titleEn: '🎉 Service Completed Successfully!',
    getMsgAr: (id, srv, extra) =>
      `تم الانتهاء من تنفيذ طلبك #${id} وتسليم العمل بأعلى درجات النظافة والتعقيم. يسعدنا دائماً خدمتك ونتطلع لمعرفة تقييمك ورأيك في التجربة!${extra?.note ? `\nملاحظة: ${extra.note}` : ''}`,
    getMsgEn: (id, srvEn, extra) =>
      `Your booking #${id} has been successfully completed with the highest cleanliness standards. Thank you for choosing Cleanzo — we'd love your feedback!${extra?.note ? `\nNote: ${extra.note}` : ''}`,
  },
  cancelled: {
    ar: 'تم إلغاء الطلب',
    en: 'Order Cancelled',
    descAr: 'تم إلغاء طلب الحجز.',
    descEn: 'Booking cancelled.',
    titleAr: '❌ تم إلغاء حجز الطلب',
    titleEn: '❌ Booking Cancelled',
    getMsgAr: (id, srv, extra) =>
      `نود إبلاغك بأنه تم إلغاء حجز الطلب #${id}${extra?.note ? ` (السبب: ${extra.note})` : ''}. يمكنك إعادة جدولة الحجز أو اختيار موعد جديد في أي وقت بخطوات بسيطة.`,
    getMsgEn: (id, srvEn, extra) =>
      `Please be informed that booking #${id} has been cancelled${extra?.note ? ` (Reason: ${extra.note})` : ''}. You can easily reschedule or place a new booking anytime.`,
  },
};

let adminOrdersRequest = 0;

export const useOrderStore = create<OrderState>()(
  persist(
    (set, get) => ({
      orders: [],
      isLoading: false,
      customerOrdersStale: false,

      setOrders: (orders: Order[]) => {
        set({ orders });
      },

      addOrder: (newOrder: Order) => {
        set((state) => {
          // Prevent duplicates if order already exists in state
          const exists = state.orders.some((o) => o.id === newOrder.id);
          if (exists) {
            return {
              orders: state.orders.map((o) => (o.id === newOrder.id ? newOrder : o)),
            };
          }
          return {
            orders: [newOrder, ...state.orders],
          };
        });

      },

      fetchMyOrders: async ({ silent = false } = {}) => {
        if (silent && get().isLoading) return get().orders;
        if (!silent) set({ isLoading: true });
        try {
          const res = await cleanzoApi.bookings.getMyBookings();
          if (Array.isArray(res)) {
            const mapped = res.map((b: any) => ({
              ...b,
              service: b.service || b.serviceSnapshot || {
                id: b.serviceId || 'srv-unknown',
                title: b.serviceSnapshot?.title || 'خدمة كلينزو',
                titleEn: b.serviceSnapshot?.titleEn || 'Cleanzo Service',
                category: b.category || b.serviceSnapshot?.category || 'car',
                price: b.finalPrice || b.serviceSnapshot?.price || 0,
              },
            }));
            set({ orders: mapped, customerOrdersStale: false });
            return mapped;
          }
          return get().orders;
        } catch (err) {
          set({ customerOrdersStale: true });
          console.warn('[useOrderStore] Could not fetch customer bookings from API, keeping current state:', err);
          return get().orders;
        } finally {
          if (!silent) set({ isLoading: false });
        }
      },

      fetchAdminOrders: async (params, { allPages = false } = {}) => {
        const requestId = ++adminOrdersRequest;
        set({ isLoading: true });
        try {
          const query = allPages ? { ...params, page: 1, limit: 100 } : params;
          const res = await cleanzoApi.admin.getOrders(query);
          const bookings = [...(res?.bookings || [])];
          if (allPages) {
            for (let page = 2; page <= res?.pagination?.pages && requestId === adminOrdersRequest; page++) {
              const next = await cleanzoApi.admin.getOrders({ ...query, page });
              bookings.push(...next.bookings);
            }
          }
          if (requestId !== adminOrdersRequest) return get().orders;
          if (res && Array.isArray(res.bookings)) {
            const mapped = bookings.map((b: any) => ({
              ...b,
              service: b.service || b.serviceSnapshot || {
                id: b.serviceId || 'srv-unknown',
                title: b.serviceSnapshot?.title || 'خدمة كلينزو',
                titleEn: b.serviceSnapshot?.titleEn || 'Cleanzo Service',
                category: b.category || b.serviceSnapshot?.category || 'car',
                price: b.finalPrice || b.serviceSnapshot?.price || 0,
              },
            }));
            set({ orders: mapped });
            return mapped;
          }
          return get().orders;
        } catch (err) {
          console.warn('[useOrderStore] Could not fetch admin bookings from API, keeping current state:', err);
          return get().orders;
        } finally {
          if (requestId === adminOrdersRequest) set({ isLoading: false });
        }
      },

      updateOrderStatusApi: async (orderId: string, status: OrderStatus, note?: string, approveCancellationRequest?: boolean) => {
        const updated = await cleanzoApi.admin.updateOrderStatus(orderId, status, note, approveCancellationRequest);
        if (updated?.id !== orderId) throw new Error('تعذر تأكيد تحديث الطلب من الخادم');
        set((state) => ({
          orders: state.orders.map((order) => order.id === orderId ? { ...order, ...updated } : order),
        }));
        return updated;
      },

      updateOrderStatus: (orderId, status, note, actor = 'إدارة كلينزو') => {
        const info = statusLabels[status] || statusLabels.pending;
        const now = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

        set((state) => ({
          orders: state.orders.map((o) => {
            if (o.id !== orderId) return o;

            const existingTimeline = o.timeline || [];
            const lastEvent = existingTimeline[existingTimeline.length - 1];
            const isDuplicate =
              lastEvent &&
              lastEvent.status === status &&
              (lastEvent.label === info.ar || lastEvent.description === (note || `${info.descAr} (بواسطة ${actor})`));

            const updatedTimeline = isDuplicate
              ? existingTimeline
              : [
                  ...existingTimeline,
                  {
                    status,
                    label: info.ar,
                    labelEn: info.en,
                    timestamp: now,
                    completed: true,
                    description: note || `${info.descAr} (بواسطة ${actor})`,
                    descriptionEn: note || `${info.descEn} (By ${actor})`,
                  },
                ];

            return {
              ...o,
              status,
              timeline: updatedTimeline,
            };
          }),
        }));

        // Dispatch notifications on status change
        try {
          const order = get().getOrderById(orderId);
          const custName = order?.customerName || 'العميل';
          const srvTitleAr = getCanonicalBookingServiceTitle(order, false);
          const srvTitleEn = getCanonicalBookingServiceTitle(order, true);

          useNotificationStore.getState().addNotification({
            eventId: `order:status:admin:${orderId}:${status}`,
            title: `تحديث حالة الطلب #${orderId}`,
            titleEn: `Order #${orderId} Status Updated`,
            message: `تم تحديث حالة طلب ${custName} لخدمة ${srvTitleAr} إلى: (${info.ar})`,
            messageEn: `Order #${orderId} status changed to ${info.en}`,
            type: 'order',
            link: `/admin/orders/${orderId}`,
          });

          const notifMeta = statusLabels[status] || statusLabels.pending;
          const addressArea = typeof order?.address === 'object' ? order?.address?.area || order?.address?.city : undefined;

          const targetUserId = order?.userId || (order as any)?.customerId;
          const targetPhone = order?.customerPhone || (order as any)?.guestPhone || (order as any)?.phone;

          useCustomerNotificationStore.getState().addNotification({
            eventId: `order:status:cust:${orderId}:${status}`,
            userId: targetUserId,
            customerPhone: targetPhone,
            title: notifMeta.titleAr,
            titleEn: notifMeta.titleEn,
            message: notifMeta.getMsgAr(orderId, srvTitleAr, {
              date: order?.date,
              time: order?.time,
              techName: order?.technician?.name,
              area: addressArea,
              note,
            }),
            messageEn: notifMeta.getMsgEn(orderId, srvTitleEn, {
              date: order?.date,
              time: order?.time,
              techName: order?.technician?.name,
              area: addressArea,
              note,
            }),
            type: 'order',
            link: `/track/${orderId}`,
          });
        } catch {
          // Non-blocking
        }
      },

      assignTechnician: (orderId, technician) => {
        const state = get();
        const currentOrder = state.orders.find((o) => o.id === orderId);
        if (currentOrder) {
          const conflict = findConflictingOrder(currentOrder, technician.id, state.orders);
          if (conflict) {
            console.warn(`Prevented overlapping technician assignment for order ${orderId} with order ${conflict.id}`);
            return;
          }
        }

        const now = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        set((state) => ({
          orders: state.orders.map((o) => {
            if (o.id !== orderId) return o;

            const existingTimeline = o.timeline || [];
            const lastEvent = existingTimeline[existingTimeline.length - 1];
            const isDuplicate =
              lastEvent &&
              lastEvent.status === 'assigned' &&
              lastEvent.description?.includes(technician.name);

            const updatedTimeline = isDuplicate
              ? existingTimeline
              : [
                  ...existingTimeline,
                  {
                    status: 'assigned' as OrderStatus,
                    label: 'تم تعيين الفني المختص',
                    labelEn: 'Technician Assigned',
                    timestamp: now,
                    completed: true,
                    description: `تم إسناد الطلب للكابتن ${technician.name} (${technician.specialty})`,
                    descriptionEn: `Assigned to ${technician.name}`,
                  },
                ];

            return {
              ...o,
              technician,
              assignedTechnicianId: technician.id,
              status: 'assigned' as OrderStatus,
              timeline: updatedTimeline,
            };
          }),
        }));

        // Dispatch notification for technician assignment
        try {
          const srvTitleAr = getCanonicalBookingServiceTitle(currentOrder, false);
          const srvTitleEn = getCanonicalBookingServiceTitle(currentOrder, true);

          useNotificationStore.getState().addNotification({
            eventId: `order:assign:admin:${orderId}:${technician.id || technician.name}`,
            title: 'إسناد فني لميدان العمل',
            titleEn: 'Technician Assigned',
            message: `تم إسناد الطلب #${orderId} لخدمة (${srvTitleAr}) إلى الفني الكابتن ${technician.name} (${technician.specialty || 'فني ميداني'}).`,
            messageEn: `Order #${orderId} for (${srvTitleEn}) assigned to ${technician.name}`,
            type: 'technician',
            link: `/admin/orders/${orderId}`,
          });

          const targetUserId = currentOrder?.userId || (currentOrder as any)?.customerId;
          const targetPhone = currentOrder?.customerPhone || (currentOrder as any)?.guestPhone || (currentOrder as any)?.phone;

          useCustomerNotificationStore.getState().addNotification({
            eventId: `order:assign:cust:${orderId}:${technician.id || technician.name}`,
            userId: targetUserId,
            customerPhone: targetPhone,
            title: '👷‍♂️ تم تعيين الفني المختص لخدمتك',
            titleEn: '👷‍♂️ Specialist Assigned to Your Booking',
            message: `تم إسناد طلبك #${orderId} لخدمة (${srvTitleAr}) إلى الكابتن (${technician.name}). تم تجهيز سيارة الخدمة المتنقلة بأحدث معدات ومواد النظافة والتعقيم الفندقية لزيارتك.`,
            messageEn: `Captain (${technician.name}) has been assigned to your booking #${orderId} for (${srvTitleEn}). The mobile unit is equipped with top cleaning and sanitization gear for your visit.`,
            type: 'order',
            link: `/track/${orderId}`,
          });
        } catch {
          // Non-blocking
        }
      },

      bulkUpdateStatus: (orderIds, status) => {
        set((state) => ({
          orders: state.orders.map((o) => {
            if (orderIds.includes(o.id)) {
              return { ...o, status };
            }
            return o;
          }),
        }));
      },

      cancelOrder: (orderId, reason) => {
        get().updateOrderStatus(
          orderId,
          'cancelled',
          reason ? `تم الإلغاء: ${reason}` : 'تم إلغاء الحجز بناءً على طلب الإدارة/العميل.'
        );
      },

      rescheduleOrder: async (orderId, newDate, newTime, reason, isAdmin = false) => {
        const payload = { newDate, newTime, reason };
        const updated = isAdmin
          ? await cleanzoApi.admin.rescheduleOrder(orderId, payload)
          : await cleanzoApi.bookings.reschedule(orderId, payload);

        const mappedOrder = {
          ...updated,
          service: updated?.service || updated?.serviceSnapshot || {
            id: updated?.serviceId || 'srv-unknown',
            title: updated?.serviceSnapshot?.title || 'خدمة كلينزو',
            titleEn: updated?.serviceSnapshot?.titleEn || 'Cleanzo Service',
            category: updated?.category || updated?.serviceSnapshot?.category || 'car',
            price: updated?.finalPrice || updated?.serviceSnapshot?.price || 0,
          },
        };

        set((state) => ({
          orders: state.orders.map((o) => (o.id === orderId ? { ...o, ...mappedOrder } : o)),
        }));

        // Broadcast reschedule across tabs/windows immediately
        try {
          if (typeof window !== 'undefined') {
            if ('BroadcastChannel' in window) {
              new BroadcastChannel('cleanzo_availability').postMessage({ type: 'BOOKING_CHANGED', date: newDate, orderId });
            }
            window.dispatchEvent(new CustomEvent('cleanzo:booking-changed', { detail: { date: newDate, orderId } }));
          }
        } catch {}

        return mappedOrder;
      },

      deleteOrder: async (orderId) => {
        const date = get().orders.find(order => order.id === orderId)?.date;
        await cleanzoApi.admin.deleteOrder(orderId);
        set((state) => ({
          orders: state.orders.filter((o) => o.id !== orderId),
        }));
        if (typeof window !== 'undefined') {
          if ('BroadcastChannel' in window) {
            const channel = new BroadcastChannel('cleanzo_availability');
            channel.postMessage({ type: 'BOOKING_CHANGED', date, orderId });
            channel.close();
          }
          window.dispatchEvent(new CustomEvent('cleanzo:booking-changed', { detail: { date, orderId } }));
        }
      },

      updateOrderNotes: (orderId, notes) => {
        set((state) => ({
          orders: state.orders.map((o) => (o.id === orderId ? { ...o, notes } : o)),
        }));
      },

      getOrderById: (orderId: string) => {
        return get().orders.find((o) => o.id === orderId);
      },

      getOrdersByStatus: (status = 'all') => {
        if (!status || status === 'all') {
          return get().orders;
        }
        return get().orders.filter((o) => o.status === status);
      },
    }),
    {
      name: 'cleanzo_orders_storage',
      partialize: (state) => ({ orders: state.orders }),
    }
  )
);
