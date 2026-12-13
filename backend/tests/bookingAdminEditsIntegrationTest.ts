import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import prisma from '../src/config/prisma.js';
import {
  editBookingServices, getCustomerBookings, undoBookingCancellation, updateBookingStatus,
} from '../src/controllers/bookingController.js';

async function run() {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert(['127.0.0.1', 'localhost'].includes(db.hostname) &&
    db.searchParams.get('schema') === 'order_edit_test', 'Use a fresh isolated local order_edit_test schema.');

  const customer = await prisma.user.create({ data: {
    name: 'عميل الاختبار', phone: '01000000001', password: 'fixture',
  } });
  await prisma.systemSettings.create({ data: { booking: {
    workingHoursStart: '09:00', workingHoursEnd: '20:00', workingDays: [0, 1, 2, 3, 4, 5, 6],
    sameDayBooking: true, advanceBookingDays: 30,
  } } });
  const original = { id: 'order-test-wash', category: 'car', title: 'غسيل', titleEn: 'Wash', image: '', price: 100, duration: 30,
    serviceDurationMinutes: 30, travelTimeMinutes: 0, totalOccupiedMinutes: 30 };
  const replacement = { ...original, id: 'order-test-detail', title: 'عناية', titleEn: 'Detail', price: 200, duration: 45,
    serviceDurationMinutes: 45, totalOccupiedMinutes: 45 };
  await prisma.service.createMany({ data: [original, replacement] });
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + 2 * 86400000));
  const seed = {
    id: 'order-test-original', customerId: customer.id, customerName: customer.name, customerPhone: customer.phone,
    serviceId: original.id, serviceSnapshot: original, date, category: 'car', time: '13:00 – 13:30',
    timeSlotStart: '13:00', scheduledStart: '13:00', scheduledEnd: '13:30', duration: 30,
    serviceDurationMinutes: 30, travelTimeMinutes: 0, totalOccupiedMinutes: 30,
    address: { label: 'المنزل', governorate: 'المنيا', city: 'المنيا الجديدة', area: 'الشارع القديم' },
    basePrice: 100, finalPrice: 100, status: 'confirmed', metadata: { confirmedOnce: true },
  };
  const initial = await prisma.booking.create({ data: seed });

  async function call<T extends Request>(handler: (req: T, res: Response) => Promise<unknown>, body: object, expected: number, asAdmin = true) {
    const req = {
      params: { id: seed.id }, body, get: () => undefined,
      ...(asAdmin ? { admin: { _id: 'test-owner', role: 'owner' } } : { user: { _id: customer.id } }),
    } as unknown as T;
    let status = 200;
    let result: any;
    const res = {
      status(value: number) { status = value; return this; },
      json(payload: unknown) { result = payload; return this; },
    } as unknown as Response;
    await handler(req, res);
    assert.equal(status, expected, `${handler.name}: ${result?.message || ''}`);
    return result?.data;
  }

  const details = { customerName: 'اسم جديد', customerPhone: '01200000001', address: { area: 'الشارع الجديد', building: '12' } };
  await call(editBookingServices, { adjustmentOnly: true, orderDetails: details }, 403, false);
  await call(editBookingServices, { adjustmentOnly: true, orderDetails: { customerName: 'name123' } }, 422);
  const detailsOnly = await call(editBookingServices, {
    updatedAt: initial.updatedAt.toISOString(), adjustmentOnly: true, orderDetails: details,
  }, 200);
  assert.equal(detailsOnly.finalPrice, 100);
  assert.equal(detailsOnly.scheduledEnd, '13:30');
  assert.equal(detailsOnly.customerPhone, details.customerPhone);
  assert.equal(detailsOnly.address.area, details.address.area);
  await call(editBookingServices, { updatedAt: initial.updatedAt.toISOString(), adjustmentOnly: true, orderDetails: details }, 409);

  const services = [{ serviceId: replacement.id }];
  await call(editBookingServices, { services }, 409, false);
  const preview = await call(editBookingServices, { services, preview: true }, 200);
  assert.equal(preview.finalPrice, 200);
  assert.equal(preview.scheduledEnd, '13:45');
  const edited = await call(editBookingServices, { services }, 200);
  assert.equal(edited.serviceId, replacement.id);
  assert.equal(edited.address.area, details.address.area);
  assert(edited.metadata.editedByAdminAt);

  const cancelled = await call(updateBookingStatus, { status: 'cancelled' }, 200);
  assert.equal(cancelled.metadata.statusBeforeCancellation, 'confirmed');
  assert.equal((await call(getCustomerBookings, {}, 200, false))[0].status, 'cancelled');
  await prisma.booking.create({ data: { ...seed, id: 'order-test-conflict', customerId: null } });
  await call(undoBookingCancellation, { updatedAt: cancelled.updatedAt.toISOString() }, 409);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: seed.id } })).status, 'cancelled');
  await prisma.booking.delete({ where: { id: 'order-test-conflict' } });
  await call(undoBookingCancellation, { updatedAt: cancelled.updatedAt.toISOString() }, 200);
  const [restored] = await call(getCustomerBookings, {}, 200, false);
  assert.equal(restored.status, 'confirmed');
  assert.equal(restored.serviceId, replacement.id);
  assert.equal(restored.customerPhone, details.customerPhone);
  assert.equal(restored.address.area, details.address.area);
  assert.equal(restored.scheduledEnd, '13:45');
  assert.equal(restored.metadata.cancellationSource, undefined);
  assert.equal(await prisma.notification.count({ where: { target: 'customer', userId: customer.id } }), 4);
  await call(undoBookingCancellation, {}, 409);
  assert.equal(await prisma.notification.count({ where: { target: 'customer', userId: customer.id } }), 4);
  console.log('Booking edits, customer sync and cancellation undo passed.');
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
