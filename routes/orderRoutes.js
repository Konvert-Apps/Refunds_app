const express = require('express');
const { getOrders, refundOrderByPhone,approvePendingRefund, denyPendingRefund, bulkPreviewRefunds, addOrderComment } = require('../controllers/refundsController');
const { getOrderTimeline } = require('../controllers/orderTimelineController');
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

router.route('/refund')
  .post(
    secure,
    canRefund,
    buildRefundContext,
    applyRefundRules,
    refundOrderByPhone
  );
  
router.post('/refund/preview/bulk', secure, bulkPreviewRefunds);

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