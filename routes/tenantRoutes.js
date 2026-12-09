const express = require('express');
const authController = require('../controllers/authController');
const tenantController = require('../controllers/tenantController');
const tenantMiddleware = require('../middlewares/tenantMiddleware');

const router = express.Router();

// Protect routes
router.use(authController.protect);

// Optional: for per-tenant context on non-admin ops
// router.use(tenantMiddleware);

router
  .route('/')
  .get(
    authController.requireCapability('manageTenants'),
    tenantController.getAllTenants
  )
  .post(
    authController.requireCapability('manageTenants'),
    tenantController.createTenant
  );

router
  .route('/:id')
  .get(
    authController.requireCapability('manageTenants'),
    tenantController.getTenant
  )
  .patch(
    authController.requireCapability('manageTenants'),
    tenantController.updateTenant
  )
  .delete(
    authController.requireCapability('manageTenants'),
    tenantController.deleteTenant
  );

module.exports = router;
