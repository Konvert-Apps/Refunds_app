const express = require('express');
const authController = require('../controllers/authController');
const tenantController = require('../controllers/tenantController');

const router = express.Router();

// Protect routes
router.use(authController.protect);

// Tenants are owned by the pipeline (arch-auth.pipelinecreds): read-only here.
router.get('/', authController.requireCapability('manageTenants'), tenantController.getAllTenants);
router.get('/:id', authController.requireCapability('manageTenants'), tenantController.getTenant);

module.exports = router;
