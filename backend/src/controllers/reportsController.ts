import { Request, Response } from 'express';
import {
  getReportsOverview,
  getCustomersReport,
  getOrdersReport,
  getRevenueReport,
  getServicesReport,
  getAreasReport,
  getCouponsReport,
  getBookingsReport,
  getDashboardKPIs,
  getSubscriptionsReport,
} from '../services/reportsService.js';
import { sendSuccess, sendError } from '../utils/responseHandler.js';
import { AuthenticatedAdminRequest } from '../middleware/adminAuthMiddleware.js';
import { isBookingDate } from '../services/availabilityService.js';
import { isMoney, toCents } from '../utils/bookingMoney.js';
import prisma from '../config/prisma.js';

export async function createOperatingExpenseController(req: AuthenticatedAdminRequest, res: Response): Promise<void> {
  const { id, date, amount, category, note, kind = 'expense' } = req.body ?? {};
  const label = typeof category === 'string' ? category.trim() : '';
  const description = typeof note === 'string' ? note.trim() : '';
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id) ||
      !isBookingDate(date) || !isMoney(amount) || amount === 0 || !label || label.length > 80 ||
      description.length > 250 || (kind !== 'expense' && kind !== 'income')) {
    sendError(res, 'أدخل تاريخًا ومبلغًا موجبًا صحيحًا وتصنيفًا للحركة المالية', 422, 'INVALID_EXPENSE');
    return;
  }
  const createdById = String(req.admin!._id);
  const amountCents = toCents(amount);
  try {
    await prisma.operatingExpense.createMany({
      data: { id, date, amountCents, category: label, note: description || null, createdById, kind },
      skipDuplicates: true,
    });
    const expense = await prisma.operatingExpense.findUniqueOrThrow({ where: { id } });
    if (expense.createdById !== createdById || expense.date !== date || expense.amountCents !== amountCents ||
        expense.category !== label || expense.note !== (description || null) || expense.kind !== kind) {
      sendError(res, 'تم استخدام معرّف التسجيل بالفعل. افتح النموذج من جديد.', 409, 'EXPENSE_CONFLICT');
      return;
    }
    if (kind === 'income') Object.assign(req, { auditAction: 'create_operating_income' });
    sendSuccess(res, { id, date, amount, category: label, kind }, kind === 'income' ? 'تم تسجيل المبلغ الوارد' : 'تم تسجيل المصروف', 201);
  } catch {
    sendError(res, 'تعذر تسجيل الحركة المالية', 500);
  }
}

export async function getSubscriptionsReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getSubscriptionsReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getOverviewController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getReportsOverview({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getCustomersReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getCustomersReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getOrdersReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getOrdersReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getRevenueReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getRevenueReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getServicesReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getServicesReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getAreasReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getAreasReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getCouponsReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getCouponsReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getBookingsReportController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getBookingsReport({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}

export async function getDashboardKPIsController(req: Request, res: Response): Promise<void> {
  try {
    const { period, startDate, endDate } = req.query;
    const data = await getDashboardKPIs({
      period: period as string,
      startDate: startDate as string,
      endDate: endDate as string,
    });
    sendSuccess(res, data);
  } catch (err: any) {
    sendError(res, err.message, 500);
  }
}
