// models/tenantModel.js
// Tenants (brands/shops) are owned by the pipeline: arch-auth.pipelinecreds.
// This model is a READ-ONLY view of that collection that keeps the shape the
// rest of the app already uses (name, shopDomain, apiVersion, accessToken,
// apiKey, apiSecret).
//
//  - only active brands (is_active true/1) are ever returned
//  - secrets are decrypted on access (never cached) and never serialised
//  - every write path throws
const mongoose = require("mongoose");
const { conn } = require("../config/archAuthDb");
const { decryptSecret } = require("../utils/aesCbc");

const ACTIVE = { $in: [true, 1] };

const tenantSchema = new mongoose.Schema(
  {
    brand_name: String,
    shop_name: String,
    api_version: String,
    access_token: String,
    client_id: String,
    client_secret: String,
    currency: String,
    store_timezone: String,
    brand_tag: String,
    is_active: mongoose.Schema.Types.Mixed,
  },
  {
    strict: false,
    timestamps: false,
    versionKey: false,
    collection: "pipelinecreds",
    toJSON: { transform: publicShape },
    toObject: { transform: publicShape },
  }
);

// Only these ever leave the process.
function publicShape(doc, ret) {
  return {
    _id: ret._id,
    name: ret.brand_name,
    shopDomain: ret.shop_name,
    apiVersion: ret.api_version,
    currency: ret.currency,
    timezone: ret.store_timezone,
    brandTag: ret.brand_tag,
  };
}

tenantSchema.virtual("name").get(function () { return this.brand_name; });
tenantSchema.virtual("shopDomain").get(function () { return this.shop_name; });
tenantSchema.virtual("apiVersion").get(function () { return this.api_version; });
tenantSchema.virtual("timezone").get(function () { return this.store_timezone; });
tenantSchema.virtual("brandTag").get(function () { return this.brand_tag; });
// Decrypted on every read: the pipeline rotates the (expiring) access token.
tenantSchema.virtual("accessToken").get(function () { return decryptSecret(this.access_token); });
tenantSchema.virtual("apiKey").get(function () { return decryptSecret(this.client_id); });
tenantSchema.virtual("apiSecret").get(function () { return decryptSecret(this.client_secret); });

// ---- only active brands are visible ----
function onlyActive() {
  this.where({ is_active: ACTIVE });
}
tenantSchema.pre(["find", "findOne", "countDocuments", "estimatedDocumentCount", "distinct"], onlyActive);

// ---- read-only ----
function readOnly() {
  throw new Error("Tenants are managed in arch-auth.pipelinecreds and are read-only here");
}
tenantSchema.pre("save", readOnly);
tenantSchema.pre("insertMany", readOnly);
tenantSchema.pre(
  [
    "updateOne",
    "updateMany",
    "replaceOne",
    "findOneAndUpdate",
    "findOneAndReplace",
    "findOneAndDelete",
    "deleteOne",
    "deleteMany",
  ],
  { document: true, query: true },
  readOnly
);

const Tenant = conn.model("Tenant", tenantSchema);

/** Map<idString, {name}> for a set of tenant ids (inactive brands are omitted). */
Tenant.namesByIds = async function namesByIds(ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const docs = await Tenant.find({ _id: { $in: unique } }).select("brand_name").lean();
  return new Map(docs.map((d) => [String(d._id), { name: d.brand_name }]));
};

module.exports = Tenant;
module.exports.ACTIVE = ACTIVE;
module.exports.tenantSchema = tenantSchema;
