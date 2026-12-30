const express = require('express');
const { getOrders, refundOrderByPhone,approvePendingRefund, denyPendingRefund, bulkPreviewRefunds, addOrderComment } = require('../controllers/refundsController');
const { getOrderTimeline } = require('../controllers/orderTimelineController');
const support = require('../controllers/orderSupportController');
const { listPendingRefunds } = require('../controllers/refundsController');
const { buildRefundContext, applyRefundRules} = require("../middlewares/rules");
const authController = require('../controllers/authController');
const tenantMiddleware = require('../middlewares/tenantMiddleware');
const router = express.Router();

// Apply auth + tenant context only to this router's endpoints
const secure = [authController.protect, tenantMiddleware];

const canRefund = authController.requireCapability('refund');
const canApprove = authController.requireCapability('approveRefund');


router.route('/orders').get(secure, getOrders);

router.post('/orders/:orderId/comment', secure, canRefund, addOrderComment);

// Read-only Shopify order timeline (Admin GraphQL Order.events)
router.get('/orders/:orderId/timeline', secure, getOrderTimeline);
router.get('/orders/:orderId/support', secure, support.getSupport);
router.get('/orders/:orderId/history', secure, support.getHistory);
router.get('/orders/:orderId/cashback', secure, support.getLedger);
router.get('/orders/:orderId/duplicate', secure, authController.requireCapability('draftOrders'), support.duplicate);
// Note edits are open to the support role; support.edit requires `refund` for shipping details.
router.patch('/orders/:orderId', secure, authController.requireCapability('editOrderNote'), support.edit);
// Cancelling without a refund is open to `cancelOrder`; support.prepareCancellation requires `refund` for cancel + refund.
router.post('/orders/:orderId/cancel', secure, authController.requireAnyCapability('refund', 'cancelOrder'), support.prepareCancellation,
  buildRefundContext, applyRefundRules, refundOrderByPhone);
router.post('/orders/:orderId/cancel/retry', secure, canRefund, support.retryCancellation);

router.route('/refund')
  .post(
    secure,
    canRefund,
    buildRefundContext,
    applyRefundRules,
    refundOrderByPhone
  );
  
router.post('/refund/preview/bulk', secure, bulkPreviewRefunds);
router.get('/refund/pending', secure, canApprove, listPendingRefunds);

router.post(
  '/refund/:pendingId/approve',
  secure,
  canApprove,
  approvePendingRefund
);

router.post(
  '/refund/:pendingId/deny',
  secure,
  canApprove,
  denyPendingRefund
);


module.exports = router;
