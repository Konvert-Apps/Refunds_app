// scripts/migrateTenantIds.js
// One-off: remap references to the OLD app tenants (refunds_app.tenants) onto the
// pipeline tenants (arch-auth.pipelinecreds), matching on shop domain.
//
//   node scripts/migrateTenantIds.js            # dry run (default)
//   node scripts/migrateTenantIds.js --apply    # write
//
// Never deletes anything. The old `tenants` collection is left untouched.
// Idempotent: once remapped, a second run finds nothing to change.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

// [collection, field] pairs that hold a tenant id.
const REFERENCES = [
  ["users", "storeId"],
  ["refundstats", "tenant"],
  ["pendingrefunds", "tenant"],
  ["refundrules", "tenant"],
  ["useraudits", "tenant"],
];

/**
 * Pure: match old tenants to pipelinecreds docs by shop domain.
 * Returns { mapping: Map<oldId,newId>, unmatched: [{id,name,shopDomain}], noop: number }.
 */
function buildMapping(oldTenants, newTenants) {
  const byShop = new Map();
  for (const t of newTenants) byShop.set(String(t.shop_name || "").trim().toLowerCase(), t);
  const mapping = new Map();
  const unmatched = [];
  let noop = 0;
  for (const old of oldTenants) {
    const shop = String(old.shopDomain || "").trim().toLowerCase().replace(/\.myshopify\.com$/, "");
    const target = byShop.get(shop);
    if (!target) unmatched.push({ id: String(old._id), name: old.name, shopDomain: old.shopDomain });
    else if (String(target._id) === String(old._id)) noop += 1;
    else mapping.set(String(old._id), target._id);
  }
  return { mapping, unmatched, noop };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const uri = process.env.DATABASE.replace("<db_password>", process.env.DATABASE_PASSWORD);
  const appConn = await mongoose.createConnection(uri).asPromise();
  const { tenantsDbUri, tenantsDbName } = require("../config/archAuthDb");
  const archConn = await mongoose
    .createConnection(tenantsDbUri(), { dbName: tenantsDbName() })
    .asPromise();

  try {
    const oldTenants = await appConn.db.collection("tenants").find({}).toArray();
    const newTenants = await archConn.db.collection("pipelinecreds").find({}).toArray();
    const { mapping, unmatched, noop } = buildMapping(oldTenants, newTenants);

    console.log(`old tenants: ${oldTenants.length}, pipelinecreds: ${newTenants.length}`);
    for (const [o, n] of mapping) {
      const old = oldTenants.find((t) => String(t._id) === o);
      console.log(`  ${old.name} (${old.shopDomain}): ${o} -> ${n}`);
    }
    if (noop) console.log(`  ${noop} tenant(s) already use the pipelinecreds id`);
    // Old tenants with no pipelinecreds counterpart keep pointing at their old id
    // (they become invisible: that brand is not active in the pipeline). Show what
    // would be orphaned so the decision is informed.
    let orphaned = 0;
    for (const u of unmatched) {
      const counts = [];
      for (const [coll, field] of REFERENCES) {
        const n = await appConn.db.collection(coll).countDocuments({ [field]: new mongoose.Types.ObjectId(u.id) });
        if (n) counts.push(`${coll}.${field}=${n}`);
        orphaned += n;
      }
      console.warn(`  NO MATCH: ${u.name} (${u.shopDomain}) ${u.id} -> ${counts.join(", ") || "no references"}`);
    }
    if (orphaned && apply && !process.argv.includes("--allow-unmatched")) {
      console.error(
        `\nRefusing to apply: ${orphaned} record(s) belong to old tenants that have no pipelinecreds match.` +
          "\nRe-run with --apply --allow-unmatched to remap the matched tenants and leave those as they are."
      );
      process.exitCode = 1;
      return;
    }

    for (const [coll, field] of REFERENCES) {
      let total = 0;
      for (const [oldId, newId] of mapping) {
        const filter = { [field]: new mongoose.Types.ObjectId(oldId) };
        if (apply) {
          const r = await appConn.db.collection(coll).updateMany(filter, { $set: { [field]: newId } });
          total += r.modifiedCount;
        } else {
          total += await appConn.db.collection(coll).countDocuments(filter);
        }
      }
      console.log(`${apply ? "updated" : "would update"} ${total} in ${coll}.${field}`);
    }

    if (apply) {
      try {
        const redis = require("../utils/redisClient");
        for (const oldId of mapping.keys()) await redis.del(`refundRules:${oldId}`);
        console.log("cleared cached refund rules for old tenant ids");
        redis.quit && (await redis.quit());
      } catch (e) {
        console.warn("redis cache clear skipped:", e.message);
      }
    } else {
      console.log("\nDry run only. Re-run with --apply to write.");
    }
  } finally {
    await appConn.close();
    await archConn.close();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(process.exitCode || 0))
    .catch((e) => {
      console.error("migration failed:", e.message);
      process.exit(1);
    });
}

module.exports = { buildMapping, REFERENCES };
