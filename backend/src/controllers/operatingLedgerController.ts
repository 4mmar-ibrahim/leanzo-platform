import { Request, Response } from 'express';
import type { Prisma } from '@prisma/client';
import prisma from '../config/prisma.js';
import type { AuthenticatedAdminRequest } from '../middleware/adminAuthMiddleware.js';
import { isBookingDate } from '../services/availabilityService.js';
import { isMoney, toCents } from '../utils/bookingMoney.js';
import { sendSuccess, sendError } from '../utils/responseHandler.js';

const newEntryId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function entryFields(body: Record<string, unknown> = {}) {
  const { date, amount, category, note, kind = 'expense' } = body;
  const label = typeof category === 'string' ? category.trim() : '';
  const description = typeof note === 'string' ? note.trim() : '';
  if (typeof date !== 'string' || !isBookingDate(date) || !isMoney(amount) || amount === 0 ||
      !label || label.length > 80 || description.length > 250 ||
      (note != null && typeof note !== 'string') || (kind !== 'expense' && kind !== 'income')) return null;
  return { date, amountCents: toCents(amount), category: label, note: description || null, kind };
}

function presentEntry<T extends { amountCents: number; createdById: string }>(record: T) {
  const { amountCents, createdById, ...entry } = record;
  return { ...entry, amount: amountCents / 100 };
}

class LedgerError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function mutateLedger<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async tx => {
    // Serialize manual entries and day close/reopen against each other.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(43701612)`;
    return work(tx);
  });
}

async function requireOpenDays(tx: Prisma.TransactionClient, dates: string[]) {
  const closed = await tx.operatingLedgerDay.findFirst({ where: { date: { in: dates } } });
  if (closed) throw new LedgerError(`اليوم ${closed.date} مقفل. افتحه من السجل قبل إجراء التعديل.`, 409);
}

function ledgerFailure(res: Response, error: unknown) {
  if (error instanceof LedgerError) return sendError(res, error.message, error.status);
  return sendError(res, 'تعذر تنفيذ إجراء السجل المالي', 500);
}

export async function listOperatingEntriesController(req: Request, res: Response): Promise<void> {
  const page = Number(req.query.page ?? 1);
  const date = req.query.date;
  const limit = 20;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 ||
      (date !== undefined && (typeof date !== 'string' || !isBookingDate(date)))) {
    sendError(res, 'التاريخ أو رقم صفحة السجل غير صالح', 422);
    return;
  }
  const where = typeof date === 'string' ? { date } : {};
  try {
    const result = await prisma.$transaction(async tx => {
      const total = await tx.operatingExpense.count({ where });
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const currentPage = Math.min(page, totalPages);
      const entries = await tx.operatingExpense.findMany({
        where, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        skip: (currentPage - 1) * limit, take: limit,
      });
      const dates = typeof date === 'string' ? [date] : entries.map(entry => entry.date);
      const closedDays = await tx.operatingLedgerDay.findMany({
        where: { date: { in: dates } }, select: { date: true },
      });
      return { entries: entries.map(presentEntry), totalPages, page: currentPage, closedDays: closedDays.map(day => day.date) };
    }, { isolationLevel: 'RepeatableRead' });
    sendSuccess(res, result);
  } catch (error) {
    ledgerFailure(res, error);
  }
}

export async function createOperatingExpenseController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  const id = req.body?.id;
  const fields = entryFields(req.body ?? {});
  if (typeof id !== 'string' || !newEntryId.test(id) || !fields) {
    sendError(res, 'أدخل تاريخًا ومبلغًا موجبًا صحيحًا وتصنيفًا للحركة المالية', 422, 'INVALID_EXPENSE');
    return;
  }
  const createdById = String(req.admin!._id);
  try {
    const entry = await mutateLedger(async tx => {
      const existing = await tx.operatingExpense.findUnique({ where: { id } });
      if (existing) {
        if (existing.createdById !== createdById || existing.reversedAt ||
            Object.entries(fields).some(([key, value]) => existing[key as keyof typeof fields] !== value)) {
          throw new LedgerError('تم استخدام معرّف التسجيل بالفعل. افتح النموذج من جديد.', 409);
        }
        return existing;
      }
      await requireOpenDays(tx, [fields.date]);
      return tx.operatingExpense.create({ data: { ...fields, id, createdById } });
    });
    if (fields.kind === 'income') Object.assign(req, { auditAction: 'create_operating_income' });
    sendSuccess(res, presentEntry(entry), 'تم تسجيل الحركة المالية', 201);
  } catch (error) {
    ledgerFailure(res, error);
  }
}

export async function changeOperatingEntryController(req: Request, res: Response): Promise<void> {
  const id = req.params.id;
  const deleting = req.method === 'DELETE';
  const reversed = req.body?.reversed;
  const toggling = typeof reversed === 'boolean';
  const fields = deleting || toggling ? null : entryFields(req.body ?? {});
  if (typeof id !== 'string' || !id || (!deleting && !toggling && !fields)) {
    sendError(res, 'بيانات الحركة المالية غير صالحة', 422);
    return;
  }
  try {
    const result = await mutateLedger(async tx => {
      const before = await tx.operatingExpense.findUnique({ where: { id } });
      if (!before) throw new LedgerError('الحركة المالية غير موجودة', 404);
      await requireOpenDays(tx, fields ? [before.date, fields.date] : [before.date]);
      Object.assign(req, { auditBefore: presentEntry(before) });
      if (deleting) {
        await tx.operatingExpense.delete({ where: { id } });
        return { id, deleted: true };
      }
      if (toggling) Object.assign(req, { auditAction: reversed ? 'reverse_operating_entry' : 'restore_operating_entry' });
      const updated = await tx.operatingExpense.update({
        where: { id }, data: fields ?? { reversedAt: reversed ? before.reversedAt ?? new Date() : null },
      });
      return presentEntry(updated);
    });
    sendSuccess(res, result);
  } catch (error) {
    ledgerFailure(res, error);
  }
}

export async function setOperatingDayController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  const date = req.params.id;
  const closed = req.body?.closed;
  if (typeof date !== 'string' || !isBookingDate(date) || typeof closed !== 'boolean') {
    sendError(res, 'تاريخ اليوم أو حالة الإقفال غير صالحة', 422);
    return;
  }
  try {
    await mutateLedger(async tx => {
      if (closed) {
        await tx.operatingLedgerDay.upsert({
          where: { date }, update: {}, create: { date, closedAt: new Date(), closedById: String(req.admin!._id) },
        });
      } else {
        await tx.operatingLedgerDay.deleteMany({ where: { date } });
      }
    });
    Object.assign(req, { auditAction: closed ? 'close_operating_day' : 'reopen_operating_day' });
    sendSuccess(res, { date, closed });
  } catch (error) {
    ledgerFailure(res, error);
  }
}
