import { bytesToBase64, randomBytes } from "../bytes.js";

const PREFIX = "pqm_";

/**
 * A new merchant token: `pqm_` and 32 random bytes as base64url. It is a secret. Whoever has it can read a merchant's
 * payments and pause links, but can't move money or change where it goes.
 */
export function generateMerchantToken(): string {
  return PREFIX + bytesToBase64(randomBytes(32)).replaceAll("+", "-").replaceAll("/", "_").replace("=", "");
}

/** Checks the format only. */
export function isMerchantToken(value: unknown): value is string {
  return typeof value === "string" && /^pqm_[A-Za-z0-9_-]{43}$/.test(value);
}
