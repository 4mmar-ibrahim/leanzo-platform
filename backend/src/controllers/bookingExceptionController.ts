import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import prisma from '../config/prisma.js';
import { sendError, sendSuccess } from '../utils/responseHandler.js';
import {
  doIntervalsOverlap, extractBookingResourceIntervals, getCairoDateFromDate,
  isBookingDate, mapCategoryCanonical, SCHEDULE_LOCK, withBookingLock,
} from '../services/availabilityService.js';
import {
  exceptionIntervals, readBookingExceptions, writeBookingExceptions, type BookingException,
} from '../services/bookingExceptionService.js';

function parseRule(body: unknown): Omit<BookingException, 'id'> | null {
  if (!body || typeof body !== 'object') return null;
  const { date, endDate, scope, mode, start, end } = body as Record<string, unknown>;
  if (!isBookingDate(date) || (endDate !== undefined && (!isBookingDate(endDate) || endDate < date))) return null;
  const range = endDate && endDate !== date ? { date, endDate } : { date };
  if ((range.endDate ?? range.date) < getCairoDateFromDate(new Date())) return null;
  if (scope !== 'all' && scope !== 'car' && scope !== 'home') return null;
  if (mode === 'closed') return { ...range, scope, mode };
  if (mode !== 'hours' && mode !== 'blocked') return null;
  const clock = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
  if (typeof start !== 'string' || typeof end !== 'string' || !clock.test(start) ||
      !(clock.test(end) || end === '24:00') || start >= end) return null;
  return { ...range, scope, mode, start, end };
}

async function affectedAppointments(rule: BookingException) {
  const today = getCairoDateFromDate(new Date());
  const where = { date: { gte: rule.date < today ? today : rule.date, lte: rule.endDate ?? rule.date }, status: { notIn: ['cancelled', 'completed'] } };
  const [bookings, visits, services] = await Promise.all([
    prisma.booking.findMany({ where }),
    prisma.subscriptionVisit.findMany({ where }),
    prisma.service.findMany({ select: { id: true, category: true } }),
  ]);
  const serviceCategories = new Map(await Promise.all(services.map(async service =>
    [service.id, await mapCategoryCanonical(service.category)] as const)));
  const blocked = exceptionIntervals(rule);
  const scopes = rule.scope === 'all' ? ['car', 'home'] : [rule.scope];

  const affected = [...bookings.map(row => ({ ...row, subscriptionId: null })), ...visits]
    .filter(row => scopes.some(scope =>
      extractBookingResourceIntervals(row, scope, serviceCategories).some(interval =>
        blocked.some(block => doIntervalsOverlap(interval.start, interval.end, block.start, block.end)))))
    .map(row => ({
      id: row.id, subscriptionId: row.subscriptionId, date: row.date,
      start: row.scheduledStart, end: row.scheduledEnd, status: row.status,
    }));
  return affected.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

export async function listBookingExceptions(_req: Request, res: Response) {
  try {
    const exceptions = await readBookingExceptions();
    sendSuccess(res, exceptions.sort((a, b) => a.date.localeCompare(b.date)));
  } catch {
    sendError(res, 'تعذر تحميل استثناءات الحجز', 500);
  }
}

export async function previewBookingException(req: Request, res: Response) {
  const rule = parseRule(req.body);
  if (!rule) {
    sendError(res, 'حدد تاريخًا صالحًا وفترة مرتبة من البداية للنهاية', 422);
    return;
  }
  try {
    sendSuccess(res, { affected: await affectedAppointments({ ...rule, id: '' }) });
  } catch {
    sendError(res, 'تعذر فحص الحجوزات المتأثرة', 500);
  }
}

export async function saveBookingException(req: Request, res: Response) {
  const input = parseRule(req.body);
  if (!input) {
    sendError(res, 'حدد تاريخًا صالحًا وفترة مرتبة من البداية للنهاية', 422);
    return;
  }
  const id = typeof req.params.id === 'string' ? req.params.id : undefined;
  try {
    const result = await withBookingLock(SCHEDULE_LOCK, async () => {
      const existing = await readBookingExceptions();
      const previous = existing.find(rule => rule.id === id);
      if (id && !previous) return null;
      if (input.date < getCairoDateFromDate(new Date()) && input.date !== previous?.date) {
        return { invalidStart: true } as const;
      }
      const rule = { ...input, id: id || randomUUID() };
      const affected = await affectedAppointments(rule);
      await writeBookingExceptions([...existing.filter(item => item.id !== rule.id), rule]);
      return { rule, affected };
    });
    if (!result) {
      sendError(res, 'استثناء الحجز غير موجود', 404);
      return;
    }
    if ('invalidStart' in result) {
      sendError(res, 'بداية الاستثناء لازم تكون من اليوم أو بعده', 422);
      return;
    }
    sendSuccess(res, result, 'تم حفظ استثناء الحجز', id ? 200 : 201);
  } catch {
    sendError(res, 'تعذر حفظ استثناء الحجز', 500);
  }
}

export async function deleteBookingException(req: Request, res: Response) {
  try {
    await withBookingLock(SCHEDULE_LOCK, async () => {
      const existing = await readBookingExceptions();
      const remaining = existing.filter(rule => rule.id !== req.params.id);
      if (remaining.length !== existing.length) await writeBookingExceptions(remaining);
    });
    sendSuccess(res, { deleted: true });
  } catch {
    sendError(res, 'تعذر حذف استثناء الحجز', 500);
  }
}
