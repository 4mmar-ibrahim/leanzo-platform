import { queueBookingPush } from '../services/bookingPushService.js';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { generateBookingAccessToken, verifyBookingAccessToken } from '../utils/jwt.js';
import { Request, Response } from 'express';
import { Booking, BookingStatus, ITimelineEvent } from '../models/Booking.js';
import { CouponUsage } from '../models/CouponUsage.js';
import { Service } from '../models/Service.js';
import { User } from '../models/User.js';
import { CustomerAddress } from '../models/CustomerAddress.js';
import { LocationGovernorate } from '../models/Location.js';
import { Technician } from '../models/Technician.js';
import { Notification } from '../models/Notification.js';
import { AuditLog } from '../models/AuditLog.js';
import { auditService } from '../services/auditService.js';
import {
  assertSlotAvailability,
  withBookingLock,
  SCHEDULE_LOCK,
  mapCategoryCanonical,
  resolveTargetCategory,
  normalizeCategory,
} from '../services/availabilityService.js';
import { calculateBookingPrice, calculateMultiServiceBookingPrice } from '../services/bookingPriceService.js';
import { CouponValidationError, redeemCouponAtomically } from '../services/couponService.js';
import { generateOrderNumber } from '../utils/orderNumber.js';
import { isMoney, readInvoiceAdjustment, toCents } from '../utils/bookingMoney.js';
import { sendSuccess, sendError } from '../utils/responseHandler.js';
import { AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { AuthenticatedAdminRequest } from '../middleware/adminAuthMiddleware.js';
import {
  validateEgyptianPhone,
  CANONICAL_PHONE_ERROR_MESSAGE,
  CANONICAL_PHONE_ERROR_CODE,
} from '../utils/phoneValidator.js';
import { validateCustomerName } from '../utils/nameValidator.js';
import { isNoticeSufficient, getSubscriptionSettings } from '../services/subscriptionService.js';
import prisma, { inDatabaseTransaction } from '../config/prisma.js';

function timeStringToMinutes(timeStr: string): number {
  if (!timeStr) return 0;
  const raw = String(timeStr).trim();
  const firstSegment = raw.split(/[-–—]/)[0].trim();
  const clean = firstSegment.toUpperCase();

  const isPM =
    clean.includes('PM') ||
    clean.includes('مساء') ||
    clean.includes('ظهراً') ||
    clean.includes('عصراً') ||
    /(?:^|\s|\d)م(?:$|\s)/.test(clean) ||
    clean.endsWith('م');

  const isAM =
    clean.includes('AM') ||
    clean.includes('صباح') ||
    /(?:^|\s|\d)ص(?:$|\s)/.test(clean) ||
    clean.endsWith('ص');

  const timePart = clean.replace(/(AM|PM|مساءً|مساء|صباحاً|صباح|ظهراً|عصراً|[صم])/gi, '').trim();
  const cleanNumbers = timePart.replace(/[^0-9:]/g, '');
  const [hourStr, minuteStr] = cleanNumbers.split(':');
  let hours = parseInt(hourStr || '0', 10);
  const minutes = parseInt(minuteStr || '0', 10);

  if (isPM && hours < 12) hours += 12;
  if (isAM && hours === 12) hours = 0;

  return hours * 60 + (isNaN(minutes) ? 0 : minutes);
}

export function getBookingTimeInterval(b: any): { startMin: number; endMin: number; display: string } {
  if (!b) return { startMin: 0, endMin: 60, display: '—' };

  const timeStr = String(b.time || '').trim();
  const fullDuration =
    b.serviceDurationMinutes ||
    b.duration ||
    b.service?.duration ||
    b.serviceSnapshot?.duration ||
    60;

  // 1. Explicit scheduledStart & scheduledEnd
  if (b.scheduledStart && b.scheduledEnd) {
    const sMin = timeStringToMinutes(b.scheduledStart);
    const eMin = timeStringToMinutes(b.scheduledEnd);
    if (sMin > 0 && eMin > sMin) {
      return {
        startMin: sMin,
        endMin: eMin,
        display: timeStr || `${b.scheduledStart} – ${b.scheduledEnd}`,
      };
    }
  }

  // 2. Range strings with dash/hyphen
  if (timeStr.includes('–') || timeStr.includes('-') || timeStr.includes('—')) {
    const parts = timeStr.split(/[-–—]/).map((p: string) => p.trim());
    if (parts.length >= 2) {
      const min1 = timeStringToMinutes(parts[0]);
      const min2 = timeStringToMinutes(parts[1]);

      if (min1 > 0 && min2 > 0) {
        // Robust against both LTR and RTL string ordering:
        const startMin = Math.min(min1, min2);
        const endMin = Math.max(min1, min2);
        return {
          startMin,
          endMin: endMin > startMin ? endMin : startMin + fullDuration,
          display: timeStr,
        };
      } else if (min1 > 0) {
        return {
          startMin: min1,
          endMin: min1 + fullDuration,
          display: timeStr,
        };
      }
    }
  }

  // 3. Single start time
  const rawStart = b.scheduledStart || timeStr;
  const startMin = timeStringToMinutes(rawStart);
  const endMin = startMin + fullDuration;

  return {
    startMin,
    endMin,
    display: timeStr || `${Math.floor(startMin / 60).toString().padStart(2, '0')}:${(startMin % 60).toString().padStart(2, '0')}`,
  };
}

export function isTimeIntervalOverlapping(
  intA: { startMin: number; endMin: number },
  intB: { startMin: number; endMin: number }
): boolean {
  return intA.startMin < intB.endMin && intB.startMin < intA.endMin;
}

/**
 * Appends a timeline event idempotently without duplicating consecutive events
 * for the same state transition.
 */
export function appendTimelineEvent(booking: any, newEvent: ITimelineEvent): boolean {
  if (!booking) return false;
  if (!Array.isArray(booking.timeline)) {
    booking.timeline = [];
  }
  const lastEvent = booking.timeline[booking.timeline.length - 1];
  if (lastEvent) {
    const isSameStatus = lastEvent.status === newEvent.status;
    const isSameDesc = (lastEvent.description || '').trim() === (newEvent.description || '').trim();
    const isSameLabel = (lastEvent.label || '').trim() === (newEvent.label || '').trim();
    if (isSameStatus && (isSameDesc || isSameLabel)) {
      return false;
    }
  }
  booking.timeline.push(newEvent);
  return true;
}


interface StatusNotificationContent {
  title: string;
  titleEn: string;
  message: string;
  messageEn: string;
}

export function getCanonicalBookingServiceTitle(booking: any, lang: 'ar' | 'en' = 'ar'): string {
  if (!booking) return lang === 'en' ? 'Cleanzo Service' : 'خدمة كلينزو';

  // 1. Check composite services array in serviceSnapshot.services or metadata.services
  const snapServices = Array.isArray(booking.serviceSnapshot?.services) && booking.serviceSnapshot.services.length > 0
    ? booking.serviceSnapshot.services
    : Array.isArray(booking.metadata?.services) && booking.metadata.services.length > 0
    ? booking.metadata.services
    : [];

  if (snapServices.length > 0) {
    const titles = snapServices
      .map((s: any) => lang === 'en' ? (s.titleEn || s.title || s.nameEn || s.name) : (s.title || s.titleEn || s.name || s.nameEn))
      .filter(Boolean);
    if (titles.length > 0) {
      return titles.join(' + ');
    }
  }

  // 2. Check packageSnapshot
  const pkgName = lang === 'en'
    ? (booking.packageSnapshot?.nameEn || booking.packageSnapshot?.name)
    : (booking.packageSnapshot?.name || booking.packageSnapshot?.nameEn);
  if (pkgName) return pkgName;

  // 3. Check serviceSnapshot.title
  const snapTitle = lang === 'en'
    ? (booking.serviceSnapshot?.titleEn || booking.serviceSnapshot?.title)
    : (booking.serviceSnapshot?.title || booking.serviceSnapshot?.titleEn);
  if (snapTitle) return snapTitle;

  // 4. Check direct serviceTitle
  if (booking.serviceTitle) return booking.serviceTitle;

  // 5. Check populated service object
  const srvObjTitle = lang === 'en'
    ? (booking.service?.titleEn || booking.service?.title)
    : (booking.service?.title || booking.service?.titleEn);
  if (srvObjTitle) return srvObjTitle;

  return lang === 'en' ? 'Cleanzo Service' : 'خدمة كلينزو';
}

export function getCustomerNotificationContentForStatus(
  status: BookingStatus,
  booking: any,
  note?: string
): StatusNotificationContent {
  const serviceTitle = getCanonicalBookingServiceTitle(booking, 'ar');
  const serviceTitleEn = getCanonicalBookingServiceTitle(booking, 'en');
  const customerName = booking.customerName || 'عميلنا العزيز';
  const date = booking.date || '';
  const time = booking.time || '';
  const techName = booking.technician?.name || booking.assignedTechnicianName || 'الفني المختص';
  const area = booking.address?.area || booking.address?.city || booking.address?.governorate || 'موقعك المحدد';

  switch (status) {
    case 'pending':
      return {
        title: '⏳ تم استلام طلبك وبانتظار المراجعة',
        titleEn: '⏳ Booking Received & Under Review',
        message: `مرحباً ${customerName}، تم استلام طلبك #${booking.id} لخدمة (${serviceTitle}) بنجاح. فريق العمليات يراجع التفاصيل لتأكيد الموعد (${date}${time ? ` - ${time}` : ''}). سنوافيك بالتأكيد قريباً.${note ? `\nملاحظة: ${note}` : ''}`,
        messageEn: `Hello ${customerName}, your booking #${booking.id} for (${serviceTitleEn}) was received. Our operations team is reviewing details for (${date}${time ? ` at ${time}` : ''}). We will confirm shortly.${note ? `\nNote: ${note}` : ''}`,
      };

    case 'confirmed':
      return {
        title: '✅ تم تأكيد موعد حجزك بنجاح',
        titleEn: '✅ Booking Confirmed Successfully',
        message: `يسعدنا إبلاغك بتأكيد حجزك للطلب #${booking.id} لخدمة (${serviceTitle}) ليوم ${date}${time ? ` في تمام ${time}` : ''}. أسطول كلينزو جاهز للزيارة في الموعد المحدد!${note ? `\nملاحظة: ${note}` : ''}`,
        messageEn: `Great news! Your booking #${booking.id} for (${serviceTitleEn}) is confirmed for ${date}${time ? ` at ${time}` : ''}. The Cleanzo fleet is scheduled for your visit!${note ? `\nNote: ${note}` : ''}`,
      };

    case 'assigned':
      return {
        title: '👷‍♂️ تم تعيين الفني المختص لخدمتك',
        titleEn: '👷‍♂️ Specialist Assigned to Your Booking',
        message: `تم إسناد طلبك #${booking.id} إلى الكابتن (${techName}). تم تجهيز سيارة الخدمة المتنقلة بأحدث معدات ومواد النظافة والتعقيم الفندقية لزيارتك.${note ? `\nملاحظة: ${note}` : ''}`,
        messageEn: `Captain (${techName}) has been assigned to your booking #${booking.id}. The mobile unit is equipped with top cleaning and sanitization gear for your visit.${note ? `\nNote: ${note}` : ''}`,
      };

    case 'on_the_way':
      return {
        title: '🚗 الفني في الطريق إلى موقعك الآن!',
        titleEn: '🚗 Technician is on the Way!',
        message: `انطلقت سيارة الخدمة المتنقلة بقيادة الكابتن (${techName}) وهي متجهة الآن إلى عنوانك (${area}) لتنفيذ طلبك #${booking.id}. يُرجى التواجد لاستقبال الفريق.${note ? `\nملاحظة: ${note}` : ''}`,
        messageEn: `Our mobile unit with Captain (${techName}) is en route to your address (${area}) for booking #${booking.id}. Please be ready to welcome the team.${note ? `\nNote: ${note}` : ''}`,
      };

    case 'in_progress':
      return {
        title: '✨ بدأ تنفيذ خدمة النظافة الآن',
        titleEn: '✨ Cleaning Service in Progress',
        message: `بدأ فريق كلينزو الآن تنفيذ أعمال (${serviceTitle}) لطلبك #${booking.id} في موقعك. نحرص على تقديم أعلى معايير العناية والتألق لمكانك!${note ? `\nملاحظة: ${note}` : ''}`,
        messageEn: `Our team has started performing (${serviceTitleEn}) for your booking #${booking.id}. We are dedicated to delivering pristine results and premium care!${note ? `\nNote: ${note}` : ''}`,
      };

    case 'completed':
      return {
        title: '🎉 تم اكتمال خدمتك بنجاح.. نعيماً!',
        titleEn: '🎉 Service Completed Successfully!',
        message: `تم الانتهاء من تنفيذ طلبك #${booking.id} وتسليم العمل بأعلى درجات النظافة والتعقيم. يسعدنا دائماً خدمتك ونتطلع لمعرفة تقييمك ورأيك في التجربة!${note ? `\nملاحظة: ${note}` : ''}`,
        messageEn: `Your booking #${booking.id} has been successfully completed with the highest cleanliness standards. Thank you for choosing Cleanzo — we'd love your feedback!${note ? `\nNote: ${note}` : ''}`,
      };

    case 'cancelled':
      return {
        title: `❌ تم إلغاء حجز الطلب #${booking.id}`,
        titleEn: `❌ Booking #${booking.id} Cancelled`,
        message: `نود إبلاغك بأنه تم إلغاء حجز الطلب #${booking.id}${note ? ` (السبب: ${note})` : ''}. يمكنك إعادة جدولة الحجز أو اختيار موعد جديد في أي وقت بخطوات بسيطة.`,
        messageEn: `Please be informed that booking #${booking.id} has been cancelled${note ? ` (Reason: ${note})` : ''}. You can easily reschedule or place a new booking anytime.`,
      };

    default:
      return {
        title: `حالة طلبك #${booking.id}`,
        titleEn: `Order #${booking.id} Update`,
        message: note || `تم تحديث حالة طلبك #${booking.id}`,
        messageEn: note || `Your order #${booking.id} has been updated.`,
      };
  }
}

export async function calculateBookingPriceHandler(req: Request, res: Response): Promise<void> {
  try {
    const { serviceId, services, packageId, addonIds, promoCode, customerPhone, category: bookingCategory } = req.body;

    const rawServices = Array.isArray(services) && services.length > 0
      ? services
      : (serviceId ? [{ serviceId, packageId, addonIds }] : []);

    if (rawServices.length === 0) {
      sendError(res, 'معرف الخدمة مطلوب', 400, 'MISSING_SERVICE_ID');
      return;
    }

    if (customerPhone) {
      const phoneVal = validateEgyptianPhone(String(customerPhone).trim());
      if (!phoneVal.isValid) {
        sendError(
          res,
          phoneVal.message || CANONICAL_PHONE_ERROR_MESSAGE,
          400,
          phoneVal.code || CANONICAL_PHONE_ERROR_CODE
        );
        return;
      }
    }

    const cleanPhone = customerPhone ? String(customerPhone).trim() : undefined;

    let pricing;
    if (rawServices.length > 1 || (Array.isArray(services) && services.length > 0)) {
      pricing = await calculateMultiServiceBookingPrice(rawServices, promoCode, cleanPhone);
    } else {
      const sId = rawServices[0].serviceId;
      if (bookingCategory) {
        const service = await Service.findOne({ id: sId });
        if (!service) {
          sendError(res, 'الخدمة المطلوبة غير موجودة', 404, 'SERVICE_NOT_FOUND');
          return;
        }
        if (service.category !== bookingCategory) {
          sendError(res, 'تصنيف الخدمة لا يتطابق مع قسم الحجز المحدد', 400, 'SERVICE_CATEGORY_MISMATCH');
          return;
        }
      }

      pricing = await calculateBookingPrice({
        serviceId: sId,
        packageId: rawServices[0].packageId,
        addonIds: rawServices[0].addonIds,
        promoCode,
        customerPhone: cleanPhone,
      });
    }

    sendSuccess(res, pricing, 'تم احتساب تفاصيل السعر بنجاح');
  } catch (err: any) {
    sendError(res, err.message, 400, 'PRICING_VALIDATION_ERROR');
  }
}

function canManageBooking(req: AuthenticatedRequest, booking: any): boolean {
  if (req.user) {
    if (booking.customerId && String(booking.customerId) === String(req.user._id)) return true;
  }
  return verifyBookingAccessToken(req.get('x-booking-access'), booking.id);
}

function customerCanEditServices(booking: { status: string; metadata?: unknown; timeline?: unknown }) {
  return booking.status === 'pending' &&
    !(booking.metadata as { confirmedOnce?: boolean } | null)?.confirmedOnce &&
    !(Array.isArray(booking.timeline) && booking.timeline.some(event => event?.status === 'confirmed'));
}

async function editedOrderDetails(input: unknown, currentAddress: Prisma.JsonValue) {
  if (input === undefined) return {};
  const invalid = (message: string) => Object.assign(new Error(message), { statusCode: 422 });
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('بيانات الطلب غير صالحة');
  const { customerName, customerPhone, address } = input as Record<string, unknown>;
  const changed: { customerName?: string; customerPhone?: string; address?: Prisma.InputJsonObject } = {};
  if (customerName !== undefined) {
    const name = validateCustomerName(customerName);
    if (!name.isValid) throw invalid(name.message || 'اسم العميل غير صالح');
    changed.customerName = name.sanitizedName;
  }
  if (customerPhone !== undefined) {
    const phone = validateEgyptianPhone(customerPhone);
    if (!phone.isValid) throw invalid(phone.message || CANONICAL_PHONE_ERROR_MESSAGE);
    changed.customerPhone = (customerPhone as string).trim();
  }
  if (address !== undefined) {
    if (!address || typeof address !== 'object' || Array.isArray(address)) throw invalid('العنوان غير صالح');
    const previous = (currentAddress ?? {}) as Prisma.JsonObject;
    const updated: Prisma.JsonObject = { ...previous };
    delete updated.addressId;
    for (const [key, value] of Object.entries(address)) {
      if (!['governorate', 'city', 'area', 'building', 'floor', 'apartment', 'landmark', 'details'].includes(key) ||
          typeof value !== 'string' || value.trim().length > 250) throw invalid('تفاصيل العنوان غير صالحة');
      updated[key] = value.trim();
    }
    if (!updated.governorate || !updated.city || !updated.area) throw invalid('حدد المحافظة والمدينة والشارع أو الحي');
    if (updated.governorate !== previous.governorate || updated.city !== previous.city) {
      const governorate = await LocationGovernorate.findOne({
        $or: [{ name: updated.governorate }, { id: updated.governorate }], active: true,
      });
      const city = governorate?.cities.find(item => item.active && (item.name === updated.city || item.id === updated.city));
      if (!governorate || !city) throw invalid('اختر محافظة ومدينة متاحتين ضمن مناطق التغطية');
      Object.assign(updated, {
        governorate: governorate.name, governorateNameSnapshot: governorate.name, governorateId: governorate.id,
        city: city.name, cityNameSnapshot: city.name, cityId: city.id,
      });
    }
    if ('details' in address && typeof updated.details === 'string') updated.notes = updated.details;
    changed.address = updated;
  }
  return changed;
}

export async function editBookingServices(req: AuthenticatedRequest & AuthenticatedAdminRequest, res: Response) {
  const id = String(req.params.id);
  const { services, removeCoupon, preview, updatedAt, invoiceAdjustment, adjustmentOnly, orderDetails } = req.body ?? {};
  const admin = req.admin;
  if ((invoiceAdjustment !== undefined || adjustmentOnly === true || orderDetails !== undefined) && !admin) {
    sendError(res, 'تعديل مبلغ الفاتورة متاح للإدارة فقط', 403);
    return;
  }
  if (invoiceAdjustment !== undefined && (!isMoney(invoiceAdjustment?.addition) || !isMoney(invoiceAdjustment?.discount))) {
    sendError(res, 'أدخل مبالغ صحيحة بالجنيه وبحد أقصى منزلتين عشريتين', 422);
    return;
  }
  if (adjustmentOnly === true && ((invoiceAdjustment === undefined && orderDetails === undefined) || removeCoupon === true)) {
    sendError(res, 'حدد مبالغ التعديل أو استخدم تعديل الخدمات والكوبون', 422);
    return;
  }
  if (adjustmentOnly !== true && (!Array.isArray(services) || services.length === 0 || services.some(item =>
    !item || typeof item.serviceId !== 'string' || !item.serviceId.trim() ||
    (item.packageId !== undefined && typeof item.packageId !== 'string') ||
    (item.addonIds !== undefined && (!Array.isArray(item.addonIds) ||
      item.addonIds.some((addon: unknown) => typeof addon !== 'string')))))) {
    sendError(res, 'اختر خدمة واحدة على الأقل وتحقق من الباقات والإضافات', 422, 'INVALID_BOOKING_SERVICES');
    return;
  }
  if (admin?.role === 'technician' || admin?.userType === 'technician') {
    sendError(res, 'غير مصرح لك بتعديل خدمات الحجز', 403);
    return;
  }
  try {
    const result = await withBookingLock(SCHEDULE_LOCK, async () => {
      const booking = await prisma.booking.findUnique({ where: { id } });
      if (!booking) throw Object.assign(new Error('الحجز غير موجود'), { statusCode: 404 });
      if (!admin && !canManageBooking(req, booking)) {
        throw Object.assign(new Error('غير مصرح لك بتعديل هذا الحجز'), { statusCode: 403 });
      }
      if (!admin && !customerCanEditServices(booking)) {
        throw Object.assign(new Error('الطلب أصبح مؤكدًا أو مغلقًا. ارجع للإدارة لتعديل الطلب.'), {
          statusCode: 409, code: 'BOOKING_EDIT_REQUIRES_ADMIN',
        });
      }
      if (['in_progress', 'completed', 'cancelled'].includes(booking.status)) {
        throw Object.assign(new Error('تعديل الخدمات متاح قبل بدء التنفيذ فقط'), { statusCode: 409 });
      }
      if (updatedAt && updatedAt !== booking.updatedAt.toISOString()) {
        throw Object.assign(new Error('تغيّر الطلب. أعد تحميل التفاصيل قبل التعديل.'), {
          statusCode: 409, code: 'BOOKING_CHANGED',
        });
      }
      if ((booking.metadata as any)?.cancellationRequest?.status === 'pending') {
        throw Object.assign(new Error('راجع طلب الإلغاء المعلق قبل تعديل الخدمات'), { statusCode: 409 });
      }

      const details = await editedOrderDetails(orderDetails, booking.address);
      const metadata = (booking.metadata || {}) as Prisma.JsonObject;
      const changeAt = new Date(Math.max(Date.now(), booking.updatedAt.getTime() + 1));
      const previousAdjustment = readInvoiceAdjustment(metadata);
      const adjustment = invoiceAdjustment === undefined ? previousAdjustment : {
        addition: invoiceAdjustment.addition as number,
        discount: invoiceAdjustment.discount as number,
      };
      const adjustmentChanged = previousAdjustment.addition !== adjustment.addition ||
        previousAdjustment.discount !== adjustment.discount;
      const reason = typeof invoiceAdjustment?.reason === 'string' ? invoiceAdjustment.reason.trim() : '';
      if (preview !== true && adjustmentChanged && (!reason || reason.length > 250)) {
        throw Object.assign(new Error('اكتب سبب تعديل الفاتورة بحد أقصى 250 حرفًا'), { statusCode: 422 });
      }
      const adjustedMetadata = {
        ...metadata,
        ...(invoiceAdjustment !== undefined ? { invoiceAdjustment: adjustment } : {}),
        ...(admin ? { editedByAdminAt: changeAt.toISOString() } : {}),
      };
      function calculateInvoice(price: number, discount: number) {
        const finalCents = toCents(price) + toCents(adjustment.addition) - toCents(adjustment.discount);
        if (finalCents < 0) {
          throw Object.assign(new Error('الخصم أكبر من قيمة الفاتورة بعد الإضافات'), { statusCode: 422 });
        }
        return {
          finalPrice: finalCents / 100,
          discount,
          beforeDiscount: (toCents(price) + toCents(discount)) / 100,
          invoiceAdjustment: adjustment,
        };
      }
      const auditInvoice = (finalPrice: number) => {
        if (!adjustmentChanged) return;
        Object.assign(req, {
          auditAction: 'adjust_booking_invoice',
          auditBefore: { ...previousAdjustment, finalPrice: booking.finalPrice },
          auditAfter: { ...adjustment, finalPrice, reason },
        });
      };
      async function notifyCustomer(title?: string, titleEn?: string) {
        if (!admin || !booking!.customerId) return;
        await Notification.create({
          target: 'customer', userId: booking!.customerId, eventId: `order:edited:${id}:${changeAt.toISOString()}`,
          title: 'تم تعديل حجزك', titleEn: 'Your booking was updated',
          message: `تم تعديل الحجز #${id}: ${title || getCanonicalBookingServiceTitle(booking)}`,
          messageEn: `Booking #${id} updated: ${titleEn || getCanonicalBookingServiceTitle(booking, 'en')}`,
          type: 'order', read: false, link: `/account/orders/${id}`,
        });
      }

      if (adjustmentOnly === true) {
        const price = (toCents(booking.finalPrice) - toCents(previousAdjustment.addition) +
          toCents(previousAdjustment.discount)) / 100;
        const invoice = calculateInvoice(price, booking.discount ?? 0);
        if (preview === true) return { preview: true, ...invoice };
        const updated = await prisma.booking.update({
          where: { id, updatedAt: booking.updatedAt },
          data: {
            ...details, updatedAt: changeAt, metadata: adjustedMetadata,
            ...(adjustmentChanged ? { finalPrice: invoice.finalPrice, totalPrice: invoice.finalPrice } : {}),
          },
        });
        auditInvoice(updated.finalPrice);
        await notifyCustomer();
        return updated;
      }

      let pricing;
      try {
        pricing = await calculateMultiServiceBookingPrice(
          services, removeCoupon === true ? undefined : booking.promoCode || undefined,
          booking.customerPhone, id,
        );
      } catch (error) {
        if (error instanceof CouponValidationError) throw error;
        throw Object.assign(error as Error, { statusCode: 422 });
      }
      if (pricing.couponSnapshot) {
        const couponId = pricing.couponSnapshot.couponId;
        const [couponUse, offerUse] = await Promise.all([
          prisma.couponUsage.findFirst({ where: { orderId: id, couponId } }),
          prisma.offerUsage.findFirst({ where: { orderId: id, offerId: couponId } }),
        ]);
        if (!couponUse && !offerUse) {
          throw Object.assign(new Error('تعذر إعادة احتساب الخصم السابق. راجع الكوبون أو أزله لمتابعة التعديل.'), {
            statusCode: 409, code: 'BOOKING_COUPON_UNVERIFIED',
          });
        }
      }
      const invoice = calculateInvoice(pricing.finalPrice, pricing.discount);
      const first = pricing.items[0];
      const categories = new Set(await Promise.all(pricing.items.map(item => mapCategoryCanonical(item.category))));
      const primary = await mapCategoryCanonical(first.category);
      const category = categories.has('car') && categories.has('home') ? 'mixed' : primary;
      const serviceIds = pricing.items.map(item => item.serviceId);
      const timing = await assertSlotAvailability({
        dateStr: booking.date,
        timeStr: booking.scheduledStart || booking.timeSlotStart || booking.time,
        serviceId: first.serviceId,
        serviceIds,
        category: primary,
        customDuration: pricing.totalServiceDuration,
        compositeServices: pricing.items,
        excludeBookingId: booking.id,
        technicianId: booking.assignedTechnicianId || undefined,
        vehiclePlate: (booking.metadata as any)?.vehicleDetails?.plateNumber,
      });
      if (preview === true) {
        return { preview: true, ...invoice,
          scheduledStart: timing.scheduledStart, scheduledEnd: timing.scheduledEnd,
          totalOccupiedMinutes: timing.totalOccupiedMinutes };
      }

      const title = pricing.items.map(item => item.title).join(' + ');
      const titleEn = pricing.items.map(item => item.titleEn || item.title).join(' + ');

      if (removeCoupon === true && booking.promoCode) {
        const [offerUse, couponUses] = await Promise.all([
          prisma.offerUsage.findUnique({ where: { orderId: id } }),
          prisma.couponUsage.findMany({ where: { orderId: id } }),
        ]);
        if (offerUse) {
          await prisma.offerUsage.delete({ where: { orderId: id } });
          await prisma.offer.updateMany({ where: { id: offerUse.offerId, usageCount: { gt: 0 } }, data: { usageCount: { decrement: 1 } } });
        }
        for (const use of couponUses) {
          await prisma.couponUsage.delete({ where: { id: use.id } });
          await prisma.coupon.updateMany({ where: { id: use.couponId, currentUsageCount: { gt: 0 } },
            data: { currentUsageCount: { decrement: 1 } } });
        }
      } else if (pricing.couponSnapshot) {
        await prisma.couponUsage.updateMany({
          where: { orderId: id, couponId: pricing.couponSnapshot.couponId },
          data: { actualDiscountAmount: pricing.couponDiscount, originalPrice: pricing.subtotal, finalPrice: pricing.finalPrice },
        });
      }

      const updated = await prisma.booking.update({
        where: { id, updatedAt: booking.updatedAt },
        data: {
          ...details,
          updatedAt: changeAt,
          serviceId: first.serviceId,
          serviceSnapshot: {
            id: first.serviceId, title, titleEn, category: primary,
            image: first.image, price: pricing.finalPrice, duration: pricing.totalServiceDuration,
            services: pricing.items,
          } as unknown as Prisma.InputJsonValue,
          metadata: {
            ...adjustedMetadata, isMultiService: pricing.items.length > 1, serviceIds, services: pricing.items,
          } as unknown as Prisma.InputJsonValue,
          category,
          packageId: pricing.packageId || null,
          packageSnapshot: pricing.packageSnapshot as Prisma.InputJsonValue ?? Prisma.DbNull,
          addons: pricing.addons as unknown as Prisma.InputJsonValue,
          time: `${timing.scheduledStart} – ${timing.scheduledEnd}`,
          timeSlotStart: timing.scheduledStart,
          ...timing,
          serviceDurationMinutes: pricing.serviceDurationMinutes,
          travelTimeMinutes: pricing.travelTimeMinutes,
          duration: pricing.serviceDurationMinutes,
          basePrice: pricing.basePrice,
          totalPrice: invoice.finalPrice,
          discount: pricing.discount,
          serviceFee: pricing.serviceFee,
          finalPrice: invoice.finalPrice,
          promoCode: pricing.promoCode || null,
          couponSnapshot: pricing.couponSnapshot as Prisma.InputJsonValue ?? Prisma.DbNull,
        },
      });
      auditInvoice(updated.finalPrice);
      await notifyCustomer(title, titleEn);
      return updated;
    });
    sendSuccess(res, result);
  } catch (error: any) {
    if (error.code === 'P2025') {
      sendError(res, 'تغيّر الطلب أثناء التعديل. أعد تحميله وحاول مرة أخرى.', 409, 'BOOKING_CHANGED');
      return;
    }
    sendError(res, error.message || 'تعذر تعديل الحجز', error.statusCode || 409, error.code);
  }
}

export async function createBooking(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const {
      serviceId,
      services,
      packageId,
      addonIds,
      category: bookingCategory,
      date,
      time,
      address,
      notes,
      promoCode,
      guestName,
      guestPhone,
    } = req.body;

    const rawServices = Array.isArray(services) && services.length > 0
      ? services
      : (serviceId ? [{ serviceId, packageId, addonIds }] : []);

    // Strict Required Validation: Category & Service are mandatory
    if (rawServices.length === 0) {
      sendError(res, 'يرجى اختيار خدمة للمتابعة وإتمام الحجز', 400, 'MISSING_SERVICE');
      return;
    }

    if (!bookingCategory) {
      sendError(res, 'يرجى تحديد قسم الخدمة (سيارات أو منازل)', 400, 'MISSING_CATEGORY');
      return;
    }

    if (typeof bookingCategory !== 'string' || !bookingCategory.trim()) {
      sendError(res, 'قسم الخدمة المحدد غير صالح', 400, 'INVALID_CATEGORY');
      return;
    }

    if (!date || !time || !address) {
      sendError(res, 'يرجى استكمال جميع بيانات الحجز المطلوبة (الموعد والعنوان)', 400, 'MISSING_BOOKING_FIELDS');
      return;
    }

    // 1. Fetch and validate primary service (Reject non-existent, deleted, archived, unavailable, or inactive services)
    const primaryServiceId = rawServices[0].serviceId;
    const service = await Service.findOne({ id: primaryServiceId });
    if (!service) {
      sendError(res, 'الخدمة المطلوبة غير موجودة في النظام', 404, 'SERVICE_NOT_FOUND');
      return;
    }

    if (!service.available || (service as any).isArchived || (service as any).active === false) {
      sendError(res, 'الخدمة المختارة غير متاحة للحجز حالياً أو تم إيقافها', 400, 'SERVICE_UNAVAILABLE');
      return;
    }

    // Category Verification for single service
    if (rawServices.length === 1 && service.category !== bookingCategory && bookingCategory !== 'all') {
      sendError(
        res,
        `تصنيف الخدمة المختارة (${service.category}) لا يتوافق مع قسم الحجز المحدد (${bookingCategory})`,
        400,
        'SERVICE_CATEGORY_MISMATCH'
      );
      return;
    }

    // 2. Resolve customer first
    const adminId = (req as AuthenticatedAdminRequest).admin?._id;
    const adminCustomerId = adminId && req.body.customerId;
    const bookingCustomer = adminCustomerId
      ? await User.findById(String(adminCustomerId))
      : req.user;
    if (adminCustomerId && !bookingCustomer) {
      sendError(res, 'العميل غير موجود', 404, 'CUSTOMER_NOT_FOUND');
      return;
    }
    const customerId = bookingCustomer?._id;
    const rawCustomerName = guestName ?? req.body.customerName ?? bookingCustomer?.name;
    const nameVal = validateCustomerName(rawCustomerName, true);
    if (!nameVal.isValid) {
      sendError(res, nameVal.message || 'يرجى إدخال اسم العميل', 422, nameVal.code || 'NAME_REQUIRED');
      return;
    }
    const customerName = String(rawCustomerName).trim();
    let customerPhone = bookingCustomer?.phone || guestPhone || req.body.customerPhone;

    if (!customerPhone) {
      sendError(res, 'يرجى إدخال رقم الهاتف لإتمام الحجز', 422, 'PHONE_REQUIRED');
      return;
    }

    const cleanCustomerPhone = String(customerPhone).trim();
    const phoneVal = validateEgyptianPhone(cleanCustomerPhone);
    if (!phoneVal.isValid) {
      sendError(
        res,
        phoneVal.message || CANONICAL_PHONE_ERROR_MESSAGE,
        400,
        phoneVal.code || CANONICAL_PHONE_ERROR_CODE
      );
      return;
    }

    customerPhone = cleanCustomerPhone;

    const rawKey = req.get('Idempotency-Key') || req.get('X-Idempotency-Key');
    if (rawKey && !/^[A-Za-z0-9_-]{20,128}$/.test(rawKey)) {
      sendError(res, 'مفتاح إعادة المحاولة غير صالح', 400, 'INVALID_IDEMPOTENCY_KEY');
      return;
    }
    const bookingActor = adminId ? ['admin', String(adminId)]
      : req.user ? ['customer', String(req.user._id)] : ['guest', customerPhone];
    const idempotencyKey = rawKey && createHash('sha256')
      .update(JSON.stringify([rawKey, ...bookingActor]))
      .digest('hex');
    const requestHash = idempotencyKey && createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
    const bookingResponse = (booking: any) => ({
      ...booking,
      ...(!req.user && !(req as any).admin ? { bookingAccess: generateBookingAccessToken(booking.id) } : {}),
    });

    const findBookingReplay = async () => {
      if (!idempotencyKey) return null;
      const booking = await prisma.booking.findFirst({
        where: { metadata: { path: ['idempotencyKey'], equals: idempotencyKey } },
      });
      if (booking && (booking.metadata as { requestHash?: string })?.requestHash !== requestHash) {
        throw Object.assign(new Error('مفتاح إعادة المحاولة مرتبط بطلب آخر'), {
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_REUSED',
        });
      }
      return booking;
    };

    const replay = await findBookingReplay();
    if (replay) {
      sendSuccess(res, bookingResponse(replay), 'تم استرجاع الحجز المؤكد مسبقاً لمنع التكرار');
      return;
    }

    // 3. Authoritative Server-Side Price & Duration Calculation (multi-service, packages, add-ons, coupons)
    let pricing: any;
    try {
      if (rawServices.length > 1 || (Array.isArray(services) && services.length > 0)) {
        pricing = await calculateMultiServiceBookingPrice(rawServices, promoCode, cleanCustomerPhone);
      } else {
        pricing = await calculateBookingPrice({
          serviceId: service.id,
          packageId,
          addonIds,
          promoCode,
          customerPhone: cleanCustomerPhone,
        });
      }
    } catch (priceErr: any) {
      const existing = await findBookingReplay();
      if (existing) {
        sendSuccess(res, bookingResponse(existing), 'تم استرجاع الحجز المؤكد مسبقاً لمنع التكرار');
        return;
      }
      sendError(res, priceErr.message, 422, 'PRICING_VALIDATION_ERROR');
      return;
    }

    const { reviewedPrice } = req.body;
    if (reviewedPrice !== undefined && (!Number.isFinite(reviewedPrice) || reviewedPrice < 0 ||
      toCents(reviewedPrice) !== toCents(pricing.finalPrice))) {
      sendError(res, 'سعر الحجز اتغيّر. راجع الإجمالي الجديد قبل التأكيد.', 409, 'BOOKING_PRICE_CHANGED', {
        finalPrice: pricing.finalPrice,
      });
      return;
    }

    // 3.5 Authoritative Address & Location Validation (with IDOR protection)
    let finalGovId = address.governorateId || address.governorate;
    let finalCityId = address.cityId || address.city;
    let finalArea = address.area;
    let finalBuilding = address.building;
    let finalFloor = address.floor;
    let finalApartment = address.apartment;
    let finalLandmark = address.landmark;
    let finalAddressNotes = address.notes || address.details;
    let finalAddressLabel = address.label || 'المنزل';

    // Anti-IDOR: If user selected an existing addressId, verify ownership
    if (address.addressId) {
      if (!req.user && !(req as any).admin) {
        sendError(res, 'سجّل الدخول لاستخدام عنوان محفوظ', 403, 'FORBIDDEN_ADDRESS_ACCESS');
        return;
      }
      const savedAddr = await CustomerAddress.findById(address.addressId);
      if (!savedAddr) {
        sendError(res, 'العنوان المحدد غير موجود', 404, 'ADDRESS_NOT_FOUND');
        return;
      }

      const isOwner =
        Boolean(customerId && savedAddr.customerId && String(savedAddr.customerId) === String(customerId));

      if (!isOwner) {
        sendError(res, 'غير مصرح لك باستخدام هذا العنوان', 403, 'FORBIDDEN_IDOR');
        return;
      }

      finalGovId = savedAddr.governorateId;
      finalCityId = savedAddr.cityId;
      finalArea = savedAddr.area;
      finalBuilding = savedAddr.building;
      finalFloor = savedAddr.floor;
      finalApartment = savedAddr.apartment;
      finalLandmark = savedAddr.landmark;
      finalAddressNotes = savedAddr.notes;
      finalAddressLabel = savedAddr.label;
    }

    if (!finalGovId || !finalCityId || !finalArea) {
      sendError(res, 'يرجى تحديد المحافظة، المدينة، وتفاصيل العنوان', 422, 'ADDRESS_INCOMPLETE');
      return;
    }

    // Validate governorate in DB (active check)
    const governorateDoc = await LocationGovernorate.findOne({
      $or: [{ id: finalGovId }, { name: finalGovId }],
      active: true,
    });

    if (!governorateDoc) {
      sendError(res, 'المحافظة المختارة غير مفعلة أو غير متوفرة لتقديم الخدمة حالياً', 422, 'LOCATION_GOVERNORATE_INVALID');
      return;
    }

    // Validate city in DB under this governorate (active check)
    const cityDoc = (governorateDoc.cities || []).find(
      (c) => (c.id === finalCityId || c.name === finalCityId) && c.active
    );

    if (!cityDoc) {
      sendError(res, 'المنطقة أو المدينة المختارة غير متوفرة ضمن المحافظة المحددة أو تم تعطيلها مؤقتاً', 422, 'LOCATION_CITY_INVALID');
      return;
    }

    // Build immutable address snapshot
    const validatedAddressSnapshot = {
      addressId: address.addressId || undefined,
      label: finalAddressLabel,
      governorateId: governorateDoc.id,
      governorateNameSnapshot: governorateDoc.name,
      cityId: cityDoc.id,
      cityNameSnapshot: cityDoc.name,
      governorate: governorateDoc.name,
      city: cityDoc.name,
      area: finalArea,
      building: finalBuilding || '',
      floor: finalFloor || '',
      apartment: finalApartment || '',
      landmark: finalLandmark || '',
      notes: finalAddressNotes || '',
      details: finalAddressNotes || '',
    };

    const isMulti = pricing.items && pricing.items.length > 1;
    const targetServiceIds = isMulti && Array.isArray(pricing.items)
      ? pricing.items.map((i: any) => i.serviceId).filter(Boolean)
      : [service.id];

    // 4. Concurrency-Safe Authoritative Category-Based Slot Assertion & Booking Creation
    // The service record from DB is the absolute source of truth (never trust spoofed client category)
    const authoritativeCategory = (service?.category ? await mapCategoryCanonical(service.category) : await resolveTargetCategory(bookingCategory, service.id, targetServiceIds)) || 'car';

    // Collect ALL categories and vehicle plates involved for atomic multi-resource locking
    const allCategoriesInOrder = new Set<string>();
    allCategoriesInOrder.add(authoritativeCategory);
    if (isMulti && Array.isArray(pricing.items)) {
      for (const item of pricing.items) {
        const itemCat = normalizeCategory(item.category) || (item.serviceId ? await mapCategoryCanonical(item.serviceId) : undefined) || 'car';
        allCategoriesInOrder.add(itemCat);
      }
    }

    // Determine authoritative category: if services span both car and home, mark as mixed
    const finalOrderCategory =
      allCategoriesInOrder.has('car') && allCategoriesInOrder.has('home')
        ? 'mixed'
        : authoritativeCategory;

    const vehiclePlateInput = req.body.vehicleDetails?.plateNumber || req.body.vehiclePlate || (typeof req.body.plateNumber === 'string' ? req.body.plateNumber : undefined);

    let bookingResult: { isDuplicate: boolean; booking: any };
    try {
      bookingResult = await withBookingLock(SCHEDULE_LOCK, async () => {
        const existing = await findBookingReplay();
        if (existing) return { isDuplicate: true, booking: existing };
        // 4.1 Authoritative Server-Side Availability Check under serialized multi-resource lock
        const slotTiming = await assertSlotAvailability({
          dateStr: date,
          timeStr: time,
          serviceId: service.id,
          serviceIds: targetServiceIds,
          category: authoritativeCategory,
          customDuration: pricing.totalServiceDuration,
          compositeServices: isMulti ? pricing.items : undefined,
          vehiclePlate: vehiclePlateInput,
        });

        // 4.3 Generate unique human-readable Order Number (collision-free)
        let nextNum = 100 + (await Booking.countDocuments()) + 1;
        let orderNumber = generateOrderNumber(nextNum);
        while ((await Booking.exists({ id: orderNumber })) || (await CouponUsage.exists({ orderId: orderNumber })) || (await prisma.offerUsage.findUnique({ where: { orderId: orderNumber }, select: { orderId: true } }))) {
          nextNum++;
          orderNumber = generateOrderNumber(nextNum);
        }

        // 4.4 Race-condition safe atomic coupon redemption if a coupon is applied
        if (pricing.couponSnapshot) {
          await redeemCouponAtomically({
            code: pricing.couponSnapshot.couponCode,
            orderTotal: pricing.subtotal,
            customerPhone: customerPhone.trim(),
            orderId: orderNumber,
            customerName,
            customerId,
          });
        }

        const initialTimeline: ITimelineEvent[] = [
          {
            status: 'pending',
            label: 'تم استلام طلب الحجز',
            labelEn: 'Booking Request Received',
            timestamp: new Date().toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }),
            completed: true,
            description: 'طلبك قيد المراجعة والتأكيد من فريق العمليات',
            descriptionEn: 'Your booking is being reviewed by operations',
            changedBy: 'system',
          },
        ];

        // 4.5 Create Booking Record with immutable snapshot
        const created = await Booking.create({
          id: orderNumber,
          customerId,
          customerName,
          customerPhone: cleanCustomerPhone,
          serviceId: service.id,
          serviceSnapshot: {
            id: service.id,
            title: isMulti ? pricing.items.map((i: any) => i.title).join(' + ') : service.title,
            titleEn: isMulti ? pricing.items.map((i: any) => i.titleEn).join(' + ') : service.titleEn,
            category: authoritativeCategory,
            image: service.image,
            price: pricing.finalPrice,
            duration: pricing.totalServiceDuration,
            services: pricing.items || undefined,
          },
          packageId: pricing.packageId || null,
          packageSnapshot: pricing.packageSnapshot || null,
          addons: pricing.addons || [],
          category: finalOrderCategory,
          date,
          time: `${slotTiming.scheduledStart} – ${slotTiming.scheduledEnd}`,
          timeSlotStart: slotTiming.scheduledStart,
          scheduledStart: slotTiming.scheduledStart,
          scheduledEnd: slotTiming.scheduledEnd,
          serviceDurationMinutes: pricing.serviceDurationMinutes,
          travelTimeMinutes: pricing.travelTimeMinutes,
          totalOccupiedMinutes: slotTiming.totalOccupiedMinutes,
          duration: pricing.serviceDurationMinutes,
          address: validatedAddressSnapshot,
          basePrice: pricing.basePrice,
          totalPrice: pricing.finalPrice,
          discount: pricing.discount,
          serviceFee: pricing.serviceFee,
          finalPrice: pricing.finalPrice,
          currency: 'ج.م',
          promoCode: pricing.promoCode,
          couponSnapshot: pricing.couponSnapshot,
          status: 'pending',
          timeline: initialTimeline,
          notes,
          metadata: {
            ...(idempotencyKey ? { idempotencyKey, requestHash } : {}),
            createdVia: adminId ? 'admin' : 'customer',
            isMultiService: isMulti,
            serviceIds: targetServiceIds,
            services: pricing.items || undefined,
          },
        });
        return { isDuplicate: false, booking: created };
      });
    } catch (availOrLockErr: any) {
      if (availOrLockErr instanceof CouponValidationError) throw availOrLockErr;
      if (
        availOrLockErr.code === 'OFFICIAL_HOLIDAY' ||
        availOrLockErr.code === 'BLOCKED_DATE' ||
        availOrLockErr.code === 'OUTSIDE_WORKING_DAYS' ||
        availOrLockErr.message?.includes('عطلة') ||
        availOrLockErr.message?.includes('مغلق بالكامل') ||
        availOrLockErr.message?.includes('خارج أيام العمل')
      ) {
        sendError(
          res,
          availOrLockErr.message || 'التاريخ المحدد عطلة رسمية أو غير متاح للحجز',
          availOrLockErr.statusCode || 422,
          availOrLockErr.code || 'OFFICIAL_HOLIDAY'
        );
        return;
      }

      if (
        availOrLockErr.code === 'TIME_BEFORE_WORK_HOURS' ||
        availOrLockErr.code === 'TIME_EXCEEDS_WORK_HOURS'
      ) {
        sendError(
          res,
          availOrLockErr.message,
          409,
          availOrLockErr.code
        );
        return;
      }

      const isSlotConflict =
        availOrLockErr.code === 'SLOT_UNAVAILABLE' ||
        (availOrLockErr.statusCode === 409 && availOrLockErr.code !== 'IDEMPOTENCY_KEY_REUSED') ||
        availOrLockErr.message?.includes('غير متاح') ||
        availOrLockErr.message?.includes('يتعارض') ||
        availOrLockErr.message?.includes('محجوز') ||
        availOrLockErr.message?.includes('خارج ساعات العمل');

      if (isSlotConflict) {
        sendError(
          res,
          availOrLockErr.message || 'الموعد لم يعد متاحًا، يرجى اختيار موعد آخر.',
          409,
          availOrLockErr.code || 'TIME_SLOT_UNAVAILABLE',
          availOrLockErr.suggestedSlots ? { suggestedSlots: availOrLockErr.suggestedSlots } : undefined
        );
        return;
      }
      throw availOrLockErr;
    }

    if (bookingResult.isDuplicate) {
      sendSuccess(res, bookingResponse(bookingResult.booking), 'تم استرجاع الحجز المؤكد مسبقاً لمنع التكرار', 200);
      return;
    }

    const newBooking = bookingResult.booking;

    // Update customer stats
    if (customerId) {
      await User.findByIdAndUpdate(customerId, {
        $inc: { ordersCount: 1 },
      });
    }

    // Automatically save customer address so it is permanently remembered for all subsequent orders
    if (!address.addressId && req.body.saveAddress !== false && (req.user || adminId)) {
      try {
        const existingAddr = await CustomerAddress.findOne({
          ...(customerId ? { customerId } : { customerId: null, customerPhone: customerPhone.trim() }),
          governorateId: governorateDoc.id,
          cityId: cityDoc.id,
          area: finalArea,
          building: finalBuilding || '',
          floor: finalFloor || '',
          apartment: finalApartment || '',
        });

        if (!existingAddr) {
          const addrCount = await CustomerAddress.countDocuments(
            customerId ? { customerId } : { customerPhone: customerPhone.trim() }
          );
          await CustomerAddress.create({
            customerId: customerId || undefined,
            customerPhone: customerPhone.trim(),
            label: finalAddressLabel,
            governorateId: governorateDoc.id,
            governorateNameSnapshot: governorateDoc.name,
            cityId: cityDoc.id,
            cityNameSnapshot: cityDoc.name,
            area: finalArea,
            building: finalBuilding || '',
            floor: finalFloor || '',
            apartment: finalApartment || '',
            landmark: finalLandmark || '',
            notes: finalAddressNotes || '',
            isDefault: addrCount === 0,
          });
        }
      } catch (saveAddrErr) {
        // Non-fatal if address auto-save fails
        console.error('Non-critical: Address auto-save encountered an error:', saveAddrErr);
      }
    }

    await queueBookingPush(`order:created:admin:${newBooking.id}`, `/admin/orders/${encodeURIComponent(newBooking.id)}`);

    // Automatic Notification Dispatches
    try {
      const canonicalTitleAr = getCanonicalBookingServiceTitle(newBooking, 'ar');
      const canonicalTitleEn = getCanonicalBookingServiceTitle(newBooking, 'en');

      await Notification.create({
        target: 'admin',
        eventId: `order:created:admin:${newBooking.id}`,
        title: 'طلب حجز جديد',
        titleEn: 'New Booking Created',
        message: `طلب جديد برقم #${newBooking.id} لخدمة ${canonicalTitleAr} للعميل ${newBooking.customerName} بقيمة ${newBooking.finalPrice} ج.م`,
        messageEn: `New booking #${newBooking.id} for ${canonicalTitleEn} from ${newBooking.customerName}`,
        type: 'order',
        read: false,
        link: `/admin/orders/${newBooking.id}`,
      });

      if (customerId) {
        const notifContent = getCustomerNotificationContentForStatus('pending', newBooking);
        await Notification.create({
          target: 'customer',
          userId: customerId.toString(),
          eventId: `order:created:cust:${newBooking.id}`,
          title: notifContent.title,
          titleEn: notifContent.titleEn,
          message: notifContent.message,
          messageEn: notifContent.messageEn,
          type: 'order',
          read: false,
          link: `/account/orders/${newBooking.id}`,
        });
      }
    } catch (notifErr) {
      console.warn('Non-critical: Booking notification dispatch error:', notifErr);
    }

    sendSuccess(
      res,
      bookingResponse(newBooking),
      `تم تأكيد حجزك بنجاح برقم (${newBooking.id})، سنتواصل معك قريباً!`,
      201
    );
  } catch (err: any) {
    const statusCode = err.statusCode || 500;
    const errorCode = err.code || 'BOOKING_FAILED';
    sendError(res, err.message || 'فشل إتمام الحجز', statusCode, errorCode);
  }
}

export async function getCustomerBookings(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    if (!req.user) {
      sendError(res, 'يرجى تسجيل الدخول لعرض حجوزاتك', 401);
      return;
    }

    // IDOR Protection: Strictly query only user's own bookings
    const bookings = await Booking.find({
      customerId: req.user._id,
    }).sort({ createdAt: -1 });

    sendSuccess(res, bookings);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getBookingById(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id);

    if (!booking) {
      sendError(res, 'الطلب غير موجود', 404);
      return;
    }

    // IDOR Protection: If requested by customer, ensure it belongs to them
    if (req.user && !canManageBooking(req, booking)) {
      sendError(res, 'غير مصرح لك بعرض بيانات هذا الحجز', 403, 'FORBIDDEN_ORDER_ACCESS');
      return;
    }

    // Direct API Protection / BOLA / RBAC for Admin & Technician users (Section 9 & 25)
    const adminUser = (req as any).admin;
    if (adminUser) {
      if (adminUser.userType === 'technician' || adminUser.role === 'technician') {
        const perms = adminUser.granularPermissions || [];
        const canView =
          perms.includes('orders.view_details') ||
          perms.includes('orders.view_assigned') ||
          perms.includes('orders.view') ||
          perms.includes('orders.*') ||
          perms.includes('*');

        if (!canView) {
          sendError(res, 'تم رفض الوصول: ليس لديك صلاحية عرض تفاصيل الطلب (orders.view_details)', 403, 'FORBIDDEN_PERMISSION');
          return;
        }

        const techId = adminUser.technicianId || adminUser._id.toString();
        const techPhone = adminUser.phone;
        const isAssigned =
          booking.assignedTechnicianId === techId ||
          (booking.technician && (booking.technician.id === techId || (techPhone && booking.technician.phone === techPhone)));

        if (!isAssigned) {
          auditService.log({
            actorId: adminUser._id.toString(),
            actorName: adminUser.name || adminUser.username,
            actorRole: 'technician',
            action: 'unauthorized_order_access_attempt',
            module: 'orders',
            entityType: 'Booking',
            entityId: booking.id,
            target: booking.id,
            status: 'critical',
            details: `محاولة وصول غير مصرح بها للطلب (${booking.id}) غير المسند للفني (${adminUser.name} - ${techId})`,
            ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '127.0.0.1',
            userAgent: (req.headers['user-agent'] as string) || 'Unknown Device',
          });

          sendError(res, 'غير مصرح لك بالوصول لهذا الطلب: الطلب غير مسند إليك', 403, 'FORBIDDEN_UNASSIGNED_ORDER');
          return;
        }

        // Granular field redaction based on permissions
        const bookingObj = typeof (booking as any).toObject === 'function' ? (booking as any).toObject() : { ...booking };
        if (!perms.includes('orders.view_customer')) bookingObj.customerName = 'عميل كلينزو';
        if (!perms.includes('orders.view_customer_phone')) bookingObj.customerPhone = '01*********';
        if (!perms.includes('orders.view_address')) {
          bookingObj.address = {
            label: bookingObj.address?.label || 'العنوان',
            governorate: bookingObj.address?.governorate || '',
            city: bookingObj.address?.city || '',
            area: '***',
          };
        }
        if (!perms.includes('orders.view_price')) {
          bookingObj.finalPrice = 0;
          bookingObj.basePrice = 0;
          bookingObj.totalPrice = 0;
        }
        if (!perms.includes('orders.view_notes')) delete bookingObj.notes;

        // Log successful view
        auditService.log({
          actorId: adminUser._id.toString(),
          actorName: adminUser.name || adminUser.username,
          actorRole: 'technician',
          action: 'view_assigned_order',
          module: 'orders',
          entityType: 'Booking',
          entityId: booking.id,
          target: booking.id,
          status: 'success',
          details: `استعراض تفاصيل الطلب المسند (${booking.id}) بواسطة الفني (${adminUser.name})`,
          ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Unknown Device',
        });

        sendSuccess(res, bookingObj);
        return;
      }
    }

    sendSuccess(res, booking);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function submitBookingReview(req: AuthenticatedRequest, res: Response): Promise<void> {
  const { rating, comment } = req.body || {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 ||
      typeof comment !== 'string' || !comment.trim() || comment.trim().length > 2000) {
    sendError(res, 'أدخل تقييمًا من 1 إلى 5 وتعليقًا لا يتجاوز 2000 حرف', 422, 'INVALID_REVIEW');
    return;
  }
  try {
    const booking = await Booking.findById(req.params.id);
    if (!booking || !canManageBooking(req, booking)) {
      sendError(res, 'الطلب غير موجود', 404, 'ORDER_NOT_FOUND');
      return;
    }
    if (booking.status !== 'completed') {
      sendError(res, 'يمكن تقييم الطلب بعد اكتمال الخدمة', 409, 'BOOKING_NOT_COMPLETED');
      return;
    }
    const content = comment.trim();
    const saved = await prisma.review.upsert({
      where: { id: `booking-review:${booking.id}` },
      update: { rating, comment: content, content, visible: false },
      create: {
        id: `booking-review:${booking.id}`,
        customerName: booking.customerName || 'عميل كلينزو',
        category: booking.category,
        service: booking.serviceSnapshot?.title || '',
        serviceName: booking.serviceSnapshot?.title || '',
        rating, comment: content, content, verified: true, visible: false,
      },
      select: { id: true },
    });
    sendSuccess(res, saved, 'تم حفظ تقييمك للمراجعة');
  } catch {
    sendError(res, 'تعذر حفظ التقييم', 500, 'REVIEW_SAVE_FAILED');
  }
}

export async function trackOrderPublic(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id);
    if (!booking || !canManageBooking(req, booking)) {
      sendError(res, 'سجّل الدخول أو افتح الطلب من الجهاز الذي استخدمته للحجز', 404, 'ORDER_NOT_FOUND');
      return;
    }

    sendSuccess(res, {
      id: booking.id,
      status: booking.status,
      metadata: {
        cancellationRequest: booking.metadata?.cancellationRequest,
        confirmedOnce: booking.metadata?.confirmedOnce,
        editedByAdminAt: booking.metadata?.editedByAdminAt,
        invoiceAdjustment: readInvoiceAdjustment(booking.metadata),
      },
      updatedAt: booking.updatedAt,
      promoCode: booking.promoCode,
      customerPhone: booking.customerPhone,
      customerName: booking.customerName,
      serviceId: booking.serviceId || booking.serviceSnapshot?.id,
      serviceTitle: booking.serviceSnapshot?.title || '',
      serviceSnapshot: booking.serviceSnapshot,
      category: booking.category,
      date: booking.date,
      time: booking.time,
      scheduledStart: booking.scheduledStart,
      scheduledEnd: booking.scheduledEnd,
      rescheduledFrom: booking.rescheduledFrom,
      rescheduledAt: booking.rescheduledAt,
      serviceDurationMinutes: booking.serviceDurationMinutes,
      travelTimeMinutes: booking.travelTimeMinutes,
      totalOccupiedMinutes: booking.totalOccupiedMinutes,
      timeline: booking.timeline,
      finalPrice: booking.finalPrice,
      basePrice: booking.basePrice,
      address: booking.address,
      technician: booking.technician,
      packageSnapshot: booking.packageSnapshot,
      addons: booking.addons,
      createdAt: booking.createdAt,
    });
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

// -------------------------------------------------------------
// ADMIN BOOKING & ORDER ENDPOINTS
// -------------------------------------------------------------

export async function getAllBookingsAdmin(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  try {
    const isTechUser = req.admin?.userType === 'technician' || req.admin?.role === 'technician';
    const perms = req.admin?.granularPermissions || [];

    if (isTechUser) {
      const canView =
        perms.includes('orders.view_assigned') ||
        perms.includes('orders.view') ||
        perms.includes('orders.*') ||
        perms.includes('*');

      if (!canView) {
        sendError(res, 'تم رفض الوصول: ليس لديك صلاحية عرض الطلبات المسندة (orders.view_assigned)', 403, 'ACCESS_DENIED_PERMISSION');
        return;
      }
    }

    const {
      status,
      category,
      date,
      dateFrom,
      dateTo,
      startDate,
      endDate,
      minPrice,
      maxPrice,
      serviceId,
      technicianId,
      search,
      bookingDateFrom,
      bookingDateTo,
      sortBy = 'createdAt',
      sortOrder = 'desc',
      page = '1',
      limit = '50',
    } = req.query;

    const filter: any = {};
    if (status && status !== 'all') filter.status = status;
    if (category && category !== 'all') filter.category = category;

    // Appointment / Booking Date filter
    const bFrom = (bookingDateFrom || req.query.bookingDateFrom) as string;
    const bTo = (bookingDateTo || req.query.bookingDateTo) as string;
    if (bFrom || bTo) {
      filter.date = {};
      if (bFrom) filter.date.$gte = String(bFrom);
      if (bTo) filter.date.$lte = String(bTo);
    } else if (date) {
      filter.date = date;
    }

    if (serviceId && serviceId !== 'all') filter.serviceId = serviceId;

    if (!isTechUser && technicianId && technicianId !== 'all') {
      filter.assignedTechnicianId = technicianId;
    }

    // STRICT ASSIGNED-ORDERS ISOLATION FOR TECHNICIANS AT DATABASE QUERY LEVEL (Section 8 & 24)
    if (isTechUser) {
      const techId = req.admin?.technicianId;
      if (!techId) {
        // If technician user has no linked technicianId, strictly return zero records
        filter.assignedTechnicianId = '__NO_LINKED_TECH__';
      } else {
        filter.assignedTechnicianId = techId;
      }
    }

    // Date range filter
    const from = (dateFrom || startDate) as string;
    const to = (dateTo || endDate) as string;
    if (from || to) {
      filter.createdAt = {};
      if (from) {
        filter.createdAt.$gte = new Date(from);
      }
      if (to) {
        const end = new Date(to);
        end.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = end;
      }
    }

    // Price range filter
    if (minPrice !== undefined || maxPrice !== undefined) {
      filter.finalPrice = {};
      if (minPrice !== undefined && minPrice !== '') {
        filter.finalPrice.$gte = Number(minPrice);
      }
      if (maxPrice !== undefined && maxPrice !== '') {
        filter.finalPrice.$lte = Number(maxPrice);
      }
    }

    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim();
      const searchConditions = [
        { id: { $regex: q, $options: 'i' } },
        { customerName: { $regex: q, $options: 'i' } },
        { customerPhone: { $regex: q, $options: 'i' } },
        { 'serviceSnapshot.title': { $regex: q, $options: 'i' } },
      ];

      if (isTechUser) {
        filter.$and = [
          { $or: searchConditions },
          { assignedTechnicianId: req.admin?.technicianId || '__NO_LINKED_TECH__' },
        ];
      } else {
        filter.$or = searchConditions;
      }
    }

    // Sorting
    const sortField = typeof sortBy === 'string' ? sortBy : 'createdAt';
    const sortDir = sortOrder === 'asc' ? 1 : -1;
    const sort: Record<string, 1 | -1> = { [sortField]: sortDir };
    if (sortField === 'date') sort.scheduledStart = sortDir;
    sort.id = 1;

    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit as string, 10) || 50);
    const skip = (pageNum - 1) * limitNum;

    const [bookings, total] = await Promise.all([
      Booking.find(filter).sort(sort).skip(skip).limit(limitNum),
      Booking.countDocuments(filter),
    ]);

    let finalBookings = bookings;
    if (isTechUser) {
      finalBookings = bookings.map((b: any) => {
        const item = typeof b.toObject === 'function' ? b.toObject() : { ...b };
        if (!perms.includes('orders.view_customer')) item.customerName = 'عميل كلينزو';
        if (!perms.includes('orders.view_customer_phone')) item.customerPhone = '01*********';
        if (!perms.includes('orders.view_address')) {
          item.address = {
            label: item.address?.label || 'العنوان',
            governorate: item.address?.governorate || '',
            city: item.address?.city || '',
            area: '***',
          };
        }
        if (!perms.includes('orders.view_price')) {
          item.finalPrice = 0;
          item.basePrice = 0;
          item.totalPrice = 0;
        }
        if (!perms.includes('orders.view_notes')) delete item.notes;
        return item;
      });
    }

    sendSuccess(res, {
      bookings: finalBookings,
      pagination: {
        total,
        page: pageNum,
        pages: Math.ceil(total / limitNum),
      },
    });
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function updateBookingStatus(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { status, note, approveCancellationRequest } = req.body;

    const validStatuses: BookingStatus[] = ['pending', 'confirmed', 'assigned', 'on_the_way', 'in_progress', 'completed', 'cancelled'];
    if (!validStatuses.includes(status)) {
      sendError(res, 'حالة الحجز غير صالحة', 422);
      return;
    }

    let booking = await Booking.findOne({ id });
    if (!booking) {
      sendError(res, 'الحجز غير موجود', 404);
      return;
    }

    // Technician role restrictions: enforce assignment ownership and granular status permissions
    const isTechUser = req.admin?.userType === 'technician' || req.admin?.role === 'technician';
    const perms = req.admin?.granularPermissions || [];

    if (isTechUser) {
      const techId = req.admin?.technicianId || req.admin?._id.toString();
      const techPhone = (req.admin as any)?.phone;
      const isAssigned =
        booking.assignedTechnicianId === techId ||
        booking.assignedTechnicianId === req.admin?._id.toString() ||
        (booking.technician && (booking.technician.id === techId || (techPhone && booking.technician.phone === techPhone)));

      if (!isAssigned) {
        auditService.log({
          actorId: req.admin?._id?.toString() || 'anonymous',
          actorName: req.admin?.name || req.admin?.username || 'Technician',
          actorRole: 'technician',
          action: 'unauthorized_order_mutation_attempt',
          module: 'orders',
          entityType: 'Booking',
          entityId: booking.id,
          target: booking.id,
          status: 'critical',
          details: `محاولة تعديل حالة طلب غير مسند للفني (${booking.id})`,
          ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Unknown Device',
        });
        sendError(res, 'ليس لديك صلاحية لتعديل طلب غير مسند إليك', 403, 'FORBIDDEN_NOT_YOUR_ORDER');
        return;
      }

      const hasGranular = Array.isArray(perms) && perms.length > 0;
      const roleOrLegacyCanEdit = (req.admin?.permissions as any)?.orders === 'edit' || req.admin?.role === 'owner' || (!hasGranular && req.admin?.role === 'technician');

      // Check granular status permissions (Section 11, 12, 13)
      if (status === 'confirmed') {
        const canReceive = perms.includes('orders.receive') || perms.includes('orders.edit') || perms.includes('orders.manage') || perms.includes('*') || (!hasGranular && roleOrLegacyCanEdit);
        if (!canReceive) {
          auditService.log({
            actorId: req.admin?._id?.toString() || 'anonymous',
            actorName: req.admin?.name || req.admin?.username || 'Technician',
            actorRole: 'technician',
            action: 'unauthorized_status_change_attempt',
            module: 'orders',
            entityType: 'Booking',
            entityId: booking.id,
            target: booking.id,
            status: 'warning',
            details: 'محاولة استلام طلب دون امتلاك صلاحية orders.receive',
          });
          sendError(res, 'تم رفض العملية: ليس لديك صلاحية استلام الطلب (orders.receive)', 403, 'FORBIDDEN_RECEIVE_PERMISSION');
          return;
        }
      } else if (status === 'in_progress') {
        const canStart = perms.includes('orders.start_execution') || perms.includes('orders.edit') || perms.includes('orders.manage') || perms.includes('*') || (!hasGranular && roleOrLegacyCanEdit);
        if (!canStart) {
          auditService.log({
            actorId: req.admin?._id?.toString() || 'anonymous',
            actorName: req.admin?.name || req.admin?.username || 'Technician',
            actorRole: 'technician',
            action: 'unauthorized_status_change_attempt',
            module: 'orders',
            entityType: 'Booking',
            entityId: booking.id,
            target: booking.id,
            status: 'warning',
            details: 'محاولة بدء تنفيذ طلب دون امتلاك صلاحية orders.start_execution',
          });
          sendError(res, 'تم رفض العملية: ليس لديك صلاحية بدء تنفيذ الطلب (orders.start_execution)', 403, 'FORBIDDEN_START_PERMISSION');
          return;
        }
      } else if (status === 'completed') {
        const canFinish = perms.includes('orders.mark_finished') || perms.includes('orders.complete') || perms.includes('orders.edit') || perms.includes('orders.manage') || perms.includes('*') || (!hasGranular && roleOrLegacyCanEdit);
        if (!canFinish) {
          auditService.log({
            actorId: req.admin?._id?.toString() || 'anonymous',
            actorName: req.admin?.name || req.admin?.username || 'Technician',
            actorRole: 'technician',
            action: 'unauthorized_status_change_attempt',
            module: 'orders',
            entityType: 'Booking',
            entityId: booking.id,
            target: booking.id,
            status: 'warning',
            details: 'محاولة إنهاء/إكمال طلب دون امتلاك صلاحية orders.mark_finished',
          });
          sendError(res, 'تم رفض العملية: ليس لديك صلاحية إنهاء أو إكمال الطلب (orders.mark_finished)', 403, 'FORBIDDEN_FINISH_PERMISSION');
          return;
        }
      } else if (status === 'cancelled') {
        const canCancel = perms.includes('orders.cancel') || perms.includes('orders.edit') || perms.includes('orders.manage') || perms.includes('*') || (!hasGranular && roleOrLegacyCanEdit);
        if (!canCancel) {
          auditService.log({
            actorId: req.admin?._id?.toString() || 'anonymous',
            actorName: req.admin?.name || req.admin?.username || 'Technician',
            actorRole: 'technician',
            action: 'unauthorized_status_change_attempt',
            module: 'orders',
            entityType: 'Booking',
            entityId: booking.id,
            target: booking.id,
            status: 'warning',
            details: 'محاولة إلغاء طلب دون امتلاك صلاحية orders.cancel',
          });
          sendError(res, 'تم رفض العملية: ليس لديك صلاحية إلغاء الطلب (orders.cancel)', 403, 'FORBIDDEN_CANCEL_PERMISSION');
          return;
        }
      }

      if (note && note.trim()) {
        const canAddNote = perms.includes('orders.add_note') || perms.includes('orders.edit_note') || perms.includes('orders.edit') || perms.includes('*') || (!hasGranular && roleOrLegacyCanEdit);
        if (!canAddNote) {
          sendError(res, 'تم رفض العملية: ليس لديك صلاحية إضافة ملاحظات على الطلب (orders.add_note)', 403, 'FORBIDDEN_NOTE_PERMISSION');
          return;
        }
      }
    }

    const prevStatus = booking.status;
    const cancellationRequest = booking.metadata?.cancellationRequest;
    if (approveCancellationRequest === true && (status !== 'cancelled' || cancellationRequest?.status !== 'pending' ||
        ['in_progress', 'completed', 'cancelled'].includes(prevStatus))) {
      sendError(res, 'طلب الإلغاء لم يعد قابلًا للموافقة', 409, 'CANCELLATION_REQUEST_CHANGED');
      return;
    }

    // Terminal states cannot be altered
    if (prevStatus === 'completed') {
      sendError(res, 'الطلب مكتمل بالفعل ولا يمكن تعديل حالته', 422);
      return;
    }
    if (prevStatus === 'cancelled') {
      sendError(res, 'الطلب ملغي ولا يمكن تعديل حالته', 422);
      return;
    }

    // Strict workflow transition engine
    if (status !== prevStatus) {
      if (status === 'cancelled') {
        // Business cancellation permitted from active non-terminal statuses
      } else if (prevStatus === 'pending') {
        if (status !== 'confirmed') {
          if (status === 'completed') {
            sendError(res, 'لا يمكن إكمال الطلب مباشرة من حالة الانتظار. يجب استلام الطلب وتعيين الفني وبدء التنفيذ أولاً', 422);
          } else if (status === 'in_progress') {
            sendError(res, 'لا يمكن بدء تنفيذ الطلب مباشرة. يجب استلام الطلب وتعيين الفني أولاً', 422);
          } else if (status === 'assigned') {
            sendError(res, 'يجب استلام الطلب أولاً قبل تعيين الفني', 422);
          } else {
            sendError(res, 'انتقال غير صالح لحالة الطلب', 422);
          }
          return;
        }
      } else if (prevStatus === 'confirmed') {
        const hasAssignedTech = Boolean(booking.assignedTechnicianId || booking.technician?.id);
        if (status === 'in_progress' && hasAssignedTech) {
          // Permitted: technician is already assigned to this order, so starting execution is valid
        } else if (status !== 'assigned') {
          if (status === 'completed') {
            sendError(res, 'لا يمكن إكمال الطلب في مرحلة الاستلام. يجب تعيين الفني وبدء التنفيذ أولاً', 422);
          } else if (status === 'in_progress') {
            sendError(res, 'يجب تعيين فني للطلب أولاً قبل بدء التنفيذ', 422);
          } else {
            sendError(res, 'انتقال غير صالح لحالة الطلب', 422);
          }
          return;
        }
        if (!hasAssignedTech) {
          sendError(res, 'يرجى اختيار وتعيين الفني المختص لإسناد الطلب إليه', 422);
          return;
        }
      } else if (prevStatus === 'assigned') {
        if (status !== 'on_the_way' && status !== 'in_progress') {
          if (status === 'completed') {
            sendError(res, 'لا يمكن إكمال الطلب مباشرة من مرحلة التعيين. يجب تحرك الفني أو بدء التنفيذ أولاً', 422);
          } else {
            sendError(res, 'انتقال غير صالح لحالة الطلب', 422);
          }
          return;
        }
        if (!booking.assignedTechnicianId && !booking.technician?.id) {
          sendError(res, 'لا يمكن تحرك الفني أو بدء التنفيذ دون وجود فني معين للطلب', 422);
          return;
        }
      } else if (prevStatus === 'on_the_way') {
        if (status !== 'in_progress') {
          if (status === 'completed') {
            sendError(res, 'لا يمكن إكمال الطلب مباشرة من مرحلة الطريق. يجب بدء التنفيذ (قيد التنفيذ) أولاً', 422);
          } else {
            sendError(res, 'انتقال غير صالح لحالة الطلب', 422);
          }
          return;
        }
        if (!booking.assignedTechnicianId && !booking.technician?.id) {
          sendError(res, 'لا يمكن بدء التنفيذ دون وجود فني معين للطلب', 422);
          return;
        }
      } else if (prevStatus === 'in_progress') {
        if (status !== 'completed') {
          sendError(res, 'انتقال غير صالح لحالة الطلب', 422);
          return;
        }
        // Section 8: Mandatory technician requirement before completion
        if (!booking.assignedTechnicianId && !booking.technician?.id) {
          sendError(res, 'لا يمكن إكمال الطلب دون تعيين فني مسؤول عن التنفيذ', 422);
          return;
        }
      }
    }

    (req as any).auditBefore = { status: prevStatus, assignedTechnicianId: booking.assignedTechnicianId };
    (req as any).auditAfter = { status, assignedTechnicianId: booking.assignedTechnicianId };

    let actionAudit = 'update_order_status';
    if (status === 'confirmed') actionAudit = 'order_confirmed';
    else if (status === 'in_progress') actionAudit = 'order_started';
    else if (status === 'completed') actionAudit = 'order_completed';
    else if (status === 'cancelled') actionAudit = 'order_cancelled';
    (req as any).auditAction = actionAudit;

    booking.status = status;
    if (status === 'confirmed') booking.metadata = { ...(booking.metadata || {}), confirmedOnce: true };

    const statusLabelsAr: Record<BookingStatus, string> = {
      pending: 'قيد المراجعة',
      confirmed: 'مؤكد',
      assigned: 'تم تعيين الفني',
      on_the_way: 'الفني في الطريق',
      in_progress: 'قيد التنفيذ',
      completed: 'مكتمل',
      cancelled: 'ملغي',
    };

    const statusLabelsEn: Record<BookingStatus, string> = {
      pending: 'Pending Review',
      confirmed: 'Confirmed',
      assigned: 'Technician Assigned',
      on_the_way: 'Technician on the way',
      in_progress: 'In Progress',
      completed: 'Completed',
      cancelled: 'Cancelled',
    };

    const statusKey = status as BookingStatus;

    const timelineDescAr: Record<BookingStatus, string> = {
      pending: 'تم استلام طلب الحجز وبانتظار المراجعة والتأكيد.',
      confirmed: 'تم تأكيد موعد الحجز وتثبيت الموعد في جدول الزيارات.',
      assigned: 'تم إسناد الطلب للفني المختص وتجهيز المعدات اللازمة.',
      on_the_way: 'انطلقت وحدة الخدمة المتنقلة وهي متجهة إلى الموقع الآن.',
      in_progress: 'بدأ فريق العمل تنفيذ أعمال النظافة والتعقيم بالموقع.',
      completed: 'تم تسليم العمل بالكامل بأعلى معايير الجودة والنظافة.',
      cancelled: 'تم إلغاء طلب الحجز.',
    };

    const timelineDescEn: Record<BookingStatus, string> = {
      pending: 'Booking received and pending review.',
      confirmed: 'Booking confirmed and scheduled.',
      assigned: 'Specialist technician assigned and preparing.',
      on_the_way: 'Mobile service unit en route to your location.',
      in_progress: 'Service execution in progress at location.',
      completed: 'Service completed to the highest standards.',
      cancelled: 'Booking cancelled.',
    };

    appendTimelineEvent(booking, {
      status: statusKey,
      label: statusLabelsAr[statusKey],
      labelEn: statusLabelsEn[statusKey],
      timestamp: new Date().toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }),
      completed: true,
      description: note || timelineDescAr[statusKey] || `تم تحديث حالة الطلب إلى (${statusLabelsAr[statusKey]})`,
      descriptionEn: note || timelineDescEn[statusKey] || `Order status updated to ${statusLabelsEn[statusKey]}`,
      changedBy: req.admin?.name || req.admin?.username || 'admin',
    });

    // Save the state and its completion counters as one transaction.
    const saveStatus = statusKey === 'cancelled'
      ? (save: () => Promise<void>) => withBookingLock(SCHEDULE_LOCK, save)
      : inDatabaseTransaction;
    await saveStatus(async () => {
      // If completed, record completion metadata and update customer totalSpent
      if (statusKey === 'completed') {
        booking.completedAt = new Date();
        booking.completedBy = {
          id: req.admin?._id?.toString() || (req.admin as any)?.id || 'admin',
          name: req.admin?.name || req.admin?.username || 'المسؤول',
          role: req.admin?.role || 'admin',
        };
        (req as any).auditAction = 'complete_order';

        if (booking.customerId) {
          await User.findByIdAndUpdate(booking.customerId, {
            $inc: { totalSpent: booking.finalPrice },
          });
        }

        if (booking.assignedTechnicianId) {
          await Technician.findOneAndUpdate(
            {
              $or: [
                { id: booking.assignedTechnicianId },
                { _id: booking.assignedTechnicianId.match(/^[0-9a-fA-F]{24}$/) ? booking.assignedTechnicianId : null },
              ].filter(Boolean) as any,
            },
            {
              $inc: { completedOrders: 1 },
            }
          );
        }
      } else if (statusKey === 'cancelled') {
        booking.cancelledAt = new Date();
        booking.cancellationSource = 'admin';
        booking.metadata = { ...booking.metadata, statusBeforeCancellation: prevStatus };
        booking.cancellationReason = note || cancellationRequest?.reason || 'إلغاء بواسطة الإدارة';
      }

      if (cancellationRequest?.status === 'pending' && ['cancelled', 'in_progress', 'completed'].includes(statusKey)) {
        booking.metadata = {
          ...booking.metadata,
          cancellationRequest: {
            ...cancellationRequest,
            status: statusKey === 'cancelled' ? 'approved' : 'closed',
            resolvedAt: new Date().toISOString(),
          },
        };
      }
      booking = await booking.save(booking.updatedAt);
    });

    // Automatic Notification Dispatches for Order Status Change
    try {
      const canonicalTitleAr = getCanonicalBookingServiceTitle(booking, 'ar');
      const canonicalTitleEn = getCanonicalBookingServiceTitle(booking, 'en');

      await Notification.create({
        target: 'admin',
        eventId: `order:status:admin:${booking.id}:${statusKey}${statusKey === 'cancelled' ? ':' + booking.cancelledAt.toISOString() : ''}`,
        title: `تحديث حالة الطلب #${booking.id}`,
        titleEn: `Order Status #${booking.id}`,
        message: `تم تغيير حالة طلب العميل ${booking.customerName} لخدمة (${canonicalTitleAr}) إلى (${statusLabelsAr[statusKey]})`,
        messageEn: `Order #${booking.id} (${canonicalTitleEn}) status changed to ${statusLabelsEn[statusKey]}`,
        type: 'order',
        read: false,
        link: `/admin/orders/${booking.id}`,
      });

      if (booking.customerId) {
        const notifContent = getCustomerNotificationContentForStatus(statusKey, booking, note);
        await Notification.create({
          target: 'customer',
          userId: booking.customerId.toString(),
          eventId: `order:status:cust:${booking.id}:${statusKey}${statusKey === 'cancelled' ? ':' + booking.cancelledAt.toISOString() : ''}`,
          title: notifContent.title,
          titleEn: notifContent.titleEn,
          message: notifContent.message,
          messageEn: notifContent.messageEn,
          type: 'order',
          read: false,
          link: `/account/orders/${booking.id}`,
        });
      }
    } catch (notifErr) {
      console.warn('Non-critical: Order status notification dispatch error:', notifErr);
    }

    sendSuccess(res, booking, `تم تحديث حالة الحجز إلى (${statusLabelsAr[statusKey]}) بنجاح`);
  } catch (err: any) {
    sendError(res, err.code === 'P2025' ? 'تم تغيير الحجز بالفعل. حدّث الصفحة وحاول مرة أخرى.' : err.message, err.code === 'P2025' ? 409 : 500, err.code === 'P2025' ? 'BOOKING_CHANGED' : undefined);
  }
}

export async function undoBookingCancellation(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  if (req.admin?.role === 'technician' || req.admin?.userType === 'technician') {
    sendError(res, 'التراجع عن الإلغاء متاح للإدارة فقط', 403);
    return;
  }
  const id = String(req.params.id);
  try {
    const booking = await withBookingLock(SCHEDULE_LOCK, async () => {
      const current = await Booking.findById(id);
      if (!current) throw Object.assign(new Error('الحجز غير موجود'), { statusCode: 404 });
      if (current.status !== 'cancelled' || current.cancellationSource !== 'admin' || !current.cancelledAt ||
          (req.body?.updatedAt && req.body.updatedAt !== current.updatedAt.toISOString())) {
        throw Object.assign(new Error('الحجز تغيّر أو لم يعد قابلًا للتراجع عن الإلغاء'), { statusCode: 409 });
      }
      const events: ITimelineEvent[] = Array.isArray(current.timeline) ? current.timeline : [];
      const lastCancellation = events.map(event => event.status).lastIndexOf('cancelled');
      const previous = current.metadata?.statusBeforeCancellation ??
        (lastCancellation > 0 ? events[lastCancellation - 1].status : undefined);
      if (!['pending', 'confirmed', 'assigned', 'on_the_way', 'in_progress'].includes(previous)) {
        throw Object.assign(new Error('تعذر تحديد حالة الحجز قبل الإلغاء'), { statusCode: 409 });
      }
      const compositeServices = current.serviceSnapshot?.services || current.metadata?.services;
      const interval = getBookingTimeInterval(current);
      await assertSlotAvailability({
        dateStr: current.date,
        timeStr: current.scheduledStart || current.timeSlotStart || current.time,
        serviceId: current.serviceId,
        serviceIds: current.metadata?.serviceIds,
        category: current.category,
        customDuration: interval.endMin - interval.startMin,
        compositeServices,
        excludeBookingId: id,
        technicianId: current.assignedTechnicianId || current.technician?.id,
        vehiclePlate: current.metadata?.vehicleDetails?.plateNumber || current.vehicleDetails?.plateNumber,
        restoringCancellation: true,
      });
      const cancellationEvent = new Date(current.cancelledAt).toISOString();
      const { statusBeforeCancellation, cancelledAt, cancellationReason, cancellationSource, ...metadata } = current.metadata || {};
      if (metadata.cancellationRequest?.status === 'approved') {
        metadata.cancellationRequest = {
          ...metadata.cancellationRequest, status: 'closed', resolvedAt: new Date().toISOString(),
        };
      }
      appendTimelineEvent(current, {
        status: previous, label: 'تم التراجع عن الإلغاء', labelEn: 'Cancellation undone',
        timestamp: new Date().toISOString(), completed: true,
        changedBy: req.admin?.name || 'admin',
      });
      const restored = await prisma.booking.update({
        where: { id, updatedAt: current.updatedAt },
        data: {
          status: previous, metadata, timeline: current.timeline,
          updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
        },
      });
      Object.assign(req, { auditBefore: { status: 'cancelled' }, auditAfter: { status: previous } });
      if (current.customerId) {
        await Notification.create({
          target: 'customer', userId: String(current.customerId), eventId: `order:cancel-undone:${id}:${cancellationEvent}`,
          title: 'تم استرجاع حجزك', titleEn: 'Your booking was restored',
          message: `تم التراجع عن إلغاء الحجز #${id}: ${getCanonicalBookingServiceTitle(current)}`,
          messageEn: `Cancellation undone for booking #${id}: ${getCanonicalBookingServiceTitle(current, 'en')}`,
          type: 'order', read: false, link: `/account/orders/${id}`,
        });
      }
      return restored;
    });
    sendSuccess(res, booking);
  } catch (error: any) {
    sendError(res, error.code === 'P2025' ? 'تغيّر الحجز. حدّث الصفحة وحاول مرة أخرى.' :
      error.message || 'تعذر التراجع عن الإلغاء', error.statusCode || 409, error.code);
  }
}

export async function assignTechnicianToBooking(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { technicianId, expectedStatus } = req.body;

    const isTechUser = req.admin?.userType === 'technician' || req.admin?.role === 'technician';
    if (isTechUser) {
      const perms = req.admin?.granularPermissions || [];
      const canAssign = perms.includes('orders.assign_technician') || perms.includes('orders.change_technician') || perms.includes('orders.edit') || perms.includes('orders.manage') || perms.includes('*');
      if (!canAssign) {
        auditService.log({
          actorId: req.admin?._id?.toString() || 'anonymous',
          actorName: req.admin?.name || req.admin?.username || 'Technician',
          actorRole: 'technician',
          action: 'unauthorized_action_attempt',
          module: 'orders',
          entityType: 'Booking',
          entityId: String(id),
          target: String(id),
          status: 'warning',
          details: 'محاولة غير مصرح بها لتعيين أو تغيير الفني',
          ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Unknown Device',
        });
        sendError(res, 'تم رفض العملية: ليس لديك صلاحية تعيين أو تغيير الفني للطلب (orders.assign_technician)', 403, 'FORBIDDEN_ASSIGN_PERMISSION');
        return;
      }
    }

    const booking = await Booking.findOne({ id });
    if (!booking) {
      sendError(res, 'الحجز غير موجود', 404);
      return;
    }

    if (booking.status === 'completed') {
      sendError(res, 'لا يمكن تعيين فني لطلب مكتمل بالفعل', 422);
      return;
    }
    if (booking.status === 'cancelled') {
      sendError(res, 'لا يمكن تعيين فني لطلب ملغي', 422);
      return;
    }
    if (booking.status === 'pending') {
      sendError(res, 'يجب استلام الطلب أولاً قبل تعيين الفني', 422);
      return;
    }

    if (!technicianId) {
      booking.assignedTechnicianId = null;
      booking.technician = null;
      await booking.save(booking.updatedAt);
      sendSuccess(res, booking, 'تم إلغاء تعيين الفني بنجاح');
      return;
    }

    const tech = await Technician.findOne({ id: technicianId });
    if (!tech) {
      sendError(res, 'الفني غير موجود', 404);
      return;
    }

    // Concurrency Lock per (technicianId, booking.date) to prevent race conditions
    const assignedBooking = await withBookingLock(SCHEDULE_LOCK, async () => {
      // Re-fetch latest booking state inside lock
      const freshBooking = await Booking.findOne({ id });
      if (!freshBooking) {
        throw Object.assign(new Error('الحجز غير موجود'), { statusCode: 404 });
      }
      if (expectedStatus === 'confirmed' && freshBooking.status !== 'confirmed') {
        throw Object.assign(new Error('حالة الطلب اتغيرت. حدّث القائمة وحاول تاني.'), { statusCode: 409, code: 'BOOKING_STATUS_CHANGED' });
      }
      if (freshBooking.status === 'completed' || freshBooking.status === 'cancelled') {
        throw Object.assign(new Error('لا يمكن تعيين فني لطلب مكتمل أو ملغي'), { statusCode: 422 });
      }

      // Authoritative Schedule overlap prevention check:
      const currentInterval = getBookingTimeInterval(freshBooking);
      const cleanDate = String(freshBooking.date || '').split('T')[0].trim();

      // 1. Check other active regular bookings assigned to this technician on the same date (any category) - Authoritative MongoDB
      const conflictingBookings = await Booking.find({
        id: { $ne: freshBooking.id },
        date: cleanDate,
        status: { $nin: ['cancelled', 'CANCELLED'] },
        $or: [
          { assignedTechnicianId: tech.id },
          { 'technician.id': tech.id },
        ],
      });

      for (const conflict of conflictingBookings) {
        const conflictInterval = getBookingTimeInterval(conflict);
        if (isTimeIntervalOverlapping(currentInterval, conflictInterval)) {
          const conflictTime = conflict.time || `${conflict.scheduledStart} – ${conflict.scheduledEnd}`;
          throw Object.assign(new Error(`تعذر إسناد الطلب: الفني (${tech.name}) مرتبط بالفعل بالطلب #${conflict.id} في نفس التوقيت (${conflictTime}). لا يمكن إسناد طلبين لنفس الفني في وقت متداخل.`), { statusCode: 409, code: 'TECHNICIAN_SCHEDULE_OVERLAP' });
        }
      }

      // 2. Check other active subscription visits assigned to this technician on the same date
      const { SubscriptionVisit } = await import('../models/SubscriptionVisit.js');
      const conflictingVisits = await SubscriptionVisit.find({
        date: cleanDate,
        status: { $nin: ['cancelled', 'CANCELLED'] },
        $or: [
          { assignedTechnicianId: tech.id },
          { 'technician.id': tech.id },
        ],
      });

      for (const visit of conflictingVisits) {
        const visitInterval = getBookingTimeInterval(visit);
        if (isTimeIntervalOverlapping(currentInterval, visitInterval)) {
          const visitTime = visit.time || `${visit.scheduledStart} – ${visit.scheduledEnd}`;
          throw Object.assign(new Error(`تعذر إسناد الطلب: الفني (${tech.name}) مرتبط بالفعل بزيارة اشتراك #${visit.id} في نفس التوقيت (${visitTime}). لا يمكن إسناد مهمتين لنفس الفني في وقت متداخل.`), { statusCode: 409, code: 'TECHNICIAN_SCHEDULE_OVERLAP' });
        }
      }

      const prevStatus = freshBooking.status;
      const prevTechId = freshBooking.assignedTechnicianId;
      (req as any).auditBefore = { status: prevStatus, assignedTechnicianId: prevTechId };

      freshBooking.assignedTechnicianId = tech.id;
      freshBooking.technician = {
        id: tech.id,
        name: tech.name,
        phone: tech.phone,
        avatar: tech.avatar,
        rating: tech.rating,
        specialty: tech.specialty,
      };

      // Transition from confirmed to assigned; if already in_progress, remain in_progress
      if (freshBooking.status === 'confirmed') {
        freshBooking.status = 'assigned';
      }

      (req as any).auditAfter = { status: freshBooking.status, assignedTechnicianId: tech.id, technicianName: tech.name };
      (req as any).auditAction = 'assign_technician';

      appendTimelineEvent(freshBooking, {
        status: 'assigned',
        label: `تم تعيين الفني: ${tech.name}`,
        labelEn: `Technician assigned: ${tech.name}`,
        timestamp: new Date().toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }),
        completed: true,
        description: `تم إسناد تنفيذ الطلب إلى الفني المختص (${tech.name})`,
        descriptionEn: `Order assigned to technician (${tech.name})`,
        changedBy: req.admin?.name || 'admin',
      });

      await freshBooking.save(freshBooking.updatedAt);

      // Increment technician assigned counter
      tech.assignedOrders = (tech.assignedOrders || 0) + 1;
      await tech.save();

      // Automatic Notification Dispatches for Technician Assignment
      try {
        await Notification.create({
          target: 'admin',
          eventId: `order:assign:admin:${freshBooking.id}:${tech.id || tech.name}`,
          title: 'إسناد فني لميدان العمل',
          titleEn: 'Technician Assigned',
          message: `تم إسناد الطلب #${freshBooking.id} إلى الفني الكابتن ${tech.name} (${tech.specialty || 'فني ميداني'}).`,
          messageEn: `Order #${freshBooking.id} assigned to technician ${tech.name}.`,
          type: 'technician',
          read: false,
          link: `/admin/orders/${freshBooking.id}`,
        });

        if (freshBooking.customerId) {
          const notifContent = getCustomerNotificationContentForStatus('assigned', {
            id: freshBooking.id,
            customerName: freshBooking.customerName,
            serviceSnapshot: freshBooking.serviceSnapshot,
            date: freshBooking.date,
            time: freshBooking.time,
            assignedTechnicianName: tech.name,
            technician: { name: tech.name },
            address: freshBooking.address,
          });
          await Notification.create({
            target: 'customer',
            userId: freshBooking.customerId.toString(),
            eventId: `order:assign:cust:${freshBooking.id}:${tech.id || tech.name}`,
            title: notifContent.title,
            titleEn: notifContent.titleEn,
            message: notifContent.message,
            messageEn: notifContent.messageEn,
            type: 'order',
            read: false,
            link: `/account/orders/${freshBooking.id}`,
          });
        }
      } catch (notifErr) {
        console.warn('Non-critical: Technician assign notification dispatch error:', notifErr);
      }

      return freshBooking;
    });
    if (assignedBooking) sendSuccess(res, assignedBooking, `تم تعيين الفني (${tech.name}) للحجز بنجاح`);
  } catch (err: any) {
    if (err.code === 'P2025') {
      sendError(res, 'تم تغيير الحجز بالفعل. حدّث الصفحة وحاول مرة أخرى.', 409, 'BOOKING_CHANGED');
    } else {
      sendError(res, err.message, err.statusCode || 500, err.statusCode ? err.code : undefined);
    }
  }
}

export async function updateBookingNotes(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  const id = req.params.id;
  if (typeof id !== 'string') {
    sendError(res, 'رقم الطلب غير صالح', 422, 'INVALID_BOOKING_ID');
    return;
  }
  const notes = req.body?.notes;
  if (typeof notes !== 'string' || notes.length > 2000) {
    sendError(res, 'الملاحظات يجب أن تكون نصاً لا يتجاوز 2000 حرف', 422, 'INVALID_BOOKING_NOTES');
    return;
  }

  try {
    const technician = req.admin?.role === 'technician' || req.admin?.userType === 'technician';
    const result = await prisma.booking.updateMany({
      where: {
        id,
        ...(technician ? { assignedTechnicianId: req.admin?.technicianId || req.admin?._id.toString() } : {}),
      },
      data: { notes: notes.trim() },
    });
    if (!result.count) {
      sendError(res, 'الطلب غير موجود', 404, 'BOOKING_NOT_FOUND');
      return;
    }
    sendSuccess(res, { id, notes: notes.trim() });
  } catch {
    sendError(res, 'تعذر حفظ ملاحظات الطلب', 500, 'BOOKING_NOTES_FAILED');
  }
}

export async function deleteBookingAdmin(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;

    const isTechUser = req.admin?.userType === 'technician' || req.admin?.role === 'technician';
    if (isTechUser) {
      const perms = req.admin?.granularPermissions || [];
      const canDelete = perms.includes('orders.delete') || perms.includes('orders.manage') || perms.includes('*');
      if (!canDelete) {
        auditService.log({
          actorId: req.admin?._id?.toString() || 'anonymous',
          actorName: req.admin?.name || req.admin?.username || 'Technician',
          actorRole: 'technician',
          action: 'unauthorized_action_attempt',
          module: 'orders',
          entityType: 'Booking',
          entityId: String(id),
          target: String(id),
          status: 'critical',
          details: 'محاولة غير مصرح بها لحذف طلب من قِبل فني دون امتلاك orders.delete',
          ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Unknown Device',
        });
        sendError(res, 'تم رفض العملية: ليس لديك صلاحية حذف الطلب (orders.delete)', 403, 'FORBIDDEN_DELETE_PERMISSION');
        return;
      }
    }

    const orderId = await withBookingLock(SCHEDULE_LOCK, async () => {
      const booking = await prisma.booking.findUnique({ where: { id: String(id) } });
      if (!booking) return null;

      const couponUses = await prisma.couponUsage.findMany({ where: { orderId: booking.id } });
      const offerUse = await prisma.offerUsage.findUnique({ where: { orderId: booking.id } });
      for (const use of couponUses) {
        await prisma.couponUsage.delete({ where: { id: use.id } });
        await prisma.coupon.updateMany({
          where: { id: use.couponId, currentUsageCount: { gt: 0 } },
          data: { currentUsageCount: { decrement: 1 } },
        });
      }
      if (offerUse) {
        await prisma.offerUsage.delete({ where: { orderId: booking.id } });
        await prisma.offer.updateMany({
          where: { id: offerUse.offerId, usageCount: { gt: 0 } },
          data: { usageCount: { decrement: 1 } },
        });
      }

      await prisma.booking.delete({ where: { id: booking.id } });
      if (booking.customerId) {
        const customer = await prisma.user.findUnique({ where: { id: booking.customerId } });
        if (customer) {
          await prisma.user.update({
            where: { id: customer.id },
            data: {
              ordersCount: Math.max(0, customer.ordersCount - 1),
              ...(booking.status === 'completed' ? {
                totalSpent: Math.max(0, customer.totalSpent - booking.finalPrice),
              } : {}),
            },
          });
        }
      }

      await AuditLog.create({
        adminId: req.admin?._id?.toString() || 'admin',
        adminName: req.admin?.name || 'Admin',
        adminRole: req.admin?.role || 'owner',
        action: 'delete_order',
        module: 'orders',
        target: booking.id,
        details: `تم حذف الطلب رقم (${booking.id}) نهائياً من سجلات النظام`,
        status: 'critical',
      });
      return booking.id;
    });

    if (!orderId) {
      sendError(res, 'الطلب غير موجود', 404, 'BOOKING_NOT_FOUND');
      return;
    }

    sendSuccess(res, { id: orderId, deleted: true }, 'تم حذف الطلب بنجاح');
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function cancelBookingCustomer(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { reason } = req.body || {};

    const result = await withBookingLock(SCHEDULE_LOCK, async () => {
      const booking = await Booking.findById(id);

      if (!booking) {
        sendError(res, 'الطلب غير موجود', 404, 'BOOKING_NOT_FOUND');
        return null;
      }

      if (!canManageBooking(req, booking)) {
        sendError(res, 'غير مصرح لك بإلغاء هذا الحجز', 403, 'FORBIDDEN_CANCEL');
        return null;
      }

      // Safety checks according to Cleanzo business workflow:
      // 1. Completed bookings cannot be cancelled
      if (booking.status === 'completed') {
        sendError(res, 'لا يمكن إلغاء حجز مكتمل بالفعل', 400, 'CANNOT_CANCEL_COMPLETED');
        return null;
      }
      // 2. Already cancelled bookings
      if (booking.status === 'cancelled') {
        return { booking, alreadyCancelled: true };
      }
      if (booking.metadata?.cancellationRequest?.status === 'pending') {
        return { booking, alreadyCancelled: false };
      }
      // 3. In-progress bookings cannot release or be cancelled blindly while technician is working
      if (booking.status === 'in_progress' || booking.timeline?.some((event: ITimelineEvent) => event.status === 'in_progress')) {
        sendError(res, 'لا يمكن إلغاء الحجز بعد بدء تقديم الخدمة فعلياً', 400, 'CANNOT_CANCEL_IN_PROGRESS');
        return null;
      }

      const subSettings = await getSubscriptionSettings();
      const noticeHours = subSettings.normalBookingCancellationNoticeHours;
      const requestedAt = new Date();
      const { isAllowed } = isNoticeSufficient(
        booking.date,
        booking.scheduledStart || booking.timeSlotStart || booking.time,
        noticeHours,
        requestedAt.getTime()
      );

      if (!isAllowed) {
        sendError(
          res,
          `يجب إرسال طلب إلغاء الحجز قبل الموعد بـ ${noticeHours} ساعة على الأقل. يمكنك التواصل مع الدعم للمساعدة.`,
          400,
          'CANCELLATION_NOTICE_REQUIRED'
        );
        return null;
      }

      const requestId = randomUUID();
      const cancellationRequest = {
        id: requestId,
        status: 'pending',
        requestedAt: requestedAt.toISOString(),
        reason: typeof reason === 'string' ? reason.trim().slice(0, 300) : '',
      };
      booking.metadata = { ...booking.metadata, cancellationRequest };
      await booking.save(booking.updatedAt);
      await Notification.create({
        target: 'admin',
        eventId: `order:cancel-request:${requestId}`,
        title: `طلب إلغاء حجز #${booking.id}`,
        titleEn: `Cancellation requested for #${booking.id}`,
        message: `طلب ${booking.customerName} إلغاء الحجز. الموعد يظل محجوزًا حتى الموافقة.`,
        messageEn: `${booking.customerName} requested cancellation. The appointment remains reserved until approval.`,
        type: 'order',
        read: false,
        link: `/admin/orders/${booking.id}`,
      });
      return { booking, alreadyCancelled: false };
    });
    if (!result) return;
    sendSuccess(res, result.booking, result.alreadyCancelled ? 'الحجز ملغي بالفعل' : 'تم إرسال طلب الإلغاء بانتظار موافقة الإدارة');

  } catch (err: any) {
    sendError(res, err.code === 'P2025' ? 'تم تغيير الحجز بالفعل. حدّث الصفحة وحاول مرة أخرى.' : err.message, err.code === 'P2025' ? 409 : 500, err.code === 'P2025' ? 'BOOKING_CHANGED' : undefined);
  }
}

export async function rescheduleBookingCustomer(req: AuthenticatedRequest, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { newDate, newTime, reason } = req.body || {};

    if (!newDate || !newTime) {
      sendError(res, 'التاريخ الجديد والوقت مطلوبان لإعادة الجدولة', 400, 'MISSING_NEW_TIME');
      return;
    }

    const updatedBooking = await withBookingLock(SCHEDULE_LOCK, async () => {
      const booking = await Booking.findById(id);

      if (!booking) {
        sendError(res, 'الطلب غير موجود', 404, 'BOOKING_NOT_FOUND');
        return;
      }

      const isAdmin = Boolean((req as any).admin);
      if (!isAdmin && !canManageBooking(req, booking)) {
        sendError(res, 'غير مصرح لك بإعادة جدولة هذا الحجز', 403, 'FORBIDDEN_RESCHEDULE');
        return;
      }

      if (!isAdmin && !customerCanEditServices(booking)) {
        sendError(res, 'الطلب أصبح مؤكدًا أو مغلقًا. ارجع للإدارة لتعديل الطلب.', 409, 'BOOKING_EDIT_REQUIRES_ADMIN');
        return;
      }

      if (booking.status === 'completed') {
        sendError(res, 'لا يمكن إعادة جدولة حجز مكتمل بالفعل', 400, 'CANNOT_RESCHEDULE_COMPLETED');
        return;
      }
      if (booking.status === 'cancelled') {
        sendError(res, 'لا يمكن إعادة جدولة حجز ملغي', 400, 'CANNOT_RESCHEDULE_CANCELLED');
        return;
      }
      if (booking.status === 'in_progress') {
        sendError(res, 'لا يمكن تغيير الموعد بعد بدء تقديم الخدمة فعلياً', 400, 'CANNOT_RESCHEDULE_IN_PROGRESS');
        return;
      }

      // 6-hour policy check (Admins can override)
      if (!isAdmin) {
        const subSettings = await getSubscriptionSettings();
        const noticeHours = subSettings.normalBookingRescheduleNoticeHours ?? 6;
        const { isAllowed } = isNoticeSufficient(
          booking.date,
          booking.scheduledStart || booking.timeSlotStart || booking.time,
          noticeHours
        );

        if (!isAllowed) {
          sendError(
            res,
            `لا يمكن إلغاء أو تغيير الحجز قبل الموعد بأقل من ${noticeHours} ساعة. يُرجى التواصل مع الدعم للمساعدة.`,
            400,
            'RESCHEDULE_RESTRICTED_6H'
          );
          return;
        }
      }

      const targetServiceIds: string[] = Array.from(
        new Set([
          booking.serviceId,
          ...((booking.metadata as any)?.serviceIds || []),
          ...((booking.serviceSnapshot as any)?.services?.map((s: any) => s.id) || []),
        ])
      ).filter(Boolean);

      let authoritativeCategory = booking.category || 'general';
      if (booking.serviceId) {
        const s = await Service.findOne({ id: booking.serviceId });
        if (s?.category) {
          authoritativeCategory = await mapCategoryCanonical(s.category);
        }
      }
      const compositeList =
        (Array.isArray((booking.metadata as any)?.services) && (booking.metadata as any).services.length > 0)
          ? (booking.metadata as any).services
          : (Array.isArray((booking.serviceSnapshot as any)?.services) && (booking.serviceSnapshot as any).services.length > 0)
          ? (booking.serviceSnapshot as any).services
          : undefined;

      const vPlate =
        (booking.vehicleDetails as any)?.plateNumber ||
        (booking.metadata as any)?.vehicleDetails?.plateNumber ||
        (booking.metadata as any)?.plateNumber;

      // Authoritative calculation of total required duration
      const previousInterval = getBookingTimeInterval(booking);
      const authoritativeDuration = Math.max(
        booking.totalOccupiedMinutes || 0,
        previousInterval.endMin - previousInterval.startMin,
      );

      // 1. Validate new appointment slot BEFORE releasing old reservation (category-based aware)
      const slotTiming = await assertSlotAvailability({
        dateStr: newDate,
        timeStr: newTime,
        serviceId: booking.serviceId,
        serviceIds: targetServiceIds.length > 0 ? targetServiceIds : [booking.serviceId],
        category: authoritativeCategory,
        customDuration: authoritativeDuration,
        compositeServices: compositeList,
        excludeBookingId: booking.id,
        vehiclePlate: vPlate,
      });

      const previousTime = `${booking.date} (${booking.time})`;
      const newTimeLabel = `${slotTiming.scheduledStart} – ${slotTiming.scheduledEnd}`;

      booking.category = authoritativeCategory;
      booking.date = newDate;
      booking.time = newTimeLabel;
      booking.timeSlotStart = slotTiming.scheduledStart;
      booking.scheduledStart = slotTiming.scheduledStart;
      booking.scheduledEnd = slotTiming.scheduledEnd;
      booking.serviceDurationMinutes = slotTiming.serviceDurationMinutes;
      booking.travelTimeMinutes = slotTiming.travelTimeMinutes;
      booking.totalOccupiedMinutes = slotTiming.totalOccupiedMinutes;
      booking.duration = slotTiming.serviceDurationMinutes;
      booking.rescheduledFrom = previousTime;
      booking.rescheduledAt = new Date();
      booking.metadata = {
        ...(booking.metadata || {}),
        rescheduledAt: new Date(),
      };

      // If a technician was assigned, check if they have a schedule conflict at the new date/time
      if (booking.assignedTechnicianId) {
        const currentInterval = getBookingTimeInterval({
          scheduledStart: slotTiming.scheduledStart,
          scheduledEnd: slotTiming.scheduledEnd,
          totalOccupiedMinutes: booking.totalOccupiedMinutes || booking.duration,
        });

        const techConflict = await Booking.findOne({
          id: { $ne: booking.id },
          date: newDate,
          status: { $nin: ['cancelled', 'CANCELLED'] },
          $or: [
            { assignedTechnicianId: booking.assignedTechnicianId },
            { 'technician.id': booking.assignedTechnicianId },
          ],
        });

        if (techConflict) {
          const conflictInterval = getBookingTimeInterval(techConflict);
          if (isTimeIntervalOverlapping(currentInterval, conflictInterval)) {
            // Unassign technician so operations can assign an available technician
            booking.assignedTechnicianId = null;
            booking.technician = null;
            if (booking.status === 'assigned') {
              booking.status = 'confirmed';
            }
          }
        }
      }

      const actorName = (req as any).admin?.name || req.user?.name || booking.customerName || (isAdmin ? 'Admin' : 'Customer');
      appendTimelineEvent(booking, {
        status: booking.status,
        label: isAdmin ? 'تم تعديل الموعد بواسطة الإدارة' : 'تم تعديل الموعد بواسطة العميل',
        labelEn: isAdmin ? 'Rescheduled by Operations' : 'Rescheduled by Customer',
        timestamp: new Date().toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }),
        completed: true,
        description: reason || `تم تعديل الموعد من (${previousTime}) إلى (${newDate} ${newTimeLabel})`,
        descriptionEn: `Rescheduled from (${previousTime}) to (${newDate} ${newTimeLabel})`,
        changedBy: actorName,
      });

      await booking.save(booking.updatedAt);

      try {
        const canonicalTitleAr = getCanonicalBookingServiceTitle(booking, 'ar');
        const canonicalTitleEn = getCanonicalBookingServiceTitle(booking, 'en');

        await Notification.create({
          target: 'admin',
          eventId: `order:reschedule:admin:${booking.id}:${newDate}:${newTimeLabel}`,
          title: `تعديل موعد حجز #${booking.id}`,
          titleEn: `Booking Rescheduled #${booking.id}`,
          message: `تم تغيير موعد حجز (${canonicalTitleAr}) للطلب #${booking.id} إلى يوم ${newDate} (${newTimeLabel}) بواسطة (${actorName})`,
          messageEn: `Booking #${booking.id} (${canonicalTitleEn}) was rescheduled to ${newDate} (${newTimeLabel}) by ${actorName}`,
          type: 'order',
          read: false,
          link: `/admin/orders/${booking.id}`,
        });

        if (booking.customerId) {
          await Notification.create({
            target: 'customer',
            userId: booking.customerId.toString(),
            eventId: `order:reschedule:cust:${booking.id}:${newDate}:${newTimeLabel}`,
            title: `🗓️ تم تحديث موعد حجزك #${booking.id}`,
            titleEn: `🗓️ Booking #${booking.id} Rescheduled`,
            message: `تم تعديل موعد حجزك لخدمة (${canonicalTitleAr}) للطلب #${booking.id} إلى يوم ${newDate} في تمام ${newTimeLabel}. نتطلع لخدمتك بأفضل جودة!`,
            messageEn: `Your booking #${booking.id} for (${canonicalTitleEn}) has been rescheduled to ${newDate} at ${newTimeLabel}. Looking forward to serving you!`,
            type: 'order',
            read: false,
            link: `/account/orders/${booking.id}`,
          });
        }
      } catch (e) {}

      return booking;
    });
    if (!updatedBooking) return;
    sendSuccess(res, updatedBooking, 'تم إعادة جدولة الحجز بنجاح وتحديث بيانات الطلب');
  } catch (err: any) {
    if (err.code === 'P2025') {
      sendError(res, 'تم تغيير الحجز بالفعل. حدّث الصفحة وحاول مرة أخرى.', 409, 'BOOKING_CHANGED');
      return;
    }
    sendError(res, err.message, err.statusCode || 500, err.code);
  }
}


