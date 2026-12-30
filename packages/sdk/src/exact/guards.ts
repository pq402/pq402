import { readUint } from "../bytes.js";
import type { ExactInstruction } from "./transaction.js";

/** Who is who in a payment. `source` and `destination` are the token accounts of the buyer and the seller. */
export interface PaymentAccounts { feePayer: string; payer: string; source: string; destination: string }

export const MAX_GUARDS = 6;
/** Of Lighthouse's instructions, the only four that wallets need: one or several checks of an account, or of a token account. */
const ACCOUNT = 5, ACCOUNT_MULTI = 6, TOKEN = 9, TOKEN_MULTI = 10;
/** The fields of `AccountInfoAssertion`, in the order of its enum. */
const LAMPORTS = 0, DATA_LENGTH = 1, OWNER = 2, KNOWN_OWNER = 3, DATA_HASH = 8;
/** The fields of `TokenAccountAssertion` that a payment changes. The last two only if a delegate pays. */
const AMOUNT = 2, DELEGATE = 3, DELEGATED_AMOUNT = 6;
const EQUAL = 0;

/**
 * Whether a guard that a wallet added can stay: it reads one account of this payment, and nothing that changes by itself. One that
 * reads the clock or a busy account could pass the simulation and fail a moment later, and the fee payer would pay for that.
 *
 * Every byte has to be understood. The layouts are those of github.com/Jac0xb/lighthouse, programs/lighthouse/src: one byte for the
 * instruction, one for the log level, for several checks their number, and then the checks, in Borsh.
 */
export function isAllowedGuard({ accounts, data }: ExactInstruction, { feePayer, payer, source, destination }: PaymentAccounts): boolean {
  const [account] = accounts;
  const checks = checksOf(data);
  if (accounts.length !== 1 || !checks) return false;
  return checks.every((check) => {
    const [field] = check;
    if (isTokenGuard(data)) return account === source || (account === destination && field !== AMOUNT);
    if (field === LAMPORTS) return account === payer;
    if (field === DATA_HASH) return account === source;
    return account === payer || account === source || account === destination || (account === feePayer && isPlainWallet(check));
  });
}

/** Whether a guard on the paying account checks something that a payment from it changes. One that can't be read counts as such. */
export function readsBalance({ data }: ExactInstruction): boolean {
  const changing = isTokenGuard(data) ? [AMOUNT, DELEGATE, DELEGATED_AMOUNT] : [DATA_HASH];
  return checksOf(data)?.some(([field]) => changing.includes(field!)) ?? true;
}

const isTokenGuard = ([kind]: Uint8Array) => kind === TOKEN || kind === TOKEN_MULTI;

/** The bytes of each check, or null if any byte isn't understood. */
function checksOf(data: Uint8Array): Uint8Array[] | null {
  const [kind, logLevel] = data;
  if (logLevel === undefined || logLevel > 6) return null;
  const isToken = isTokenGuard(data);
  if (!isToken && kind !== ACCOUNT && kind !== ACCOUNT_MULTI) return null;
  const isMulti = kind === ACCOUNT_MULTI || kind === TOKEN_MULTI;
  const count = isMulti ? data[2] ?? 0 : 1;
  if (count < 1 || count > 127) return null;
  const checks: Uint8Array[] = [];
  let offset = isMulti ? 3 : 2;
  while (checks.length < count) {
    const length = isToken ? tokenCheckLength(data, offset) : accountCheckLength(data, offset);
    if (length === 0 || offset + length > data.length) return null;
    checks.push(data.subarray(offset, offset + length));
    offset += length;
  }
  return offset === data.length ? checks : null;
}

/** The checks that Phantom makes of a fee payer: it belongs to the System program and holds no data. Both stay true. */
function isPlainWallet(check: Uint8Array): boolean {
  if (check[check.length - 1] !== EQUAL) return false;
  if (check[0] === DATA_LENGTH) return readUint(check, 1, 8) === 0n;
  if (check[0] === KNOWN_OWNER) return check[1] === 0;
  // The address of the System program is 32 zero bytes.
  return check.subarray(1, 33).every((byte) => byte === 0);
}

const isNumberOperator = (byte: number | undefined) => byte !== undefined && byte <= 7;
const isOperator = (byte: number | undefined) => byte !== undefined && byte <= 1;

/** How many bytes the check at `offset` has, with its field. 0 if it isn't one that is known here. */
function accountCheckLength(data: Uint8Array, offset: number): number {
  switch (data[offset]) {
    case LAMPORTS:
    case DATA_LENGTH:
      return isNumberOperator(data[offset + 9]) ? 10 : 0;
    case OWNER:
      return isOperator(data[offset + 33]) ? 34 : 0;
    case KNOWN_OWNER:
      return data[offset + 1]! <= 8 && isOperator(data[offset + 2]) ? 3 : 0;
    case DATA_HASH: {
      // The hash, and then which bytes it is of: the start and the length.
      const start = compactLength(data, offset + 33);
      const length = start && compactLength(data, offset + 33 + start);
      return length ? 33 + start + length : 0;
    }
    case undefined:
    default:
      return 0;
  }
}

function tokenCheckLength(data: Uint8Array, offset: number): number {
  const optional = (size: number) => {
    const length = data[offset + 1] === 0 ? 3 : data[offset + 1] === 1 ? 3 + size : 0;
    return length && isOperator(data[offset + length - 1]) ? length : 0;
  };
  switch (data[offset]) {
    case 0: // Mint
    case 1: // Owner
      return isOperator(data[offset + 33]) ? 34 : 0;
    case AMOUNT:
    case DELEGATED_AMOUNT:
      return isNumberOperator(data[offset + 9]) ? 10 : 0;
    case 4: // State
      return isNumberOperator(data[offset + 2]) ? 3 : 0;
    case DELEGATE:
    case 7: // CloseAuthority
      return optional(32);
    case 5: // IsNative
      return optional(8);
    case 8: // TokenAccountOwnerIsDerived
      return 1;
    case undefined:
    default:
      return 0;
  }
}

/** The bytes of a LEB128 number. Three are enough for any account, and only the shortest form counts. */
function compactLength(data: Uint8Array, offset: number): number {
  for (let length = 1; length <= 3; length += 1) {
    const byte = data[offset + length - 1];
    if (byte === undefined) return 0;
    if (byte < 128) return length > 1 && byte === 0 ? 0 : length;
  }
  return 0;
}
