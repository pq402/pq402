/** Reading what a visitor pasted, in the browser, before anything is sent. */
export const BATCH_LIMIT = 25;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function decode(text: string): { value: bigint; bytes: number } | null {
  if (!/^[1-9A-HJ-NP-Za-km-z]{1,100}$/.test(text)) return null;
  let value = 0n;
  for (const c of text) value = value * 58n + BigInt(ALPHABET.indexOf(c));
  const hex = value ? value.toString(16) : '';
  return { value, bytes: Math.ceil(hex.length / 2) + /^1*/.exec(text)![0].length };
}

/** The 256 bits of an address, or null if it isn't 32 bytes of base58. */
export function bitsOf(address: string): string | null {
  const read = decode(address);
  return read?.bytes === 32 ? read.value.toString(2).padStart(256, '0') : null;
}

const split = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

/** Shapes a wallet exports its secret in: 64 bytes as base58, hex or a list of numbers, or 12 or more words. */
export function looksSecret(text: string): boolean {
  if (/(?:\d{1,3}[\s,]+){31}\d{1,3}/.test(text)) return true;
  if (/(?:(?<![A-Za-z0-9])[a-z]{3,8}[\s,]+){11}[a-z]{3,8}(?![A-Za-z0-9])/.test(text)) return true;
  return split(text).some((part) => {
    const bare = part.replace(/^[^0-9A-Za-z]+|[^0-9A-Za-z]+$/g, '');
    return /^(0x)?([0-9a-f]{64}){1,2}$/i.test(bare) || decode(bare)?.bytes === 64;
  });
}

export const SECRET = 'That looks like a secret key or a seed phrase, so nothing was sent. Delete it from this box, and paste only public addresses.';

/** The addresses to send, or what to fix. Never repeats what was pasted. */
export function readBatch(text: string): { addresses: string[] } | { error: string } {
  if (looksSecret(text)) return { error: SECRET };
  const addresses = split(text);
  if (!addresses.length) return { error: 'Paste at least one address first.' };
  if (addresses.length > BATCH_LIMIT) return { error: `That’s ${addresses.length} addresses. Check up to ${BATCH_LIMIT} at a time.` };
  const bad = addresses.flatMap((address, i) => (bitsOf(address) ? [] : [i + 1]));
  if (bad.length) return { error: notAddresses(bad) };
  return { addresses };
}

export function notAddresses(positions: number[]): string {
  const last = positions.at(-1);
  return positions.length === 1
    ? `Entry ${last} isn’t a Solana address, so nothing was checked. An address has 32 to 44 letters and numbers.`
    : `Entries ${positions.slice(0, -1).join(', ')} and ${last} aren’t Solana addresses, so nothing was checked. An address has 32 to 44 letters and numbers.`;
}

export const countEntries = (text: string) => split(text).length;
