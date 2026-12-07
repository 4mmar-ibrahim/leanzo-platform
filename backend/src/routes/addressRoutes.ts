import { Router } from 'express';
import {
  getCustomerAddresses,
  createCustomerAddress,
  updateCustomerAddress,
  setDefaultAddress,
  deleteCustomerAddress,
} from '../controllers/addressController.js';
import { authenticateCustomer, AuthenticatedRequest } from '../middleware/authMiddleware.js';
import { authenticateAdmin, authorize } from '../middleware/adminAuthMiddleware.js';
import { User } from '../models/User.js';
import { CustomerAddress } from '../models/CustomerAddress.js';
import { sendError, sendSuccess } from '../utils/responseHandler.js';

const router = Router();

const adminCustomerAddresses = Router({ mergeParams: true });
adminCustomerAddresses.use(authenticateAdmin, authorize('orders', 'edit'));
adminCustomerAddresses.use(async (req: AuthenticatedRequest, res, next) => {
  try {
    const customer = await User.findById(req.params.customerId);
    if (!customer) {
      sendError(res, 'العميل غير موجود', 404);
      return;
    }
    req.user = customer;
    next();
  } catch (error) {
    next(error);
  }
});
adminCustomerAddresses.get('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    const addresses = await CustomerAddress.find({ customerId: req.user!._id })
      .sort({ isDefault: -1, updatedAt: -1 });
    sendSuccess(res, addresses);
  } catch (error) {
    next(error);
  }
});
adminCustomerAddresses.post('/', createCustomerAddress);
adminCustomerAddresses.patch('/:id', updateCustomerAddress);
adminCustomerAddresses.patch('/:id/default', setDefaultAddress);
adminCustomerAddresses.delete('/:id', deleteCustomerAddress);
router.use('/admin/customers/:customerId', adminCustomerAddresses);

// All address management operations require customer authentication
router.use(authenticateCustomer);

router.get('/', getCustomerAddresses);
router.post('/', createCustomerAddress);
router.patch('/:id', updateCustomerAddress);
router.patch('/:id/default', setDefaultAddress);
router.delete('/:id', deleteCustomerAddress);

export default router;
