const express = require('express');
const authController = require('./../controllers/authController');
const userAuditController = require('./../controllers/userAuditController');
const tenantMiddleware = require('./../middlewares/tenantMiddleware');

const router = express.Router();

// Protect everything
router.use(authController.protect);
// Viewing audits needs the viewAudit capability (see utils/roles.js)
router.use(authController.requireCapability('viewAudit'));
// Resolve tenant: multi-store roles via x-tenant-id; everyone else is bound to their own store
router.use(tenantMiddleware);

router.get('/', userAuditController.listAudits);
// Delete audits (platform_admin only). Tenant scoping via middleware; x-tenant-id=ALL allows cross-tenant delete.
router.delete('/', authController.requireCapability('maintenance'), userAuditController.deleteAudits);

module.exports = router;
