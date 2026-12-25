const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX = new Map<string, number>([...ALPHABET].map((char, i) => [char, i]));

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";

  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;

  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i]!;
    for (let j = 0; j < digits.length; j += 1) {
      const value = digits[j]! * 256 + carry;
      digits[j] = value % 58;
      carry = (value / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }

  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) out += ALPHABET[digits[i]!];
  return out;
}

export function base58Decode(value: string): Uint8Array {
  if (value.length === 0) return new Uint8Array();

  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;

  const bytes: number[] = [];
  for (let i = zeros; i < value.length; i += 1) {
    const digit = INDEX.get(value[i]!);
    if (digit === undefined) throw new Error(`Invalid base58 character: ${value[i]}`);
    let carry = digit;
    for (let j = 0; j < bytes.length; j += 1) {
      const next = bytes[j]! * 58 + carry;
      bytes[j] = next & 0xff;
      carry = next >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[zeros + bytes.length - 1 - i] = bytes[i]!;
  }
  return out;
}

export function decodeFixedBase58(value: string, length: number, label: string): Uint8Array {
  const bytes = base58Decode(value);
  if (bytes.length !== length) {
    throw new Error(`${label} must decode to ${length} bytes`);
  }
  return bytes;
}
