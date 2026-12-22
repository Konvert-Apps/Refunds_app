const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const Tenant = require('../models/tenantModel');

// Tenants are owned by the pipeline (arch-auth.pipelinecreds); this app only reads them.
// Responses are serialised through the model's toJSON, which exposes no credentials.

// GET /api/v1/tenants  (active brands only)
exports.getAllTenants = catchAsync(async (req, res) => {
  const limit = Math.max(1, Math.min(500, parseInt(req.query?.limit, 10) || 200));
  const docs = await Tenant.find({}).sort({ brand_name: 1 }).limit(limit);
  res.status(200).json({ status: 'success', results: docs.length, data: { data: docs } });
});

// GET /api/v1/tenants/:id
exports.getTenant = catchAsync(async (req, res, next) => {
  const doc = await Tenant.findById(req.params.id);
  if (!doc) return next(new AppError('No tenant found with that id', 404));
  res.status(200).json({ status: 'success', data: { data: doc } });
});
