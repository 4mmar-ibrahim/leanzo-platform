import { Router } from 'express';
import {
  getOverviewController,
  getCustomersReportController,
  getOrdersReportController,
  getRevenueReportController,
  getServicesReportController,
  getAreasReportController,
  getCouponsReportController,
  getBookingsReportController,
  getDashboardKPIsController,
  getSubscriptionsReportController,
} from '../controllers/reportsController.js';
import {
  createOperatingExpenseController,
  listOperatingEntriesController,
  changeOperatingEntryController,
  setOperatingDayController,
} from '../controllers/operatingLedgerController.js';
import { authenticateAdmin, authorize } from '../middleware/adminAuthMiddleware.js';
import { recordAuditLog } from '../middleware/auditMiddleware.js';

const router = Router();

// Reports endpoints (secured with reports.view permission)
router.get('/overview', authenticateAdmin, authorize('reports', 'view'), getOverviewController);
router.get('/customers', authenticateAdmin, authorize('reports', 'view'), getCustomersReportController);
router.get('/orders', authenticateAdmin, authorize('reports', 'view'), getOrdersReportController);
router.get('/revenue', authenticateAdmin, authorize('reports', 'view'), getRevenueReportController);
router.get('/services', authenticateAdmin, authorize('reports', 'view'), getServicesReportController);
router.get('/areas', authenticateAdmin, authorize('reports', 'view'), getAreasReportController);
router.get('/coupons', authenticateAdmin, authorize('reports', 'view'), getCouponsReportController);
router.get('/bookings', authenticateAdmin, authorize('reports', 'view'), getBookingsReportController);
router.get('/subscriptions', authenticateAdmin, authorize('reports', 'view'), getSubscriptionsReportController);
router.post('/expenses', authenticateAdmin, authorize('reports', 'edit'),
  recordAuditLog('create_operating_expense', 'reports', { entityType: 'operatingExpense' }), createOperatingExpenseController);
router.post('/entries', authenticateAdmin, authorize('reports', 'edit'),
  recordAuditLog('create_operating_expense', 'reports', { entityType: 'operatingExpense' }), createOperatingExpenseController);
router.get('/entries', authenticateAdmin, authorize('reports', 'view'), listOperatingEntriesController);

router.patch('/entries/:id', authenticateAdmin, authorize('reports', 'edit'),
  recordAuditLog('edit_operating_entry', 'reports', { entityType: 'operatingExpense' }), changeOperatingEntryController);
router.delete('/entries/:id', authenticateAdmin, authorize('reports', 'edit'),
  recordAuditLog('delete_operating_entry', 'reports', { entityType: 'operatingExpense' }), changeOperatingEntryController);
router.put('/ledger-days/:id', authenticateAdmin, authorize('reports', 'edit'),
  recordAuditLog('update_operating_day', 'reports', { entityType: 'operatingLedgerDay' }), setOperatingDayController);

// Dashboard / KPI summary (requires reports.view)
router.get('/dashboard-kpis', authenticateAdmin, authorize('reports', 'view'), getDashboardKPIsController);
router.get('/kpis', authenticateAdmin, authorize('reports', 'view'), getDashboardKPIsController);

export default router;
