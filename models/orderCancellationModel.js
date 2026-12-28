const mongoose = require('mongoose');
const { Schema } = mongoose;

const cancellation = new Schema({
  tenant: { type: Schema.Types.ObjectId, required: true },
  orderId: { type: String, required: true },
  actor: { type: Schema.Types.ObjectId, required: true },
  orderName: String,
  jobId: String,
  lastCheckedAt: Date,
  status: { type: String, enum: ['submitting', 'processing', 'completed', 'review'], required: true },
  refund: Boolean,
  amount: Number,
  previousRefunded: Number,
  currency: String,
  customerKey: String,
  customerName: String,
  note: String,
  reason: String,
}, { timestamps: true });

cancellation.index({ tenant: 1, orderId: 1 }, { unique: true });
cancellation.index({ status: 1, lastCheckedAt: 1 });
module.exports = mongoose.model('OrderCancellation', cancellation);

