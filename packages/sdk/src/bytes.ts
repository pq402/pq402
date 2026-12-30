const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8ToBytes(value: string): Uint8Array {
  return textEncoder.encode(value);
}

export function bytesToUtf8(value: Uint8Array): string {
  return textDecoder.decode(value);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function hexToBytes(hex: string): Uint8Array {
  if (typeof hex !== "string") throw new Error(`Invalid hex string: ${typeof hex}`);
  const normalized = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (normalized.length % 2 !== 0 || /[^0-9a-fA-F]/.test(normalized)) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Drops every `char` from the end. A regex such as /=+$/ takes quadratic time on a long run in the middle. */
export function trimEndChar(value: string, char: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === char) end -= 1;
  return value.slice(0, end);
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Base64 text in the alphabet of base64url, without padding. */
export const base64ToUrl = (value: string) => trimEndChar(value.replace(/\+/g, "-").replace(/\//g, "_"), "=");
export const bytesToBase64Url = (bytes: Uint8Array) => base64ToUrl(bytesToBase64(bytes));

export function base64ToBytes(value: string): Uint8Array {
  // It may come from parsed JSON, and Buffer.from also takes objects.
  if (typeof value !== "string") throw new TypeError("Expected a base64 string");
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(value, "base64"));
  }
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** A number as `length` bytes, the lowest first. Cut short, it would be another account, count or amount, so one that doesn't fit is refused. */
function toLe(value: number | bigint, length: number): Uint8Array {
  const from = (byte: number) => BigInt(value) >> BigInt(8 * byte);
  if ((typeof value === "number" && !Number.isInteger(value)) || from(length)) throw new Error(`${value} doesn't fit in u${8 * length}`);
  return Uint8Array.from({ length }, (_, i) => Number(from(i) & 0xffn));
}

export const u8 = (value: number) => toLe(value, 1);
export const u16Le = (value: number) => toLe(value, 2);
export const u32Le = (value: number) => toLe(value, 4);
export const u64Le = (value: bigint) => toLe(value, 8);

/** Reads `length` bytes as a number, the lowest first. A byte past the end counts as zero. */
export function readUint(bytes: Uint8Array, offset: number, length: number): bigint {
  let value = 0n;
  for (let i = length - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(bytes[offset + i] ?? 0);
  return value;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

export function isZeroBytes(bytes: Uint8Array): boolean {
  for (const byte of bytes) {
    if (byte !== 0) return false;
  }
  return true;
}
