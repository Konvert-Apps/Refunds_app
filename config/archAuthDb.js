// config/archAuthDb.js
// Second mongoose connection to the pipeline's `arch-auth` database (same cluster,
// same credentials). The app only READS from it (tenant credentials).
//
// The connection object exists immediately so models can be compiled on it, but it
// is only opened by connectArchAuth() (server boot / scripts). Until then queries
// are buffered, and tests that never open it never touch the network.
const mongoose = require("mongoose");

const conn = mongoose.createConnection();

// Tenants live on their own cluster (TENANTS_DATABASE); users/refunds stay on DATABASE.
function tenantsDbUri() {
  const uri = process.env.TENANTS_DATABASE;
  if (!uri) throw new Error("TENANTS_DATABASE is not set (connection string for the tenants database)");
  return String(uri).replace("<db_password>", process.env.DATABASE_PASSWORD || "");
}
const tenantsDbName = () => process.env.ARCH_AUTH_DB || "arch-auth";

let opening = null;
function connectArchAuth() {
  if (!opening) {
    opening = conn
      .openUri(tenantsDbUri(), { dbName: tenantsDbName(), maxPoolSize: 3 })
      .then((c) => {
        console.log("Mongoose connected to arch-auth");
        return c;
      })
      .catch((err) => {
        opening = null;
        console.error("arch-auth connection error:", err.message);
        throw err;
      });
  }
  return opening;
}

module.exports = { conn, connectArchAuth, tenantsDbUri, tenantsDbName };
