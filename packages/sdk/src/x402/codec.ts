import { base64ToBytes, bytesToBase64, bytesToUtf8, utf8ToBytes } from "../bytes.js";

export function encodeHeaderJson(value: unknown): string {
  return bytesToBase64(utf8ToBytes(JSON.stringify(value)));
}

export function decodeHeaderJson<T>(value: string): T {
  return JSON.parse(bytesToUtf8(base64ToBytes(value))) as T;
}
