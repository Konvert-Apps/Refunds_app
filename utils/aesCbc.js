// utils/aesCbc.js
// Decrypts the secrets stored in arch-auth.pipelinecreds.
// Scheme (written by the pipeline): aes-256-cbc, value = base64(iv):base64(ciphertext),
// key = PASSWORD_AES_KEY as UTF-8, zero-padded to 32 bytes.
const crypto = require("crypto");

const KEY_BYTES = 32;

function deriveKey(passphrase) {
  if (!passphrase) {
    throw new Error("PASSWORD_AES_KEY is not set (needed to decrypt tenant credentials)");
  }
  const raw = Buffer.from(String(passphrase), "utf8");
  if (raw.length > KEY_BYTES) {
    throw new Error(`PASSWORD_AES_KEY is ${raw.length} bytes; expected at most ${KEY_BYTES}`);
  }
  const key = Buffer.alloc(KEY_BYTES); // zero padded
  raw.copy(key);
  return key;
}

let cachedKey = null;
const getKey = () => (cachedKey ||= deriveKey(process.env.PASSWORD_AES_KEY));

/** Throws early (at boot) if the key is missing/invalid. */
function assertKeyConfigured() {
  getKey();
}

/**
 * Returns the plaintext, or null when the value is empty or cannot be decrypted.
 * Never logs the value or the key.
 */
function decryptSecret(value, key = null) {
  if (!value || typeof value !== "string") return null;
  const sep = value.indexOf(":");
  if (sep <= 0) return null;
  try {
    const iv = Buffer.from(value.slice(0, sep), "base64");
    const data = Buffer.from(value.slice(sep + 1), "base64");
    const decipher = crypto.createDecipheriv("aes-256-cbc", key || getKey(), iv);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch (e) {
    console.warn("[aesCbc] could not decrypt a stored credential:", e.code || e.message);
    return null;
  }
}

/** Counterpart used by tests (and nothing else in the app). */
function encryptSecret(plain, key, iv = crypto.randomBytes(16)) {
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return `${iv.toString("base64")}:${data.toString("base64")}`;
}

module.exports = { deriveKey, assertKeyConfigured, decryptSecret, encryptSecret };
