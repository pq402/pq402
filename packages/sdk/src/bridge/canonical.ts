import { bytesToHex, concatBytes, utf8ToBytes } from "../bytes.js";
import { blake3Hash } from "../crypto/hash.js";

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    // No prototype, so a key named __proto__ is signed like any other.
    const out = Object.create(null) as Record<string, unknown>;
    for (const [key, nested] of entries) out[key] = sortValue(nested);
    return out;
  }
  return value;
}

export function canonicalBytes(domain: string, value: unknown): Uint8Array {
  return concatBytes(utf8ToBytes(domain), Uint8Array.of(0), utf8ToBytes(canonicalJson(value)));
}

export function canonicalHashHex(domain: string, value: unknown): string {
  return bytesToHex(blake3Hash(canonicalBytes(domain, value)));
}
