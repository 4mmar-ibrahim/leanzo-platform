import { Router } from 'express';
import {
  listPlansPublic,
  listPlansAdmin,
  getPlanById,
  createPlan,
  updatePlan,
  togglePlanStatus,
  deletePlan,
} from '../controllers/subscriptionPlanController.js';
import {
  createCustomerSubscription,
  getMySubscriptions,
  getMySubscriptionById,
  cancelVisitCustomer,
  rescheduleVisitCustomer,
  renewSubscriptionCustomer,
  getAllSubscriptionsAdmin,
  getSubscriptionByIdAdmin,
  updateSubscriptionStatusAdmin,
  deleteCustomerSubscriptionAdmin,
  getAllVisitsAdmin,
  assignTechnicianToVisitAdmin,
  updateVisitStatusAdmin,
  rescheduleVisitAdmin,
  cancelVisitAdmin,
  deleteCancelledVisitAdmin,
  getAllRenewalsAdmin,
  getSubscriptionSettingsHandler,
  updateSubscriptionSettingsHandler,
  getSubscriptionAnalyticsHandler,
  triggerSubscriptionScheduler,
} from '../controllers/subscriptionController.js';
import { authenticateCustomer } from '../middleware/authMiddleware.js';
import { authenticateAdmin, authorize } from '../middleware/adminAuthMiddleware.js';

import { recordAuditLog } from '../middleware/auditMiddleware.js';

const router = Router();

// ==========================================
// 1. Subscription Plans Endpoints
// ==========================================
router.get('/plans', listPlansPublic);
router.get('/plans/admin', authenticateAdmin, authorize('subscriptions', 'view'), listPlansAdmin);
router.get('/admin/plans', authenticateAdmin, authorize('subscriptions', 'view'), listPlansAdmin);
router.get('/plans/:id', getPlanById);
router.post('/plans', authenticateAdmin, authorize('subscriptions', 'edit'), createPlan);
router.post('/admin/plans', authenticateAdmin, authorize('subscriptions', 'edit'), createPlan);
router.put('/plans/:id', authenticateAdmin, authorize('subscriptions', 'edit'), updatePlan);
router.put('/admin/plans/:id', authenticateAdmin, authorize('subscriptions', 'edit'), updatePlan);
router.patch('/plans/:id/status', authenticateAdmin, authorize('subscriptions', 'edit'), togglePlanStatus);
router.patch('/admin/plans/:id/status', authenticateAdmin, authorize('subscriptions', 'edit'), togglePlanStatus);
router.delete('/plans/:id', authenticateAdmin, authorize('subscriptions', 'delete'), deletePlan);
router.delete('/admin/plans/:id', authenticateAdmin, authorize('subscriptions', 'delete'), deletePlan);

// ==========================================
// 2. Customer Subscriptions Endpoints
// ==========================================
router.post('/', authenticateCustomer, createCustomerSubscription);
router.get('/my', authenticateCustomer, getMySubscriptions);
router.get('/my/:id', authenticateCustomer, getMySubscriptionById);
router.post('/visits/:visitId/cancel', authenticateCustomer, cancelVisitCustomer);
router.post('/visits/:visitId/reschedule', authenticateCustomer, rescheduleVisitCustomer);
router.post('/:id/renew', authenticateCustomer, renewSubscriptionCustomer);

// ==========================================
// 3. Admin Subscriptions Management Endpoints
// ==========================================
router.get('/admin/all', authenticateAdmin, authorize('subscriptions', 'view'), getAllSubscriptionsAdmin);
router.get('/admin', authenticateAdmin, authorize('subscriptions', 'view'), getAllSubscriptionsAdmin);
router.get('/all', authenticateAdmin, authorize('subscriptions', 'view'), getAllSubscriptionsAdmin);

router.get('/admin/analytics', authenticateAdmin, authorize('subscriptions', 'view'), getSubscriptionAnalyticsHandler);
router.get('/analytics', authenticateAdmin, authorize('subscriptions', 'view'), getSubscriptionAnalyticsHandler);

router.post('/admin/run-scheduler', authenticateAdmin, authorize('subscriptions', 'edit'), triggerSubscriptionScheduler);
router.post('/run-scheduler', authenticateAdmin, authorize('subscriptions', 'edit'), triggerSubscriptionScheduler);

router.get('/admin/settings', authenticateAdmin, authorize('subscriptions', 'view'), getSubscriptionSettingsHandler);
router.get('/settings', authenticateAdmin, authorize('subscriptions', 'view'), getSubscriptionSettingsHandler);
router.put('/admin/settings', authenticateAdmin, authorize('subscriptions', 'edit'), updateSubscriptionSettingsHandler);
router.put('/settings', authenticateAdmin, authorize('subscriptions', 'edit'), updateSubscriptionSettingsHandler);

router.get('/admin/renewals', authenticateAdmin, authorize('subscriptions', 'view'), getAllRenewalsAdmin);
router.get('/renewals', authenticateAdmin, authorize('subscriptions', 'view'), getAllRenewalsAdmin);

// Admin Visits
router.get('/admin/visits/all', authenticateAdmin, authorize('subscriptions', 'view'), getAllVisitsAdmin);
router.get('/admin/visits', authenticateAdmin, authorize('subscriptions', 'view'), getAllVisitsAdmin);
router.get('/visits/all', authenticateAdmin, authorize('subscriptions', 'view'), getAllVisitsAdmin);
router.get('/visits', authenticateAdmin, authorize('subscriptions', 'view'), getAllVisitsAdmin);

router.put('/admin/visits/:visitId/assign', authenticateAdmin, authorize('subscriptions', 'edit'), assignTechnicianToVisitAdmin);
router.put('/visits/:visitId/assign', authenticateAdmin, authorize('subscriptions', 'edit'), assignTechnicianToVisitAdmin);

router.put('/admin/visits/:visitId/status', authenticateAdmin, authorize('subscriptions', 'edit'), updateVisitStatusAdmin);
router.put('/visits/:visitId/status', authenticateAdmin, authorize('subscriptions', 'edit'), updateVisitStatusAdmin);

router.post('/admin/visits/:visitId/reschedule', authenticateAdmin, authorize('subscriptions', 'edit'), rescheduleVisitAdmin);
router.post('/visits/:visitId/reschedule', authenticateAdmin, authorize('subscriptions', 'edit'), rescheduleVisitAdmin);

router.post('/admin/visits/:visitId/cancel', authenticateAdmin, authorize('subscriptions', 'edit'), cancelVisitAdmin);
router.post('/visits/:visitId/cancel', authenticateAdmin, authorize('subscriptions', 'edit'), cancelVisitAdmin);

// Admin Subscription Detail & Status
router.delete('/admin/visits/:id', authenticateAdmin, authorize('subscriptions', 'delete'),
  recordAuditLog('delete_cancelled_subscription_visit', 'subscriptions', { entityType: 'subscriptionVisit' }), deleteCancelledVisitAdmin);
router.delete('/admin/:id', authenticateAdmin, authorize('subscriptions', 'delete'),
  recordAuditLog('delete_or_cancel_subscription', 'subscriptions', { entityType: 'subscription' }), deleteCustomerSubscriptionAdmin);
router.get('/admin/:id', authenticateAdmin, authorize('subscriptions', 'view'), getSubscriptionByIdAdmin);
router.get('/:id', authenticateAdmin, authorize('subscriptions', 'view'), getSubscriptionByIdAdmin);

router.put('/admin/:id/status', authenticateAdmin, authorize('subscriptions', 'edit'), updateSubscriptionStatusAdmin);
router.put('/:id/status', authenticateAdmin, authorize('subscriptions', 'edit'), updateSubscriptionStatusAdmin);

export default router;
