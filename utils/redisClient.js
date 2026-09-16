const Redis = require("ioredis");

let redis;

// Only attempt a real Redis connection when an explicit REDIS_URL is given.
// (Previously this also triggered on NODE_ENV === "development", which meant
// local dev without a Redis server installed would hang retrying
// redis://localhost:6379 and eventually throw "max retries per request
// limit", blocking login and any other Redis-backed request.)
if (process.env.REDIS_URL) {
  const url = process.env.REDIS_URL;
  console.log(`[Redis] Connecting to ${url}`);

  redis = new Redis(url, {
    // optional config
  });

  redis.on("error", (err) => {
    console.error("[Redis] Error:", err.message);
  });
} else {
  // No REDIS_URL configured — fall back to an in-memory store.
  console.warn(
    "⚠️ [Redis] REDIS_URL not set, falling back to In-Memory Store.",
  );

  const memoryStore = new Map();

  redis = {
    get: async (key) => {
      const item = memoryStore.get(key);
      if (!item) return null;
      if (item.expiry && Date.now() > item.expiry) {
        memoryStore.delete(key);
        return null;
      }
      return item.value;
    },
    set: async (key, value, ...args) => {
      let expiry = null;
      let nx = false;

      // Parse EX (expiry)
      const exIndex = args.indexOf("EX");
      if (exIndex !== -1 && args[exIndex + 1]) {
        expiry = Date.now() + args[exIndex + 1] * 1000;
      }

      // Parse NX (not exists)
      if (args.includes("NX")) {
        nx = true;
      }

      const existing = memoryStore.get(key);
      const isExpired =
        existing && existing.expiry && Date.now() > existing.expiry;

      if (nx && existing && !isExpired) {
        return null; // nx condition failed (key exists and is valid)
      }

      memoryStore.set(key, { value: String(value), expiry });
      return "OK";
    },
    del: async (key) => {
      memoryStore.delete(key);
      return 1;
    },
    on: () => {}, // Mock event listener
  };
}

module.exports = redis;
