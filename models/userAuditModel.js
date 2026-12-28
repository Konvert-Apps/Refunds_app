// models/userAuditModel.js
const mongoose = require('mongoose');
const { Schema, Types } = mongoose;

const UserAuditSchema = new Schema(
  {
    action: {
      type: String,
      enum: [
        'USER_CREATED',
        'USER_DELETED',
        'USER_RESTORED',
        'ORDER_UPDATED',
        'ORDER_CANCELLED',
        'ORDER_CANCELLED_AND_REFUNDED',
        'DRAFT_ORDER_CREATED',
        'DRAFT_ORDER_UPDATED',
        'DRAFT_ORDER_DELETED',
        'DRAFT_ORDER_COMPLETED',
        'DRAFT_ORDER_INVOICE_SENT',
        'ACTIVITY_EXPORTED',
      ],
      required: true,
      index: true,
    },

    // who performed the action
    actor: { type: Types.ObjectId, ref: 'User', required: true, index: true },

    // which user was affected (only user-management actions have one)
    targetUser: {
      type: Types.ObjectId,
      ref: 'User',
      index: true,
      required: function () {
        return String(this.action || '').startsWith('USER_');
      },
    },

    // optional tenant context
    tenant: { type: Types.ObjectId, ref: 'Tenant', default: null, index: true },

    // snapshot data for forensics
    meta: {
      email: String,
      name: String,
      role: String,
      phone: String,
      reason: String, // optional free-text
      orderId: String,
      orderName: String,
      draftOrderId: String,
      draftOrderName: String,
      detail: String, // e.g. 'paid' / 'payment due later', or export filters summary
      rowCount: Number, // ACTIVITY_EXPORTED: rows written to the CSV
    },

    // request context
    ip: String,
    userAgent: String,
    requestId: String, // if you generate one per request
  },
  { timestamps: true }
);

UserAuditSchema.index({ createdAt: -1 });

module.exports = mongoose.model('UserAudit', UserAuditSchema);
