import { Router } from 'express';
import {
  createBooking,
  editBookingServices,
  calculateBookingPriceHandler,
  getCustomerBookings,
  getBookingById,
  trackOrderPublic,
  submitBookingReview,
  getAllBookingsAdmin,
  updateBookingStatus,
  undoBookingCancellation,
  updateBookingNotes,
  assignTechnicianToBooking,
  deleteBookingAdmin,
  cancelBookingCustomer,
  rescheduleBookingCustomer,
} from '../controllers/bookingController.js';
import { authenticateCustomer, optionalCustomerAuth } from '../middleware/authMiddleware.js';
import { authenticateAdmin, authorize } from '../middleware/adminAuthMiddleware.js';
import { recordAuditLog } from '../middleware/auditMiddleware.js';

const router = Router();

// Price calculation endpoint (Public, authoritative server-side calculation)
router.post('/calculate-price', calculateBookingPriceHandler);

// Customer booking endpoints
router.post('/', optionalCustomerAuth, createBooking);
router.post('/admin/create', authenticateAdmin, authorize('orders', 'edit'), createBooking);
router.get('/my', authenticateCustomer, getCustomerBookings);
router.patch('/:id/services', optionalCustomerAuth, editBookingServices);
router.post('/:id/review', optionalCustomerAuth, submitBookingReview);
router.get('/track/:id', optionalCustomerAuth, trackOrderPublic);
router.post(['/:id/cancel', '/cancel/:id'], optionalCustomerAuth, cancelBookingCustomer);
router.post(['/:id/reschedule', '/reschedule/:id'], optionalCustomerAuth, rescheduleBookingCustomer);

// Admin Booking & Order management endpoints (Registered BEFORE /:id wildcard)
router.get('/admin/all', authenticateAdmin, authorize('orders', 'view'), getAllBookingsAdmin);
router.get('/admin/:id', authenticateAdmin, authorize('orders', 'view'), getBookingById);
router.put('/admin/:id/status', authenticateAdmin, authorize('orders', 'status'), recordAuditLog('update_order_status', 'orders'), updateBookingStatus);
router.post('/admin/:id/undo-cancellation', authenticateAdmin, authorize('orders', 'edit'),
  recordAuditLog('undo_order_cancellation', 'orders'), undoBookingCancellation);
router.patch('/admin/:id/services', authenticateAdmin, authorize('orders', 'edit'), recordAuditLog('edit_booking_services', 'orders'), editBookingServices);
router.patch('/admin/:id/notes', authenticateAdmin, authorize('orders', 'edit'), recordAuditLog('update_order_notes', 'orders'), updateBookingNotes);
router.put('/admin/:id/assign', authenticateAdmin, authorize('orders', 'assign'), recordAuditLog('assign_technician', 'orders'), assignTechnicianToBooking);
router.post(['/admin/:id/reschedule', '/admin/reschedule/:id'], authenticateAdmin, authorize('orders', 'edit'), recordAuditLog('reschedule_order', 'orders'), rescheduleBookingCustomer);
router.delete('/admin/:id', authenticateAdmin, authorize('orders', 'delete'), recordAuditLog('delete_order', 'orders'), deleteBookingAdmin);

// Fallback / root endpoints
router.get('/', authenticateAdmin, authorize('orders', 'view'), getAllBookingsAdmin);
router.get('/:id', authenticateCustomer, getBookingById);
router.put('/:id/status', authenticateAdmin, authorize('orders', 'status'), recordAuditLog('update_order_status', 'orders'), updateBookingStatus);
router.delete('/:id', authenticateAdmin, authorize('orders', 'delete'), recordAuditLog('delete_order', 'orders'), deleteBookingAdmin);

export default router;

