const express = require("express");
const authController = require("../controllers/authController");
const tenantMiddleware = require("../middlewares/tenantMiddleware");
const draftOrderController = require("../controllers/draftOrderController");

const router = express.Router();

// Needs the draftOrders capability (see utils/roles.js); viewers never see drafts.
router.use(authController.protect);
router.use(authController.requireCapability("draftOrders"));
router.use(tenantMiddleware);

router.route("/").get(draftOrderController.listDraftOrders).post(draftOrderController.createDraftOrder);

// Registered before "/:id" so they are not read as draft ids.
router.get("/lookup/products", draftOrderController.searchProducts);
router.get("/lookup/customers", draftOrderController.searchCustomers);
router.post("/calculate", draftOrderController.calculateDraftOrder);

router
  .route("/:id")
  .get(draftOrderController.getDraftOrder)
  .patch(draftOrderController.updateDraftOrder)
  .delete(draftOrderController.deleteDraftOrder);

router.post("/:id/complete", draftOrderController.completeDraftOrder);
router.post("/:id/invoice", draftOrderController.sendDraftOrderInvoice);
router.get("/:id/timeline", draftOrderController.getDraftOrderTimeline);

module.exports = router;
