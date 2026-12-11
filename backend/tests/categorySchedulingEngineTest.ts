import { randomUUID } from 'node:crypto';
import prisma from '../src/config/prisma.js';
import { generateAdminToken, generateCustomerToken } from '../src/utils/jwt.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { app } from '../src/app.js';
import http from 'http';
import { Booking } from '../src/models/Booking.js';
import { Service } from '../src/models/Service.js';
import { ServiceAddon } from '../src/models/ServiceAddon.js';
import { SystemSettings } from '../src/models/SystemSettings.js';
import {
  getAvailableSlots,
  assertSlotAvailability,
  withBookingLock,
  SCHEDULE_LOCK,
  timeStringToMinutes,
  minutesToDisplayTime,
} from '../src/services/availabilityService.js';

let server: http.Server;
let baseUrl: string;

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    throw new Error(`Assertion Failed: ${message}`);
  }
  console.log(`  ✓ ${message}`);
}

async function runCategorySchedulingEngineTests() {
  console.log('\n===============================================================');
  console.log('🧪 CLEANZO CATEGORY-BASED SCHEDULING ENGINE VERIFICATION SUITE');
  console.log('===============================================================\n');

  await connectDB();

  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, () => {
      const addr: any = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const futureWednesday = new Date();
  futureWednesday.setUTCDate(futureWednesday.getUTCDate() + 7 + (3 - futureWednesday.getUTCDay() + 7) % 7);
  const testDate = futureWednesday.toISOString().slice(0, 10);

  // Ensure testDate is not in holidays or blockedDates in settings
  const settingsDoc = await SystemSettings.findOne({ key: 'global_settings' });
  if (settingsDoc?.booking) {
    const bookingConf = settingsDoc.booking as any;
    const cleanHolidays = Array.isArray(bookingConf.holidays)
      ? bookingConf.holidays.filter((h: any) => h.date !== testDate)
      : [];
    const cleanBlocked = Array.isArray(bookingConf.blockedDates)
      ? bookingConf.blockedDates.filter((d: string) => d !== testDate)
      : [];
    await SystemSettings.updateOne(
      { key: 'global_settings' },
      {
        $set: {
          'booking.holidays': cleanHolidays,
          'booking.blockedDates': cleanBlocked,
        },
      }
    );
  }

  // Cleanup any test remnants on this testDate
  await Booking.deleteMany({ date: testDate });

  // Ensure test services exist in DB
  let carWash = await Service.findOne({ id: 'test-car-wash' });
  if (!carWash) {
    carWash = await Service.create({
      id: 'test-car-wash',
      title: 'غسيل سيارات تجريبي (A)',
      titleEn: 'Test Car Wash (A)',
      category: 'car',
      price: 150,
      duration: 60,
      serviceDurationMinutes: 60,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 60,
      available: true,
      active: true,
      image: '/test.png',
    });
  }

  let tireWash = await Service.findOne({ id: 'test-tire-wash' });
  if (!tireWash) {
    tireWash = await Service.create({
      id: 'test-tire-wash',
      title: 'غسيل كاوتش تجريبي (B)',
      titleEn: 'Test Tire Wash (B)',
      category: 'car',
      price: 80,
      duration: 30,
      serviceDurationMinutes: 30,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 30,
      available: true,
      active: true,
      image: '/test.png',
    });
  }

  let carPolish = await Service.findOne({ id: 'test-car-polish' });
  if (!carPolish) {
    carPolish = await Service.create({
      id: 'test-car-polish',
      title: 'تلميع سيارات تجريبي (C)',
      titleEn: 'Test Car Polish (C)',
      category: 'car',
      price: 200,
      duration: 45,
      serviceDurationMinutes: 45,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 45,
      available: true,
      active: true,
      image: '/test.png',
    });
  }

  let carDetail = await Service.findOne({ id: 'test-car-detail' });
  if (!carDetail) {
    carDetail = await Service.create({
      id: 'test-car-detail',
      title: 'تنظيف داخلي تجريبي (D)',
      titleEn: 'Test Car Detailing (D)',
      category: 'car',
      price: 220,
      duration: 60,
      serviceDurationMinutes: 60,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 60,
      available: true,
      active: true,
      image: '/test.png',
    });
  }

  let homeClean = await Service.findOne({ id: 'test-home-clean' });
  if (!homeClean) {
    homeClean = await Service.create({
      id: 'test-home-clean',
      title: 'تنظيف منزلي تجريبي',
      titleEn: 'Test Home Cleaning',
      category: 'home',
      price: 250,
      duration: 60,
      serviceDurationMinutes: 60,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 60,
      available: true,
      active: true,
      image: '/test.png',
    });
  }

  // Ensure test addons
  let addon10 = await ServiceAddon.findOne({ id: 'test-addon-10' });
  if (!addon10) {
    addon10 = await ServiceAddon.create({
      id: 'test-addon-10',
      serviceId: 'test-car-wash',
      name: 'إضافة 10 دقائق',
      price: 30,
      durationMinutes: 10,
      active: true,
    });
  }

  let addon15 = await ServiceAddon.findOne({ id: 'test-addon-15' });
  if (!addon15) {
    addon15 = await ServiceAddon.create({
      id: 'test-addon-15',
      serviceId: 'test-car-wash',
      name: 'إضافة 15 دقيقة',
      price: 45,
      durationMinutes: 15,
      active: true,
    });
  }

  try {
    // =============================================================
    // TEST 1: Book Service A in Cars 09:00 - 10:00.
    // Verify services B, C, D in Cars do NOT accept any overlapping booking
    // =============================================================
    console.log('\n--- TEST 1: Service A booked 09:00-10:00 -> Services B, C, D in Cars are blocked ---');

    const bookingA = await Booking.create({
      id: `TEST-CLN-A1-${Date.now()}`,
      customerName: 'أحمد اختبار',
      customerPhone: '01012345678',
      serviceId: carWash.id,
      serviceSnapshot: { id: carWash.id, title: carWash.title, category: 'car', price: 150, duration: 60 },
      category: 'car',
      date: testDate,
      time: '09:00 – 10:00',
      timeSlotStart: '09:00',
      scheduledStart: '09:00',
      scheduledEnd: '10:00',
      duration: 60,
      serviceDurationMinutes: 60,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 60,
      address: { governorate: 'القاهرة', city: 'مدينة نصر', area: 'عباس العقاد' },
      basePrice: 150,
      finalPrice: 150,
      status: 'confirmed',
    });

    // Check available slots for Service B (tire wash - 30m)
    const slotsB = await getAvailableSlots(testDate, tireWash.id, 30, [tireWash.id], undefined, 'car');
    assert(!slotsB.slots.some((s) => s.start === '09:00' || s.start === '09:15' || s.start === '09:30' || s.start === '09:45'),
      'Service B (Tire Wash): No slots offered between 09:00 and 10:00');

    // Check available slots for Service C (car polish - 45m)
    const slotsC = await getAvailableSlots(testDate, carPolish.id, 45, [carPolish.id], undefined, 'car');
    assert(!slotsC.slots.some((s) => s.start === '09:00' || s.start === '09:15' || s.start === '09:30'),
      'Service C (Car Polish): No slots offered between 09:00 and 10:00');

    // Check available slots for Service D (car detailing - 60m)
    const slotsD = await getAvailableSlots(testDate, carDetail.id, 60, [carDetail.id], undefined, 'car');
    assert(!slotsD.slots.some((s) => s.start === '09:00' || s.start === '09:15' || s.start === '09:30'),
      'Service D (Car Detailing): No slots offered between 09:00 and 10:00');

    // =============================================================
    // TEST 2: Complete Category Independence (Home Cleaning)
    // Home Cleaning at 09:00 - 10:00 MUST BE 100% AVAILABLE
    // =============================================================
    console.log('\n--- TEST 2: Category Independence (Home category unaffected) ---');

    const homeSlots = await getAvailableSlots(testDate, homeClean.id, 60, [homeClean.id], undefined, 'home');
    const homeSlot0900 = homeSlots.slots.find((s) => s.start === '09:00');
    assert(homeSlot0900 !== undefined && homeSlot0900.available === true,
      'Home Cleaning at 09:00 is AVAILABLE despite Car Wash being booked 09:00-10:00');

    const homeAssert = await assertSlotAvailability({
      dateStr: testDate,
      timeStr: '09:00',
      serviceId: homeClean.id,
      category: 'home',
      customDuration: 60,
    });
    assert(homeAssert.scheduledStart === '09:00' && homeAssert.scheduledEnd === '10:00',
      'Home Cleaning at 09:00 asserts valid on backend without conflict');

    // =============================================================
    // TEST 3: Overlapping booking (09:30 - 10:30) in Cars must be rejected
    // =============================================================
    console.log('\n--- TEST 3: Attempt overlapping booking (09:30 - 10:30) in Cars -> Rejected ---');

    let conflictThrownTest3 = false;
    try {
      await assertSlotAvailability({
        dateStr: testDate,
        timeStr: '09:30',
        serviceId: carPolish.id, // Service C
        category: 'car',
        customDuration: 60,
      });
    } catch (e: any) {
      conflictThrownTest3 = true;
      assert(e.statusCode === 409 || e.code === 'SLOT_UNAVAILABLE',
        'Backend strictly rejects 09:30 - 10:30 with 409 SLOT_UNAVAILABLE');
    }
    assert(conflictThrownTest3, 'Overlap 09:30 - 10:30 in car category successfully blocked');

    // =============================================================
    // TEST 4: Booking starting right at 10:00 in Cars MUST be allowed
    // =============================================================
    console.log('\n--- TEST 4: Booking starting at 10:00 in Cars -> Allowed ---');

    const slot1000Assert = await assertSlotAvailability({
      dateStr: testDate,
      timeStr: '10:00',
      serviceId: tireWash.id, // Service B (30m)
      category: 'car',
      customDuration: 30,
    });
    assert(slot1000Assert.scheduledStart === '10:00' && slot1000Assert.scheduledEnd === '10:30',
      'Booking starting right at 10:00 is allowed and valid (boundary awareness)');

    const bookingB = await Booking.create({
      id: `TEST-CLN-B1-${Date.now()}`,
      customerName: 'محمود اختبار',
      customerPhone: '01099998888',
      serviceId: tireWash.id,
      serviceSnapshot: { id: tireWash.id, title: tireWash.title, category: 'car', price: 80, duration: 30 },
      category: 'car',
      date: testDate,
      time: '10:00 – 10:30',
      timeSlotStart: '10:00',
      scheduledStart: '10:00',
      scheduledEnd: '10:30',
      duration: 30,
      serviceDurationMinutes: 30,
      travelTimeMinutes: 0,
      totalOccupiedMinutes: 30,
      address: { governorate: 'القاهرة', city: 'مدينة نصر', area: 'عباس العقاد' },
      basePrice: 80,
      finalPrice: 80,
      status: 'confirmed',
    });
    assert(Boolean(bookingB.id), 'Service B confirmed at 10:00 without collision');

    // =============================================================
    // TEST 5: Cancel Booking A (09:00 - 10:00) -> Slot returns to available
    // =============================================================
    console.log('\n--- TEST 5: Cancel Booking A -> Slot 09:00 returns to available in Cars ---');

    bookingA.status = 'cancelled';
    await bookingA.save();

    const slotsAfterCancel = await getAvailableSlots(testDate, carWash.id, 60, [carWash.id], undefined, 'car');
    const slot0900Available = slotsAfterCancel.slots.find((s) => s.start === '09:00');
    assert(slot0900Available !== undefined && slot0900Available.available === true,
      'Slot 09:00 is immediately returned to available across all services in Cars');

    // Restore bookingA status to test concurrency
    bookingA.status = 'confirmed';
    await bookingA.save();

    // =============================================================
    // TEST 6: Concurrent Booking Requests (Atomicity & Concurrency Safety)
    // Two simultaneous requests attempting to book the same slot
    // =============================================================
    console.log('\n--- TEST 6: Concurrent requests for same slot in Cars -> Exactly ONE succeeds ---');

    const lockKey = SCHEDULE_LOCK;
    let attempt1Success = false;
    let attempt2Success = false;

    const task1 = withBookingLock(lockKey, async () => {
      try {
        await assertSlotAvailability({
          dateStr: testDate,
          timeStr: '11:00',
          serviceId: carWash.id,
          category: 'car',
          customDuration: 60,
        });
        await Booking.create({
          id: `TEST-CONC-1-${Date.now()}`,
          customerName: 'عميل 1',
          customerPhone: '01011112222',
          serviceId: carWash.id,
          serviceSnapshot: { id: carWash.id, title: carWash.title, category: 'car', price: 150, duration: 60 },
          category: 'car',
          date: testDate,
          time: '11:00 – 12:00',
          timeSlotStart: '11:00',
          scheduledStart: '11:00',
          scheduledEnd: '12:00',
          duration: 60,
          serviceDurationMinutes: 60,
          travelTimeMinutes: 0,
          totalOccupiedMinutes: 60,
          address: { governorate: 'القاهرة', city: 'مدينة نصر', area: 'عباس العقاد' },
          basePrice: 150,
          finalPrice: 150,
          status: 'confirmed',
        });
        attempt1Success = true;
      } catch {
        attempt1Success = false;
      }
    });

    const task2 = withBookingLock(lockKey, async () => {
      try {
        await assertSlotAvailability({
          dateStr: testDate,
          timeStr: '11:30', // Overlaps with 11:00 - 12:00!
          serviceId: carPolish.id,
          category: 'car',
          customDuration: 45,
        });
        await Booking.create({
          id: `TEST-CONC-2-${Date.now()}`,
          customerName: 'عميل 2',
          customerPhone: '01033334444',
          serviceId: carPolish.id,
          serviceSnapshot: { id: carPolish.id, title: carPolish.title, category: 'car', price: 200, duration: 45 },
          category: 'car',
          date: testDate,
          time: '11:30 – 12:15',
          timeSlotStart: '11:30',
          scheduledStart: '11:30',
          scheduledEnd: '12:15',
          duration: 45,
          serviceDurationMinutes: 45,
          travelTimeMinutes: 0,
          totalOccupiedMinutes: 45,
          address: { governorate: 'القاهرة', city: 'مدينة نصر', area: 'عباس العقاد' },
          basePrice: 200,
          finalPrice: 200,
          status: 'confirmed',
        });
        attempt2Success = true;
      } catch {
        attempt2Success = false;
      }
    });

    await Promise.all([task1, task2]);

    assert(attempt1Success !== attempt2Success,
      'Exactly ONE of two concurrent overlapping bookings succeeded, the other was rejected');

    // =============================================================
    // TEST 7: Direct HTTP API calls consistency
    // =============================================================
    console.log('\n--- TEST 7: Direct HTTP API requests consistency ---');

    const apiRes = await fetch(`${baseUrl}/api/availability?date=${testDate}&category=car&duration=60`);
    assert(apiRes.status === 200, 'GET /api/availability returns 200 OK');
    const apiData: any = await apiRes.json();
    const carSlotsApi = apiData.data?.slots || [];
    assert(!carSlotsApi.some((s: any) => s.start === '09:00'),
      'Direct API: Confirmed booking 09:00 is completely excluded from available slots list');

    // =============================================================
    // TEST 8: Dynamic Addons Duration & Reschedule Validation
    // =============================================================
    console.log('\n--- TEST 8: Dynamic Addons Duration & Reschedule ---');

    // Base 45 min + 15 min addon = 60 min
    const dynamicTiming = await assertSlotAvailability({
      dateStr: testDate,
      timeStr: '14:00',
      serviceId: carWash.id,
      category: 'car',
      customDuration: 60, // 45 base + 15 addon
    });
    assert(dynamicTiming.totalOccupiedMinutes === 60,
      'Slot validation returns the full occupied time for persistence and rescheduling');
    assert(dynamicTiming.scheduledStart === '14:00' && dynamicTiming.scheduledEnd === '15:00',
      'Dynamic Addons: 45m service + 15m addon locks entire 60m interval (14:00 - 15:00)');

    // Without addon: 45m
    const baseTiming = await assertSlotAvailability({
      dateStr: testDate,
      timeStr: '14:00',
      serviceId: carWash.id,
      category: 'car',
      customDuration: 45,
    });
    assert(baseTiming.scheduledStart === '14:00' && baseTiming.scheduledEnd === '14:45',
      'Without addon: locks 45m interval (14:00 - 14:45)');

    // Exercise the public and admin HTTP entry points on the same calendar.
    const testLocation = await prisma.locationGovernorate.upsert({
      where: { id: 'scheduling-test' },
      update: {},
      create: {
        id: 'scheduling-test', name: 'محافظة تجريبية', nameEn: 'Test governorate', active: true,
        cities: [{ id: 'scheduling-city', name: 'مدينة تجريبية', active: true }],
      },
    });
    const testAdmin = await prisma.adminUser.upsert({
      where: { username: 'scheduling-test-admin' },
      update: {},
      create: {
        username: 'scheduling-test-admin', name: 'Scheduling test', email: 'test@example.invalid',
        password: randomUUID(), role: 'owner',
      },
    });
    const adminToken = generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role });
    const request = async (path: string, body?: object, headers: Record<string, string> = {}, method = body ? 'POST' : 'GET') => {
      const response = await fetch(`${baseUrl}/api/bookings${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, json: await response.json() as any };
    };
    const bookingPayload = {
      createdVia: 'admin', metadata: { createdVia: 'admin' },
      serviceId: carWash.id, category: 'car', date: testDate, time: '15:00',
      guestName: 'عميل اختبار الحجز', guestPhone: '01012345678', saveAddress: false,
      address: { governorateId: testLocation.id, cityId: 'scheduling-city', area: 'منطقة تجريبية' },
    };
    const idempotency = { 'Idempotency-Key': randomUUID() };
    const stalePrice = await request('', { ...bookingPayload, reviewedPrice: 0 });
    assert(stalePrice.status === 409 && stalePrice.json.code === 'BOOKING_PRICE_CHANGED' &&
      stalePrice.json.errors.finalPrice > 0, 'A stale displayed price must be reviewed before the booking is created');
    const reviewedBooking = { ...bookingPayload, reviewedPrice: stalePrice.json.errors.finalPrice };
    const [first, retry] = await Promise.all([
      request('', reviewedBooking, idempotency),
      request('', reviewedBooking, idempotency),
    ]);
    assert([first.status, retry.status].sort().join(',') === '200,201', 'Concurrent HTTP retry returns one creation and one replay');
    assert(first.json.data.id === retry.json.data.id, 'Retries return the same persisted booking');
    const guestBooking = first.json.data;
    assert(guestBooking.metadata.createdVia === 'customer', 'Customer-supplied admin booking origin is ignored');
    const guestHeaders = { 'X-Booking-Access': guestBooking.bookingAccess };
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };
    const adminConflict = await request('/admin/create', { ...bookingPayload, serviceId: tireWash.id }, adminHeaders);
    assert(adminConflict.status === 409, 'Admin and guest bookings share the same schedule');
    const regressionDay = new Date(futureWednesday);
    regressionDay.setUTCDate(regressionDay.getUTCDate() + 7);
    const regressionDate = regressionDay.toISOString().slice(0, 10);
    const bookingIds: string[] = [];
    const settingsRequest = async (path: string, booking?: object) => {
      const response = await fetch(`${baseUrl}/api/settings/${path}`, {
        method: booking ? 'PUT' : 'GET',
        headers: { 'Content-Type': 'application/json', ...adminHeaders },
        body: booking ? JSON.stringify({ booking }) : undefined,
      });
      return { status: response.status, json: await response.json() as any };
    };
    const originalBreak = (await settingsRequest('admin')).json.data.booking ?? {};
    const customer = await prisma.user.create({
      data: { name: 'عميل حجز إداري', phone: '01544445556', password: randomUUID() },
    });
    try {
      const createForCustomer = async (time: string, addressId?: string) => {
        const result = await request('/admin/create', {
          ...bookingPayload, date: regressionDate, serviceId: carPolish.id,
          time, customerId: customer.id, guestName: customer.name, guestPhone: customer.phone,
          saveAddress: true, address: { ...bookingPayload.address, addressId },
        }, adminHeaders);
        if (result.status === 201) bookingIds.push(result.json.data.id);
        return result;
      };
      const previous = await createForCustomer('12:00');
      assert(previous.status === 201 && previous.json.data.scheduledEnd === '12:45',
        'Admin books a 45-minute service ending at 12:45 for a customer');
      const addressUrl = `${baseUrl}/api/addresses/admin/customers/${customer.id}`;
      const savedAddressesResponse = await fetch(addressUrl, { headers: adminHeaders });
      const saved = (await savedAddressesResponse.json() as any).data?.[0];
      assert(savedAddressesResponse.ok && saved?.customerId === customer.id && saved.isDefault,
        'The first admin booking saves a reusable default address for the customer');
      assert((await fetch(addressUrl)).status === 401, 'The admin address list requires admin authentication');
      assert((await createForCustomer('12:44')).status === 409, 'Admin cannot overlap a booking by one minute');
      const adjacent = await createForCustomer('12:45 – 13:30', saved.id);
      assert(adjacent.status === 201 && adjacent.json.data.scheduledEnd === '13:30',
        'Admin can book 12:45–13:30 exactly at the previous booking end');
      assert(adjacent.json.data.address.addressId === saved.id &&
        await prisma.customerAddress.count({ where: { customerId: customer.id } }) === 1,
        'The following booking reuses the saved address without duplicating it');
      const edited = await fetch(`${addressUrl}/${saved.id}`, {
        method: 'PATCH',
        headers: { ...adminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ landmark: 'علامة مميزة جديدة' }),
      });
      assert(edited.ok && (await edited.json() as any).data.landmark === 'علامة مميزة جديدة',
        'Admin can edit a saved address from the same customer address book');
      const added = await fetch(addressUrl, {
        method: 'POST',
        headers: { ...adminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...bookingPayload.address, area: 'شارع اختبار آخر' }),
      });
      assert(added.status === 201 && await prisma.customerAddress.count({ where: { customerId: customer.id } }) === 2,
        'Admin can add an alternative address while keeping the first address');
      const secondCustomer = await prisma.user.create({
        data: { name: 'عميل اختبار آخر', phone: '01244445556', password: randomUUID() },
      });
      try {
        const secondAddressUrl = `${baseUrl}/api/addresses/admin/customers/${secondCustomer.id}`;
        const listAddresses = async (url: string) => {
          const response = await fetch(url, { headers: adminHeaders });
          assert(response.ok, 'Admin can load the selected customer address book');
          return (await response.json() as any).data;
        };
        assert((await listAddresses(secondAddressUrl)).length === 0,
          'A new customer starts without any of the previous customer addresses');
        const anotherAddress = await fetch(secondAddressUrl, {
          method: 'POST',
          headers: { ...adminHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...bookingPayload.address, area: 'عنوان العميل الثاني' }),
        });
        assert(anotherAddress.status === 201, 'Admin can save the second customer address');
        const secondAddresses = await listAddresses(secondAddressUrl);
        const firstAddresses = await listAddresses(addressUrl);
        assert(secondAddresses.length === 1 && secondAddresses[0].customerId === secondCustomer.id &&
          firstAddresses.length === 2 && firstAddresses.every((address: any) => address.customerId === customer.id),
          'Switching customers keeps both address books independent');
      } finally {
        await prisma.customerAddress.deleteMany({ where: { customerId: secondCustomer.id } });
        await prisma.user.delete({ where: { id: secondCustomer.id } });
      }

      const invoicePath = `/admin/${previous.json.data.id}/services`;
      const editInvoice = (data: object) => request(invoicePath, data, adminHeaders, 'PATCH');
      const newAdjustment = { addition: 25.5, discount: 10.25, reason: 'اختبار تعديل الفاتورة' };
      const expected = Math.round((previous.json.data.finalPrice + 15.25) * 100) / 100;
      const quote = await editInvoice({ adjustmentOnly: true, invoiceAdjustment: newAdjustment, preview: true });
      assert(quote.status === 200 && quote.json.data.finalPrice === expected,
        'Invoice preview applies additions and deductions in exact cents');
      assert((await editInvoice({ adjustmentOnly: true, invoiceAdjustment: { ...newAdjustment, discount: 999999 } })).status === 422,
        'The server rejects a negative invoice total');
      assert((await editInvoice({ adjustmentOnly: true, invoiceAdjustment: { ...newAdjustment, reason: '' } })).status === 422,
        'An invoice adjustment requires an audit reason');
      const editedInvoice = await editInvoice({ adjustmentOnly: true, invoiceAdjustment: newAdjustment, updatedAt: previous.json.data.updatedAt });
      assert(editedInvoice.status === 200 && editedInvoice.json.data.finalPrice === expected &&
        editedInvoice.json.data.scheduledEnd === previous.json.data.scheduledEnd,
        'Saving an invoice adjustment changes the total and retains the appointment');
      assert((await editInvoice({ adjustmentOnly: true, invoiceAdjustment: newAdjustment, updatedAt: previous.json.data.updatedAt })).status === 409,
        'Stale invoice edits are rejected');
      const customerInvoice = await request(`/${previous.json.data.id}/services`, {
        adjustmentOnly: true, invoiceAdjustment: newAdjustment,
      }, { Authorization: `Bearer ${generateCustomerToken({ id: customer.id, phone: customer.phone })}` }, 'PATCH');
      assert(customerInvoice.status === 403, 'Customers cannot submit invoice adjustments');

      const reportUrl = `${baseUrl}/api/reports/kpis?period=custom&startDate=${regressionDate}&endDate=${regressionDate}`;
      const readFinancials = async () => (await (await fetch(reportUrl, { headers: adminHeaders })).json() as any).data.invoiceFinancials;
      const expenseUrl = `${baseUrl}/api/reports/expenses`;
      const expense = { id: randomUUID(), amount: 200, date: regressionDate, category: 'عمولة اختبار' };
      const income = { ...expense, id: randomUUID(), amount: 75.25, category: 'وارد اختبار', kind: 'income' };
      const postExpense = (body: typeof expense, headers = adminHeaders) => fetch(expenseUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      const baseFinancials = await readFinancials();
      try {
        assert((await postExpense(expense, { Authorization: '' })).status === 401, 'An unauthenticated caller cannot record an expense');
        assert((await postExpense(expense)).status === 201 && (await postExpense(expense)).status === 201,
          'Submitting the same expense twice is safe to retry');
        const postIncome = (body: object) => fetch(`${baseUrl}/api/reports/entries`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...adminHeaders }, body: JSON.stringify(body),
        });
        const incomeResponse = await postIncome(income);
        assert(incomeResponse.status === 201 && (await incomeResponse.json() as any).data.kind === 'income' &&
          (await postIncome(income)).status === 201, 'Additional income is saved separately and retries do not double count it');
        assert((await postIncome({ ...income, kind: 'expense' })).status === 409,
          'A retry cannot reclassify an existing financial entry');
        const otherExpense = { ...expense, id: randomUUID(), date: testDate };
        assert((await postExpense(otherExpense)).status === 201, 'An expense can be recorded on a different date');
        try {
          const ledgerResponse = await fetch(expenseUrl.replace('/expenses', '/entries'), { headers: adminHeaders });
          const ledger = (await ledgerResponse.json() as any).data?.entries;
          assert(ledgerResponse.ok && Array.isArray(ledger) &&
            ledger.some(entry => entry.id === income.id && entry.kind === 'income' && entry.amount === 75.25) &&
            ledger.some(entry => entry.id === otherExpense.id && entry.kind === 'expense' && entry.date === testDate) &&
            ledger.filter(entry => entry.id === income.id).length === 1,
          'The ledger shows saved income and expenses from different dates without duplicate retries');
          const pendingFinancials = await readFinancials();
          assert(pendingFinancials.recognizedRevenue === baseFinancials.recognizedRevenue &&
            pendingFinancials.expenses === baseFinancials.expenses + 200 &&
            pendingFinancials.otherIncome === baseFinancials.otherIncome + 75.25,
            'Pending orders contribute no revenue and expenses follow the report date');
          await prisma.booking.update({ where: { id: previous.json.data.id }, data: { status: 'completed' } });
          const completedFinancials = await readFinancials();
          assert(completedFinancials.recognizedRevenue === baseFinancials.recognizedRevenue + expected &&
            completedFinancials.manualDiscounts === baseFinancials.manualDiscounts + 10.25 &&
            completedFinancials.additions === baseFinancials.additions + 25.5 &&
            completedFinancials.netAfterExpenses === baseFinancials.netAfterExpenses + expected + 75.25 - 200,
            'Completed invoices and expenses reconcile without deducting the invoice adjustment twice');
          const reportPeriod = `period=custom&startDate=${regressionDate}&endDate=${regressionDate}`;
          for (const tab of ['orders', 'revenue']) {
            const response = await fetch(`${baseUrl}/api/reports/${tab}?${reportPeriod}`, { headers: adminHeaders });
            const summary = (await response.json() as any).data?.summary;
            assert(response.ok && summary.completedRevenue === completedFinancials.recognizedRevenue,
              `Completed revenue in ${tab} matches the financial summary exactly`);
            if (tab === 'revenue') {
              assert(summary.totalDiscountsGiven === completedFinancials.invoiceDiscounts,
                'Revenue report discounts match the financial summary');
            }
          }
        } finally {
          await prisma.operatingExpense.deleteMany({ where: { id: otherExpense.id } });
        }
      } finally {
        await prisma.operatingExpense.deleteMany({ where: { id: { in: [expense.id, income.id] } } });
        await prisma.booking.update({ where: { id: previous.json.data.id }, data: { status: previous.json.data.status } });
      }

      const enabled = await settingsRequest('admin', {
        ...originalBreak, enableBreak: true, breakStart: '14:00', breakEnd: '15:00',
      });
      assert(enabled.status === 200 && enabled.json.data.booking.enableBreak === true,
        'Admin can enable the 14:00–15:00 work break');
      const invalidBreak = await settingsRequest('admin', { breakStart: '15:00', breakEnd: '14:00' });
      assert(invalidBreak.status === 400, 'An inverted work break is rejected');
      await settingsRequest('admin', { sameDayBooking: originalBreak.sameDayBooking ?? true });
      for (const path of ['public', 'admin']) {
        const saved = (await settingsRequest(path)).json.data.booking;
        assert(saved.enableBreak === true && saved.breakStart === '14:00' && saved.breakEnd === '15:00',
          `The ${path} settings read preserves the enabled break after a partial update`);
      }
      assert((await createForCustomer('14:00')).status === 409, 'Admin booking is blocked during the enabled break');
      const customBreak = await settingsRequest('admin', { breakStart: '16:15', breakEnd: '17:05' });
      assert(customBreak.status === 200, 'Admin can move the break to a custom start and end minute');
      const savedCustomBreak = (await settingsRequest('admin')).json.data.booking;
      assert(savedCustomBreak.breakStart === '16:15' && savedCustomBreak.breakEnd === '17:05',
        'The custom break survives reloading the settings');
      assert((await createForCustomer('14:00')).status === 201, 'Moving the break releases its previous time');
      assert((await createForCustomer('16:15')).status === 409, 'The exact new break interval is blocked');
      assert((await settingsRequest('admin', { enableBreak: false })).status === 200, 'Admin can disable the work break');
      assert((await createForCustomer('16:15')).status === 201, 'Disabling the break makes the custom time bookable again');
    } finally {
      await settingsRequest('admin', {
        enableBreak: originalBreak.enableBreak ?? false,
        breakStart: originalBreak.breakStart ?? null,
        breakEnd: originalBreak.breakEnd ?? null,
      });
      await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
      await prisma.customerAddress.deleteMany({ where: { customerId: customer.id } });
      await prisma.user.delete({ where: { id: customer.id } });
    }

    const invalid = await request('', { ...bookingPayload, time: '15:75' });
    assert(invalid.status === 422, 'Invalid clock time is rejected by reservation rules');
    const plan = await prisma.subscriptionPlan.upsert({
      where: { id: 'scheduling-test-plan' },
      update: {},
      create: { id: 'scheduling-test-plan', name: 'Test plan', serviceId: carWash.id, visitCount: 1, price: 150 },
    });
    const subscriptionUser = await prisma.user.upsert({
      where: { phone: '01112345678' },
      update: {},
      create: { name: 'عميل اختبار الاشتراك', phone: '01112345678', password: randomUUID() },
    });
    const subscriptionToken = generateCustomerToken({ id: subscriptionUser.id, phone: subscriptionUser.phone });
    const legacyCustomer = await prisma.user.create({
      data: { name: 'عميل 123', phone: '01244445555', password: randomUUID() },
    });
    try {
      const headers = { Authorization: `Bearer ${generateCustomerToken({ id: legacyCustomer.id, phone: legacyCustomer.phone })}` };
      const attempt = { ...bookingPayload, time: '19:00' };
      const badName = await request('', { ...attempt, guestName: legacyCustomer.name }, headers);
      assert(badName.status === 422, 'Booking rejects a name containing digits');
      const fixedName = 'عميل اختبار مصحح';
      const corrected = await request('', { ...attempt, guestName: fixedName }, headers);
      assert(corrected.status === 201 && corrected.json.data.customerName === fixedName &&
        corrected.json.data.customerPhone === legacyCustomer.phone,
        'Correcting the booking name succeeds with a 012 customer and the persisted booking uses the corrected name');
      assert((await prisma.user.findUniqueOrThrow({ where: { id: legacyCustomer.id } })).name === legacyCustomer.name,
        'Booking correction does not change the account name');
    } finally {
      await prisma.booking.deleteMany({ where: { customerId: legacyCustomer.id } });
      await prisma.user.delete({ where: { id: legacyCustomer.id } });
    }
    const subscribe = (time: string) => fetch(`${baseUrl}/api/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${subscriptionToken}` },
      body: JSON.stringify({
        ...bookingPayload,
        planId: plan.id,
        visits: [{ date: testDate, time }],
      }),
    });
    const subscriptionConflict = await subscribe('15:30');
    assert(subscriptionConflict.status === 409, 'An existing booking blocks a conflicting subscription visit');
    const subscriptionResponse = await subscribe('17:00');
    assert(subscriptionResponse.status === 201, 'An available subscription visit is reserved');
    const subscription = (await subscriptionResponse.json() as any).data;
    const bookingAgainstVisit = await request('/admin/create', { ...bookingPayload, time: '17:00' }, adminHeaders);
    assert(bookingAgainstVisit.status === 409, 'A subscription visit blocks a conflicting admin booking');
    const appointmentQuery = `bookingDateFrom=${testDate}&bookingDateTo=${testDate}&sortBy=date&sortOrder=asc`;
    const appointments = await request(`/admin/all?${appointmentQuery}`, undefined, adminHeaders);
    const listing = appointments.json.data.bookings as Array<{ id: string; date: string; scheduledStart: string }>;
    assert(appointments.status === 200 && listing.some(row => row.id === guestBooking.id) &&
      listing.every((row, index) => row.date === testDate &&
        (index === 0 || listing[index - 1].scheduledStart <= row.scheduledStart)),
      'Admin orders use the appointment date and sort by start time even when created on another day');
    const listVisitsForDay = async (date: string) => {
      const response = await fetch(`${baseUrl}/api/subscriptions/admin/visits/all?dateFrom=${date}&dateTo=${date}`,
        { headers: adminHeaders });
      assert(response.ok, 'Admin can query subscription visits by appointment range');
      return (await response.json() as any).data.visits as Array<{ id: string; date: string }>;
    };
    const matchingVisits = await listVisitsForDay(testDate);
    const otherVisits = await listVisitsForDay('2000-01-01');
    assert(matchingVisits.some(row => row.id === subscription.visits[0].id) &&
      matchingVisits.every(row => row.date === testDate) && !otherVisits.some(row => row.id === subscription.visits[0].id),
      'Subscription visits obey the same appointment-date boundaries as normal orders');
    const exceptionUrl = `${baseUrl}/api/settings/admin/booking-exceptions`;
    const exceptionRequest = async (path: string, method: string, body?: object) => {
      const response = await fetch(`${exceptionUrl}${path}`, {
        method, headers: { ...adminHeaders, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, payload: await response.json() as any };
    };
    const ids: string[] = [];
    const createException = async (rule: object) => {
      const result = await exceptionRequest('', 'POST', { date: testDate, ...rule });
      assert(result.status === 201, 'Admin can save an exception');
      ids.push(result.payload.data.rule.id);
      return result.payload.data;
    };
    try {
      const anonymous = await fetch(exceptionUrl);
      assert(anonymous.status === 401, 'Anonymous users cannot view or manage admin exceptions');
      assert((await exceptionRequest('', 'POST', {
        date: testDate, scope: 'all', mode: 'blocked', start: '18:00', end: '16:00',
      })).status === 422, 'A reversed exception interval is rejected');
      const preview = await exceptionRequest('/preview', 'POST', {
        date: testDate, scope: 'car', mode: 'blocked', start: '15:30', end: '18:00',
      });
      assert(preview.status === 200 &&
        preview.payload.data.affected.some((row: any) => row.id === guestBooking.id) &&
        preview.payload.data.affected.some((row: any) => row.subscriptionId === subscription.id),
        'Preview identifies affected ordinary bookings and subscription visits');
      const block = await createException({ scope: 'car', mode: 'blocked', start: '15:30', end: '18:00' });
      assert(block.affected.some((row: any) => row.id === guestBooking.id) &&
        block.affected.some((row: any) => row.subscriptionId === subscription.id),
        'Saving the exception returns the affected bookings again');
      const carAvailability = await getAvailableSlots(testDate, tireWash.id);
      assert(carAvailability.slots.some(slot => slot.start >= '18:00') &&
        carAvailability.slots.every(slot => slot.end <= '15:30' || slot.start >= '18:00'),
        'Availability skips the blocked interval, including services that would cross into it');
      assert((await getAvailableSlots(testDate, homeClean.id)).slots.some(slot => slot.start >= '15:30' && slot.start < '18:00'),
        'A car-only exception leaves home slots available');
      assert((await request('/admin/create', { ...bookingPayload, time: '16:00' }, adminHeaders)).status === 409 &&
        (await subscribe('16:00')).status === 409, 'Fresh admin bookings and subscription visits cannot bypass a saved exception');
      const customerAttempt = await request('', { ...bookingPayload, time: '16:00' });
      const moveIntoBlock = await request(`/${guestBooking.id}/reschedule`, { newDate: testDate, newTime: '16:00' }, guestHeaders);
      assert(customerAttempt.status === 409 && moveIntoBlock.status === 409,
        'Customer booking and rescheduling recheck the exception before writing');
      const existingOrder = await prisma.booking.findUniqueOrThrow({ where: { id: guestBooking.id } });
      const existingVisit = await prisma.subscriptionVisit.findUniqueOrThrow({ where: { id: subscription.visits[0].id } });
      assert(existingOrder.scheduledStart === '15:00' && existingOrder.status === guestBooking.status &&
        existingVisit.scheduledStart === '17:00' && existingVisit.status === subscription.visits[0].status,
        'Existing reservations retain their appointment and status after the exception is saved');
      assert((await exceptionRequest(`/${block.rule.id}`, 'PUT', {
        date: testDate, scope: 'car', mode: 'blocked', start: '13:00', end: '14:00',
      })).status === 200, 'An exception can be moved to a different interval');
      const components = [{ serviceId: homeClean.id, category: 'home', duration: 60 },
        { serviceId: tireWash.id, category: 'car', duration: 30 }];
      const composite = await assertSlotAvailability({
        dateStr: testDate, timeStr: '13:00', serviceId: homeClean.id,
        serviceIds: [homeClean.id, tireWash.id], customDuration: 90, compositeServices: components,
      });
      assert(composite.scheduledEnd === '14:30', 'A mixed order can use the other category during the closure and start the restricted service at its end');
      await exceptionRequest(`/${block.rule.id}`, 'DELETE');

      const nextDate = new Date(Date.parse(testDate) + 86400000).toISOString().slice(0, 10);
      const outsideDate = new Date(Date.parse(testDate) + 2 * 86400000).toISOString().slice(0, 10);
      const hasAfternoonSlot = async (date: string, serviceId: string) =>
        (await getAvailableSlots(date, serviceId)).slots.some(slot => slot.start === '16:00');
      const outsideBefore = await hasAfternoonSlot(outsideDate, tireWash.id);
      const homeBefore = await hasAfternoonSlot(nextDate, homeClean.id);
      assert(await hasAfternoonSlot(nextDate, tireWash.id), 'Second date is available before applying a range');
      assert((await exceptionRequest('', 'POST', {
        date: nextDate, endDate: testDate, scope: 'all', mode: 'closed',
      })).status === 422, 'The server rejects a reversed date range');
      const repeatedBlock = await createException({ endDate: nextDate, scope: 'car', mode: 'blocked', start: '15:30', end: '18:00' });
      assert(repeatedBlock.rule.endDate === nextDate, 'The date range is stored as one exception');
      assert(repeatedBlock.affected.some((row: any) => row.id === guestBooking.id), 'Range preview includes affected bookings');
      assert(!(await hasAfternoonSlot(testDate, tireWash.id)) && !(await hasAfternoonSlot(nextDate, tireWash.id)),
        'A category-specific block applies to both inclusive dates');
      assert(await hasAfternoonSlot(outsideDate, tireWash.id) === outsideBefore &&
        await hasAfternoonSlot(nextDate, homeClean.id) === homeBefore, 'Range does not affect dates outside the interval or other categories');
      await exceptionRequest(`/${repeatedBlock.rule.id}`, 'DELETE');
      assert(await hasAfternoonSlot(nextDate, tireWash.id), 'Deleting the range restores its otherwise available dates');

      const hours = await createException({ scope: 'all', mode: 'hours', start: '13:00', end: '19:00' });
      const reduced = await getAvailableSlots(testDate, homeClean.id);
      assert(reduced.slots.length > 0 && reduced.slots.every(slot => slot.start >= '13:00' && slot.end <= '19:00'),
        'Shortened work hours apply to complete intervals in every category');
      await exceptionRequest(`/${hours.rule.id}`, 'DELETE');

      const closed = await createException({ scope: 'all', mode: 'closed' });
      assert(!(await getAvailableSlots(testDate, carWash.id)).isDayAvailable &&
        !(await getAvailableSlots(testDate, homeClean.id)).isDayAvailable,
        'A full-day closure hides the date availability in both categories');
      const publicSettings = await fetch(`${baseUrl}/api/settings/public`);
      assert((await publicSettings.json() as any).data.booking.closedBookingDates.some((rule: any) =>
        rule.date === testDate && rule.scope === 'all'), 'The public date-picker receives the exact closed date');
      await exceptionRequest(`/${closed.rule.id}`, 'DELETE');
      assert((await getAvailableSlots(testDate, homeClean.id)).isDayAvailable, 'Deleting the closure restores otherwise available slots');
    } finally {
      for (const id of ids) await exceptionRequest(`/${id}`, 'DELETE');
    }
    const deleteSubscriptionRecord = (path: string) => fetch(`${baseUrl}/api/subscriptions/admin/${path}`, {
      method: 'DELETE', headers: adminHeaders,
    });
    const visitToDelete = await prisma.subscriptionVisit.findFirstOrThrow({ where: { subscriptionId: subscription.id } });
    assert((await deleteSubscriptionRecord(`visits/${visitToDelete.id}`)).status === 409,
      'A scheduled subscription visit cannot be permanently deleted');
    const cancellation = await deleteSubscriptionRecord(subscription.id);
    assert(cancellation.ok && (await cancellation.json() as any).data.status === 'cancelled',
      'Cancelling a subscription returns its actual status');
    const fetchSubscriptionReport = async () => {
      const response = await fetch(`${baseUrl}/api/reports/subscriptions?period=all`, { headers: adminHeaders });
      assert(response.ok, 'Admin can load the subscription report');
      return (await response.json() as any).data.summary;
    };
    const reportBeforeDeletion = await fetchSubscriptionReport();
    const visitDeletion = await deleteSubscriptionRecord(`visits/${visitToDelete.id}`);
    assert(visitDeletion.ok && (await visitDeletion.json() as any).data.deleted === true &&
      !(await prisma.subscriptionVisit.findUnique({ where: { id: visitToDelete.id } })),
      'Deleting a cancelled visit removes it from the database');
    const reportAfterVisitDeletion = await fetchSubscriptionReport();
    assert(reportAfterVisitDeletion.cancelledVisits === reportBeforeDeletion.cancelledVisits - 1 &&
      reportAfterVisitDeletion.totalVisits === reportBeforeDeletion.totalVisits - 1 &&
      reportAfterVisitDeletion.subscriptionRevenue === reportBeforeDeletion.subscriptionRevenue,
      'Deleting a cancelled visit updates report counts without changing recognized revenue');
    const subscriptionDeletion = await deleteSubscriptionRecord(`${subscription.id}?permanent=true`);
    assert(subscriptionDeletion.ok && (await subscriptionDeletion.json() as any).data.deleted === true &&
      !(await prisma.subscription.findUnique({ where: { id: subscription.id } })),
      'Deleting a cancelled subscription removes it from the database');
    const reportAfterSubscriptionDeletion = await fetchSubscriptionReport();
    assert(reportAfterSubscriptionDeletion.cancelledSubscriptions === reportAfterVisitDeletion.cancelledSubscriptions - 1,
      'Deleting a cancelled subscription updates the report count');
    const durationAddon = await prisma.serviceAddon.upsert({
      where: { id: 'scheduling-test-duration-addon' },
      update: {},
      create: { id: 'scheduling-test-duration-addon', serviceId: carWash.id, name: 'Duration test', price: 20, durationMinutes: 15 },
    });
    const addonDate = new Date(`${testDate}T00:00:00Z`);
    addonDate.setUTCDate(addonDate.getUTCDate() + 7);
    const addonDay = addonDate.toISOString().slice(0, 10);
    const withAddon = await request('', { ...bookingPayload, date: addonDay, time: '15:00', addonIds: [durationAddon.id] });
    assert(withAddon.status === 201 && withAddon.json.data.totalOccupiedMinutes === 75,
      'The saved booking includes the add-on in its occupied time');
    const addonBooking = withAddon.json.data;
    const addonHeaders = { 'X-Booking-Access': addonBooking.bookingAccess };
    await prisma.booking.update({ where: { id: addonBooking.id }, data: { totalOccupiedMinutes: 60 } });
    const movedAddonBooking = await request(`/${addonBooking.id}/reschedule`, { newDate: addonDay, newTime: '16:00' }, addonHeaders);
    assert(movedAddonBooking.status === 200 && movedAddonBooking.json.data.scheduledEnd === '17:15' &&
      movedAddonBooking.json.data.totalOccupiedMinutes === 75,
      'Rescheduling preserves the duration of the booking with its add-on');
    const addonRequest = await request(`/${addonBooking.id}/cancel`, {}, addonHeaders);
    assert(addonRequest.json.data.metadata.cancellationRequest.status === 'pending', 'An add-on booking can request cancellation');
    const cancelledAddonBooking = await request(`/admin/${addonBooking.id}/status`, { status: 'cancelled', approveCancellationRequest: true }, adminHeaders, 'PUT');
    assert(cancelledAddonBooking.status === 200, 'Admin approval cancels the add-on booking');
    const past = await request('', { ...bookingPayload, date: '2000-01-01' });
    assert(past.status === 422, 'Past dates cannot reserve an appointment');
    const tracked = await request(`/track/${guestBooking.id}`, undefined, guestHeaders);
    assert(tracked.status === 200, 'Guest can track their booking using its access grant');
    const rescheduled = await request(`/${guestBooking.id}/reschedule`, { newDate: testDate, newTime: '16:00' }, guestHeaders);
    assert(rescheduled.status === 200 && rescheduled.json.data.scheduledStart === '16:00', 'Guest reschedule commits the new appointment');
    const cancelled = await request(`/${guestBooking.id}/cancel`, { reason: 'تجربة الإلغاء' }, guestHeaders);
    assert(cancelled.status === 200 && cancelled.json.data.status !== 'cancelled' &&
      cancelled.json.data.metadata.cancellationRequest.status === 'pending', 'Customer cancellation starts a request and keeps the booking active');
    const reserved = await request('/admin/create', { ...bookingPayload, time: '16:00' }, adminHeaders);
    assert(reserved.status === 409, 'A pending cancellation does not release the appointment');
    const unauthorizedApproval = await request(`/admin/${guestBooking.id}/status`, { status: 'cancelled', approveCancellationRequest: true }, guestHeaders, 'PUT');
    assert([401, 403].includes(unauthorizedApproval.status), 'Customer cannot approve their own cancellation request');
    const approval = await request(`/admin/${guestBooking.id}/status`, { status: 'cancelled', approveCancellationRequest: true }, adminHeaders, 'PUT');
    assert(approval.status === 200 && approval.json.data.status === 'cancelled' &&
      approval.json.data.metadata.cancellationRequest.status === 'approved', 'Admin approval commits cancellation');
    const afterApproval = await request(`/track/${guestBooking.id}`, undefined, guestHeaders);
    assert(afterApproval.json.data.status === 'cancelled', 'Tracking shows the approved cancellation');
    const adminCreated = await request('/admin/create', { ...bookingPayload, time: '16:00' }, adminHeaders);
    assert(adminCreated.status === 201, 'Admin can book a slot released by guest cancellation');
    assert(adminCreated.json.data.metadata.createdVia === 'admin',
      'A booking created through the admin endpoint records its trusted origin');

    const adminBookingPath = `/admin/${adminCreated.json.data.id}`;
    const notes = 'ملاحظات الطلب من لوحة الإدارة';
    const notesUpdate = await request(`${adminBookingPath}/notes`, { notes }, adminHeaders, 'PATCH');
    assert(notesUpdate.status === 200, 'Admin notes are saved through the API');
    const withNotes = await request(adminBookingPath, undefined, adminHeaders);
    assert(withNotes.json.data.notes === notes, 'Admin notes persist in the booking record');

    const coupon = await prisma.coupon.upsert({
      where: { code: 'SCHEDULETEST' },
      update: { currentUsageCount: 0, lastUsedAt: null },
      create: {
        code: 'SCHEDULETEST', discountType: 'fixed', discountValue: 10,
        startDate: '2000-01-01', endDate: '2099-12-31', totalUsageLimit: 1,
      },
    });
    await prisma.couponUsage.deleteMany({ where: { couponId: coupon.id } });
    const discountedBooking = { ...bookingPayload, time: '14:00', promoCode: coupon.code };
    const discountKey = { 'Idempotency-Key': randomUUID() };
    const secondDiscountKey = { 'Idempotency-Key': randomUUID() };
    const otherPayload = { ...discountedBooking, time: '15:00', guestPhone: '01123456789' };
    const [oneDiscount, otherDiscount] = await Promise.all([
      request('', discountedBooking, discountKey),
      request('', otherPayload, secondDiscountKey),
    ]);
    const acceptedDiscounts = [oneDiscount, otherDiscount].filter((result) => result.status === 201);
    assert(acceptedDiscounts.length === 1, 'Concurrent bookings cannot exceed the coupon usage limit');
    const couponUsage = await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } });
    assert(couponUsage.currentUsageCount === 1, 'Coupon counter commits only the accepted redemption');
    const discountReplay = oneDiscount.status === 201
      ? await request('', discountedBooking, discountKey)
      : await request('', otherPayload, secondDiscountKey);
    assert(discountReplay.status === 200 && discountReplay.json.data.id === acceptedDiscounts[0].json.data.id,
      'A successful booking can be replayed after its coupon is exhausted');

    const editCoupon = await prisma.coupon.create({
      data: { code: `EDIT${randomUUID().slice(0, 8).toUpperCase()}`, discountType: 'fixed', discountValue: 10,
        startDate: '2000-01-01', endDate: '2099-12-31', totalUsageLimit: 1 },
    });
    const sameCategory = [{ serviceId: carPolish.id }, { serviceId: tireWash.id }];
    const mixedServices = [{ serviceId: carPolish.id }, { serviceId: homeClean.id }];
    const editable = await request('', {
      ...bookingPayload, date: regressionDate, time: '18:00', promoCode: editCoupon.code, services: sameCategory,
    });
    assert(editable.status === 201 && editable.json.data.serviceSnapshot.services.length === 2,
      'A customer can create one request containing two services from the same category');
    const editableId = editable.json.data.id;
    const editablePath = `/${editableId}/services`;
    const editableHeaders = { 'X-Booking-Access': editable.json.data.bookingAccess };
    try {
      const unauthorized = await request(editablePath, { services: mixedServices }, {}, 'PATCH');
      assert(unauthorized.status === 403, 'Editing requires the customer ownership or the booking access token');
      const homeBlock = await request('/admin/create', {
        ...bookingPayload, date: regressionDate, time: '18:45', serviceId: homeClean.id, category: 'home',
      }, adminHeaders);
      assert(homeBlock.status === 201, 'An independent home service can reserve time while the car order runs');
      const selection = encodeURIComponent(JSON.stringify(mixedServices));
      const availability = await fetch(`${baseUrl}/api/availability?date=${regressionDate}&serviceId=${carPolish.id}&excludeBookingId=${editableId}&selection=${selection}`);
      assert(availability.ok && !(await availability.json() as any).data.slots.some((slot: any) => slot.start === '18:00'),
        'Live availability hides mixed slots when a later segment conflicts in the other category');
      const conflictingEdit = await request(editablePath, { services: mixedServices }, editableHeaders, 'PATCH');
      assert(conflictingEdit.status === 409 &&
        (await prisma.booking.findUniqueOrThrow({ where: { id: editableId } })).category === 'car',
        'A conflicting service edit rolls back without changing the original reservation');
      await prisma.booking.delete({ where: { id: homeBlock.json.data.id } });

      const quote = await request(editablePath, { services: mixedServices, preview: true }, editableHeaders, 'PATCH');
      assert(quote.status === 200 && quote.json.data.preview && quote.json.data.scheduledStart === '18:00',
        'Customer can preview a mixed-category edit, retaining the original appointment start');
      const previewRecord = await prisma.booking.findUniqueOrThrow({ where: { id: editableId } });
      assert(previewRecord.category === 'car', 'Preview does not write booking changes');
      const mixedEdit = await request(editablePath, { services: mixedServices }, editableHeaders, 'PATCH');
      assert(mixedEdit.status === 200 && mixedEdit.json.data.category === 'mixed' &&
        mixedEdit.json.data.finalPrice === quote.json.data.finalPrice &&
        mixedEdit.json.data.serviceSnapshot.services.length === 2 &&
        mixedEdit.json.data.scheduledEnd === quote.json.data.scheduledEnd,
        'Pending customers can save mixed services with server-calculated price and time');
      assert(await prisma.couponUsage.count({ where: { orderId: editableId, couponId: editCoupon.id } }) === 1 &&
        (await prisma.coupon.findUniqueOrThrow({ where: { id: editCoupon.id } })).currentUsageCount === 1,
        'The existing coupon redemption is reused without consuming an extra use');
      const confirmed = await request(`/admin/${editableId}/status`, { status: 'confirmed' }, adminHeaders, 'PUT');
      assert(confirmed.status === 200, 'Admin confirms the edited booking');
      const blockedEdit = await request(editablePath, { services: sameCategory }, editableHeaders, 'PATCH');
      assert(blockedEdit.status === 409 && blockedEdit.json.code === 'BOOKING_EDIT_REQUIRES_ADMIN',
        'Customers must contact admin to edit a confirmed booking');
      const adminEdit = await request(`/admin${editablePath}`, {
        services: [{ serviceId: homeClean.id }], removeCoupon: true,
        invoiceAdjustment: { addition: 25, discount: 10, reason: 'تعديل الخدمة والفاتورة معًا' },
      }, adminHeaders, 'PATCH');
      assert(adminEdit.status === 200 && adminEdit.json.data.status === 'confirmed' &&
        adminEdit.json.data.metadata.editedByAdminAt && adminEdit.json.data.category === 'home' &&
        adminEdit.json.data.serviceSnapshot.services.length === 1 &&
        adminEdit.json.data.finalPrice === adminEdit.json.data.serviceSnapshot.price + 15,
        'Admin can change services and the invoice together on a confirmed booking');
      assert(await prisma.couponUsage.count({ where: { orderId: editableId, couponId: editCoupon.id } }) === 0,
        'Explicit coupon removal releases its redemption atomically');
      const staleEdit = await request(`/admin${editablePath}`, {
        services: sameCategory, updatedAt: mixedEdit.json.data.updatedAt,
      }, adminHeaders, 'PATCH');
      assert(staleEdit.status === 409, 'A stale edit cannot overwrite a newer booking revision');
      const refill = await request('/admin/create', {
        ...bookingPayload, date: regressionDate, time: '18:00', serviceId: carPolish.id,
      }, adminHeaders);
      assert(refill.status === 201, 'Removing the car service makes that resource available immediately');
      await prisma.booking.delete({ where: { id: refill.json.data.id } });
    } finally {
      await prisma.booking.delete({ where: { id: editableId } });
      await prisma.coupon.delete({ where: { id: editCoupon.id } });
    }

    // Use a fixed Cairo clock to test late cancellation without depending on run time.
    const liveDay = '2026-12-09';
    const realDate = global.Date;
    let stoppedAt = realDate.parse(`${liveDay}T08:00:00Z`);
    class ScenarioClock extends realDate {
      constructor(value?: string | number | Date) {
        super(value ?? stoppedAt);
      }
      static now() { return stoppedAt; }
    }
    const settings = await prisma.systemSettings.findFirst({ where: { key: 'global_settings' } });
    const liveSettings = { ...(settings?.booking as object || {}), sameDayBooking: true, minNoticeHours: 0, workingDays: [3], breakStart: null, breakEnd: null };
    const record = settings
      ? await prisma.systemSettings.update({ where: { id: settings.id }, data: { booking: liveSettings } })
      : await prisma.systemSettings.create({ data: { key: 'global_settings', booking: liveSettings } });
    await Booking.deleteMany({ date: liveDay });
    let liveSubscriptionId: string | undefined;
    global.Date = ScenarioClock as DateConstructor;
    try {
      const settingsPath = `${baseUrl}/api/subscriptions/admin/settings`;
      const settingsHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}`,
      };
      const saveNotice = (subscriptionHours: number) => fetch(settingsPath, {
        method: 'PUT', headers: settingsHeaders,
        body: JSON.stringify({ normalBookingCancellationNoticeHours: 1, subscriptionCancellationNoticeHours: subscriptionHours }),
      });
      assert((await saveNotice(0)).status === 400, 'Invalid cancellation notice is rejected');
      assert((await saveNotice(2)).ok, 'Admin can save independent cancellation notice settings');
      const savedNotice = (await (await fetch(settingsPath, { headers: settingsHeaders })).json() as any).data;
      assert(savedNotice.normalBookingCancellationNoticeHours === 1 && savedNotice.subscriptionCancellationNoticeHours === 2,
        'The booking and subscription notice values are saved independently');
      const firstAppointment = await request('', { ...bookingPayload, date: liveDay, time: '13:00' });
      const nextAppointment = await request('', { ...bookingPayload, date: liveDay, time: '14:00' });
      const workingAppointment = await request('', { ...bookingPayload, date: liveDay, time: '15:00' });
      assert([firstAppointment, nextAppointment, workingAppointment].every(item => item.status === 201), 'Set up three real bookings for late-cancellation checks');
      const original = firstAppointment.json.data;
      const headers = { 'X-Booking-Access': original.bookingAccess };
      stoppedAt = realDate.parse(`${liveDay}T10:00:01Z`);
      const shortNotice = await request(`/${original.id}/cancel`, {}, headers);
      assert(shortNotice.json.code === 'CANCELLATION_NOTICE_REQUIRED', 'Requests less than one hour before the booking are rejected');
      stoppedAt = realDate.parse(`${liveDay}T10:00:00Z`);
      const cancellations = await Promise.all([
        request(`/${original.id}/cancel`, {}, headers),
        request(`/${original.id}/cancel`, {}, headers),
      ]);
      assert(cancellations.every(item => item.status === 200 &&
        item.json.data.metadata.cancellationRequest.status === 'pending'),
        'Concurrent customer requests return the same pending cancellation');
      const requestId = cancellations[0].json.data.metadata.cancellationRequest.id;
      assert(cancellations[1].json.data.metadata.cancellationRequest.id === requestId &&
        await prisma.notification.count({ where: { eventId: `order:cancel-request:${requestId}` } }) === 1,
        'Requests exactly one hour before the booking send one admin notification');
      stoppedAt = realDate.parse(`${liveDay}T11:10:00Z`);
      const reviewingAdmin = { Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}` };
      const approved = await request(`/admin/${original.id}/status`, { status: 'cancelled', approveCancellationRequest: true }, reviewingAdmin, 'PUT');
      assert(approved.status === 200, 'Admin approves the request during the appointment');
      const persisted = await prisma.booking.findUniqueOrThrow({ where: { id: original.id } });
      assert((persisted.timeline as any[]).filter(event => event.status === 'cancelled').length === 1,
        'Cancelling twice records one timeline event');
      const free = await getAvailableSlots(liveDay, tireWash.id);
      assert(free.slots[0]?.start === '13:10' && free.slots[0]?.end === '13:40',
        'A 30-minute service can start at the exact 13:10 release boundary');
      const pastSlot = await request('', { ...bookingPayload, date: liveDay, serviceId: tireWash.id, time: '13:09' });
      const longerSlot = await request('', { ...bookingPayload, date: liveDay, time: '13:10' });
      assert(pastSlot.status === 422 && pastSlot.json.code === 'BOOKING_TIME_PAST' && longerSlot.status === 409,
        'Time already elapsed and services overlapping 14:00 remain unavailable');
      const competing = await Promise.all([
        request('', { ...bookingPayload, date: liveDay, serviceId: tireWash.id, time: '13:10', guestPhone: '01123456789' }),
        request('', { ...bookingPayload, date: liveDay, serviceId: tireWash.id, time: '13:10', guestPhone: '01123456780' }),
      ]);
      assert(competing.map(item => item.status).sort().join(',') === '201,409', 'Two clients competing for the released slot create exactly one booking');
      const following = await prisma.booking.findUniqueOrThrow({ where: { id: nextAppointment.json.data.id } });
      assert(following.scheduledStart === '14:00', 'Previously scheduled customers keep their committed appointment');
      const active = workingAppointment.json.data;
      await prisma.booking.update({ where: { id: active.id }, data: { status: 'assigned', assignedTechnicianId: 'scheduling-test-technician' } });
      stoppedAt = realDate.parse(`${liveDay}T12:00:00Z`);
      const currentAdminHeaders = { Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}` };
      const awaiting = await request(`/${active.id}/cancel`, {}, { 'X-Booking-Access': active.bookingAccess });
      assert(awaiting.json.data.metadata.cancellationRequest.status === 'pending', 'Visit has a pending cancellation request before the race');
      stoppedAt = realDate.parse(`${liveDay}T13:10:00Z`);
      currentAdminHeaders.Authorization = `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}`;
      const race = await Promise.all([
        request(`/admin/${active.id}/status`, { status: 'cancelled', approveCancellationRequest: true }, currentAdminHeaders, 'PUT'),
        request(`/admin/${active.id}/status`, { status: 'in_progress' }, currentAdminHeaders, 'PUT'),
      ]);
      assert(race.filter(item => item.status === 200).length === 1, 'Only one of service start and cancellation approval can commit');
      const finalState = await prisma.booking.findUniqueOrThrow({ where: { id: active.id } });
      assert(race[0].status === 200 ? finalState.status === 'cancelled' : finalState.status === 'in_progress',
        'The stored status matches the result of the winning operation');
      const liveCustomerToken = generateCustomerToken({ id: subscriptionUser.id, phone: subscriptionUser.phone });
      const subscriptionHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${liveCustomerToken}` };
      const submitLiveSubscription = (time: string, headers = subscriptionHeaders) => fetch(`${baseUrl}/api/subscriptions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...bookingPayload, planId: plan.id, visits: [{ date: liveDay, time }] }),
      });
      const submissions = await Promise.all([submitLiveSubscription('16:00'), submitLiveSubscription('16:00')]);
      assert(submissions.map(response => response.status).sort().join(',') === '201,409',
        'Concurrent submission of the same subscription creates only one reservation');
      const liveSubscriptionData = (await submissions.find(response => response.status === 201)!.json() as any).data;
      liveSubscriptionId = liveSubscriptionData.id;
      const ownerView = await fetch(`${baseUrl}/api/subscriptions/my/${liveSubscriptionId}`, { headers: subscriptionHeaders });
      const adminView = await fetch(`${baseUrl}/api/subscriptions/admin/${liveSubscriptionId}`, { headers: currentAdminHeaders });
      const ownerDetails = (await ownerView.json() as any).data;
      const adminDetails = (await adminView.json() as any).data?.subscription;
      assert(ownerView.ok && adminView.ok && ownerDetails?.visits[0].id === adminDetails?.visits[0].id,
        'Customer and admin see the same stored subscription visit');
      assert(adminDetails.user && !('password' in adminDetails.user),
        'Subscription details exclude customer password data');
      stoppedAt = realDate.parse(`${liveDay}T13:00:00Z`);
      const currentCustomerToken = generateCustomerToken({ id: subscriptionUser.id, phone: subscriptionUser.phone });
      const requestVisitCancellation = () => fetch(`${baseUrl}/api/subscriptions/visits/${liveSubscriptionData.visits[0].id}/cancel`, {
        method: 'POST',
        headers: { ...subscriptionHeaders, Authorization: `Bearer ${currentCustomerToken}` },
        body: '{}',
      });
      assert((await requestVisitCancellation()).status === 400, 'A subscription request one hour before the visit fails when configured for two hours');
      settingsHeaders.Authorization = `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}`;
      assert((await saveNotice(1)).ok, 'Admin can update subscription notice to one hour');
      const visitCancellation = await requestVisitCancellation();
      const pendingVisit = (await visitCancellation.json() as any).data;
      assert(visitCancellation.status === 200 && pendingVisit.metadata.cancellationRequest.status === 'pending' &&
        pendingVisit.status !== 'cancelled', 'Customer can request cancellation exactly one hour before a visit without releasing the reservation');
      stoppedAt = realDate.parse(`${liveDay}T14:10:00Z`);
      const approvedVisit = await fetch(`${baseUrl}/api/subscriptions/admin/visits/${pendingVisit.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}` },
        body: JSON.stringify({ approveCancellationRequest: true }),
      });
      assert(approvedVisit.ok && (await approvedVisit.json() as any).data.metadata.cancellationRequest.status === 'approved',
        'Admin approval cancels the subscription visit');
      const afterVisit = await getAvailableSlots(liveDay, tireWash.id);
      assert(afterVisit.slots[0]?.start === '16:10', 'Subscription cancellation releases the rest of the visit at the exact minute');
      const cancelledVisitId = liveSubscriptionData.visits[0].id;
      const blockedStart = await fetch(`${baseUrl}/api/subscriptions/admin/visits/${cancelledVisitId}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}` },
        body: JSON.stringify({ status: 'in_progress' }),
      });
      assert(blockedStart.status === 409, 'Admin cannot start a visit after the customer releases the reservation');
      const finishedWindow = await request(`/${nextAppointment.json.data.id}/cancel`, {}, {
        'X-Booking-Access': nextAppointment.json.data.bookingAccess,
      });
      assert(finishedWindow.status !== 200, 'An elapsed appointment is not retroactively cancelled');
      const lateService = await request('', { ...bookingPayload, date: liveDay, time: '17:00' });
      assert(lateService.status === 201, 'Set up a booked service for execution checks');
      const liveOrder = lateService.json.data;
      await prisma.booking.update({ where: { id: liveOrder.id }, data: { status: 'assigned', assignedTechnicianId: 'scheduling-test-technician' } });
      stoppedAt = realDate.parse(`${liveDay}T15:10:00Z`);
      const startService = await request(`/admin/${liveOrder.id}/status`, { status: 'in_progress' }, {
        Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}`,
      }, 'PUT');
      assert(startService.status === 200, 'Technician workflow marks the booking in progress');
      const denyCancel = await request(`/${liveOrder.id}/cancel`, {}, { 'X-Booking-Access': liveOrder.bookingAccess });
      assert(denyCancel.status === 400 && denyCancel.json.code === 'CANNOT_CANCEL_IN_PROGRESS',
        'A customer cannot release an appointment after the service starts');
      const whileWorking = await getAvailableSlots(liveDay, tireWash.id);
      assert(!whileWorking.slots.some(slot => slot.start < '18:00'), 'An appointment receiving service still occupies the time');
      const raceToken = () => generateCustomerToken({ id: subscriptionUser.id, phone: subscriptionUser.phone });
      const reservation = await submitLiveSubscription('19:00', { ...subscriptionHeaders, Authorization: `Bearer ${raceToken()}` });
      assert(reservation.status === 201, 'Reserve a visit for the simultaneous start and cancel test');
      const raceSubscription = (await reservation.json() as any).data;
      try {
        stoppedAt = realDate.parse(`${liveDay}T16:00:00Z`);
        const visitId = raceSubscription.visits[0].id;
        const visitPath = `${baseUrl}/api/subscriptions`;
        const cancelHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${raceToken()}` };
        const adminHeaders = { 'Content-Type': 'application/json',
          Authorization: `Bearer ${generateAdminToken({ id: testAdmin.id, username: testAdmin.username, role: testAdmin.role })}` };
        const visitRequest = await fetch(`${visitPath}/visits/${visitId}/cancel`, { method: 'POST', headers: cancelHeaders, body: '{}' });
        assert(visitRequest.ok, 'Subscription visit has a pending request before the race');
        const [cancel, start] = await Promise.all([
          fetch(`${visitPath}/admin/visits/${visitId}/cancel`, {
            method: 'POST', headers: adminHeaders, body: JSON.stringify({ approveCancellationRequest: true }),
          }),
          fetch(`${visitPath}/admin/visits/${visitId}/status`, {
            method: 'PUT', headers: adminHeaders, body: JSON.stringify({ status: 'in_progress' }),
          }),
        ]);
        const storedVisit = await prisma.subscriptionVisit.findUniqueOrThrow({ where: { id: visitId } });
        assert(Number(cancel.ok) + Number(start.ok) === 1 &&
          storedVisit.status === (cancel.ok ? 'cancelled' : 'in_progress'),
          'Only one of subscription visit start and cancellation succeeds');
      } finally {
        await prisma.subscriptionVisit.deleteMany({ where: { subscriptionId: raceSubscription.id } });
        await prisma.subscription.delete({ where: { id: raceSubscription.id } });
      }

      const cancellationFixture = await submitLiveSubscription('19:00', {
        ...subscriptionHeaders, Authorization: `Bearer ${raceToken()}`,
      });
      assert(cancellationFixture.status === 201, 'Reserve a visit before removing the customer subscription');
      const customerSub = (await cancellationFixture.json() as any).data;
      const scheduledVisit = customerSub.visits[0];
      const subscriptionApi = `${baseUrl}/api/subscriptions`;
      const deleteHeaders = { Authorization: `Bearer ${generateAdminToken({
        id: testAdmin.id, username: testAdmin.username, role: testAdmin.role,
      })}` };
      const sendDelete = (path: string) => fetch(`${subscriptionApi}${path}`, {
        method: 'DELETE', headers: deleteHeaders,
      });
      const customerSubPath = `/admin/${customerSub.id}`;
      try {
        const pastId = randomUUID();
        await prisma.subscriptionVisit.create({ data: {
          id: pastId, subscriptionId: customerSub.id, customerId: subscriptionUser.id,
          customerName: subscriptionUser.name, customerPhone: subscriptionUser.phone,
          serviceId: carWash.id, visitIndex: 2, date: '2000-01-01', time: '10:00 – 11:00',
          timeSlotStart: '10:00', scheduledStart: '10:00', scheduledEnd: '11:00',
          serviceSnapshot: {}, address: {}, status: 'completed',
        } });
        const unusedPlan = await prisma.subscriptionPlan.create({ data: {
          name: 'Unused test plan', serviceId: carWash.id, visitCount: 1, price: 150,
        } });
        assert((await sendDelete(`/admin/plans/${unusedPlan.id}`)).ok &&
          !await prisma.subscriptionPlan.findUnique({ where: { id: unusedPlan.id } }),
          'An unused plan is removed');
        const planRemoval = await sendDelete(`/admin/plans/${plan.id}`);
        assert(planRemoval.ok && (await planRemoval.json() as any).data.archived,
          'A linked plan is archived while existing subscriptions are kept');
        const planList = await fetch(`${subscriptionApi}/admin/plans`, { headers: deleteHeaders });
        assert(planList.ok && !(await planList.json() as any).data.plans.some((item: any) => item.id === plan.id),
          'The archived plan disappears from the admin catalog');
        assert((await fetch(`${subscriptionApi}/plans/${plan.id}`)).status === 404,
          'The archived plan is unavailable through its public detail URL');
        assert(!(await getAvailableSlots(liveDay, tireWash.id)).slots.some(slot => slot.start === '19:00'),
          'Archiving the plan leaves the existing customer visit reserved');
        await prisma.subscriptionVisit.update({ where: { id: scheduledVisit.id }, data: { status: 'in_progress' } });
        assert((await sendDelete(customerSubPath)).status === 409, 'Deleting a subscription with an ongoing visit is blocked');
        await prisma.subscriptionVisit.update({ where: { id: scheduledVisit.id }, data: { status: 'confirmed' } });

        const deleted = await sendDelete(customerSubPath);
        assert(deleted.ok && (await sendDelete(customerSubPath)).ok,
          'Admin removal cancels the customer subscription and can be safely retried');
        const stored = await prisma.subscription.findUniqueOrThrow({
          where: { id: customerSub.id }, include: { visits: true },
        });
        assert(stored.status === 'cancelled' && !stored.autoRenew &&
          stored.visits.some(visit => visit.id === pastId && visit.status === 'completed') &&
          stored.visits.some(visit => visit.id === scheduledVisit.id && visit.status === 'cancelled' && visit.cancelledAt),
          'Completed visits are kept and the reserved visit is cancelled with renewal disabled');
        assert((await getAvailableSlots(liveDay, tireWash.id)).slots.some(slot => slot.start === '19:00'),
          'Cancelling the customer subscription frees the reserved visit');
      } finally {
        await prisma.subscription.delete({ where: { id: customerSub.id } });
        await prisma.subscriptionPlan.update({ where: { id: plan.id }, data: { status: 'active' } });
      }

    } finally {
      global.Date = realDate;
      if (liveSubscriptionId) {
        await prisma.subscriptionVisit.deleteMany({ where: { subscriptionId: liveSubscriptionId } });
        await prisma.subscription.deleteMany({ where: { id: liveSubscriptionId } });
      }
      await Booking.deleteMany({ date: liveDay });
      if (settings) {
        await prisma.systemSettings.update({ where: { id: record.id }, data: { booking: settings.booking ?? {}, subscriptions: settings.subscriptions ?? {} } });
      } else {
        await prisma.systemSettings.delete({ where: { id: record.id } });
      }
    }

    // Cleanup
    await Booking.deleteMany({ date: testDate });

    console.log('\n===============================================================');
    console.log('🎉 ALL SCHEDULING AND BOOKING HTTP CHECKS PASSED');
    console.log('===============================================================\n');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectDB();
  }
}

runCategorySchedulingEngineTests().catch((err) => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  process.exit(1);
});
