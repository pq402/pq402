/** Checks on untrusted values. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A 32-byte hash or digest in lowercase hex. */
export function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Digits alone, and no more of them than fit in 64 bits. Zero counts. */
export function isWholeNumber(value: unknown): boolean {
  return /^[0-9]{1,20}$/.test(String(value));
}
