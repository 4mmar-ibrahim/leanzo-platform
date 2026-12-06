import { Router } from 'express';
import prisma from '../config/prisma.js';
import { authenticateAdmin, authorize, type AuthenticatedAdminRequest } from '../middleware/adminAuthMiddleware.js';
import { getBookingPushConfig } from '../services/bookingPushService.js';
import { sendError, sendSuccess } from '../utils/responseHandler.js';

export const adminPushRouter = Router();

adminPushRouter.use(authenticateAdmin, authorize('orders', 'view'));
adminPushRouter.use((req: AuthenticatedAdminRequest, res, next) => {
  if (req.admin?.userType === 'technician' || req.admin?.role === 'technician') {
    sendError(res, 'إشعارات الطلبات الجديدة متاحة للإدارة', 403);
    return;
  }
  next();
});

adminPushRouter.get('/config', (_req, res) => {
  const config = getBookingPushConfig();
  sendSuccess(res, { publicKey: config?.publicKey ?? null });
});

function isChromeEndpoint(endpoint: unknown): endpoint is string {
  return typeof endpoint === 'string' && endpoint.length <= 2048 &&
    /^https:\/\/fcm\.googleapis\.com\/fcm\/send\/[A-Za-z\d:_-]+$/.test(endpoint);
}

adminPushRouter.post('/device/status', async (req: AuthenticatedAdminRequest, res) => {
  const endpoint = req.body?.endpoint;
  if (!isChromeEndpoint(endpoint)) {
    sendSuccess(res, { enabled: false });
    return;
  }
  try {
    const device = await prisma.adminPushDevice.findUnique({ where: { endpoint }, select: { adminId: true } });
    sendSuccess(res, { enabled: device?.adminId === req.admin!._id.toString() });
  } catch {
    sendError(res, 'تعذر التحقق من اشتراك الإشعارات', 500);
  }
});

adminPushRouter.put('/device', async (req: AuthenticatedAdminRequest, res) => {
  const { endpoint, keys } = req.body ?? {};
  if (!getBookingPushConfig()) {
    sendError(res, 'إشعارات الموبايل غير مفعلة على السيرفر', 503);
    return;
  }
  if (!isChromeEndpoint(endpoint) ||
      typeof keys?.p256dh !== 'string' || !/^[\w-]{87}$/.test(keys.p256dh) ||
      typeof keys?.auth !== 'string' || !/^[\w-]{22}$/.test(keys.auth)) {
    sendError(res, 'تعذر تسجيل إشعارات هذا المتصفح. استخدم Chrome على أندرويد.', 422);
    return;
  }
  try {
    const adminId = req.admin!._id.toString();
    const { p256dh, auth } = keys;
    await prisma.$transaction(async tx => {
      await tx.adminPushDelivery.deleteMany({ where: { endpoint, device: { adminId: { not: adminId } } } });
      await tx.adminPushDevice.upsert({
        where: { endpoint },
        create: { endpoint, adminId, p256dh, auth },
        update: { adminId, p256dh, auth },
      });
    });
    sendSuccess(res, { enabled: true });
  } catch {
    sendError(res, 'تعذر حفظ اشتراك الإشعارات', 500);
  }
});

adminPushRouter.delete('/device', async (req: AuthenticatedAdminRequest, res) => {
  const endpoint = req.body?.endpoint;
  if (!isChromeEndpoint(endpoint)) {
    sendError(res, 'اشتراك الإشعارات غير صالح', 422);
    return;
  }

  try {
    await prisma.adminPushDevice.deleteMany({ where: { endpoint, adminId: req.admin!._id.toString() } });
    sendSuccess(res, { enabled: false });
  } catch {
    sendError(res, 'تعذر إيقاف إشعارات الجهاز', 500);
  }
});
