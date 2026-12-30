import { base58Decode, base58Encode, decodeFixedBase58 } from "../base58.js";
import {
  bytesToHex,
  concatBytes,
  equalBytes,
  isZeroBytes,
  readUint,
  u16Le,
  u32Le,
  u64Le,
} from "../bytes.js";
import {
  COMPUTE_UNIT_LIMIT,
  CONFIG_MASK_CU_AND_DATA,
  ED25519_TYPED_SIGNATURE_LEN,
  LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
  MAX_TX_V2_BYTES,
  ML_DSA44_PUBLIC_KEY_LEN,
  ML_DSA44_SIGNATURE_LEN,
  ML_DSA44_TYPED_SIGNATURE_LEN,
  SCHEME_ED25519,
  SCHEME_ML_DSA_44,
  SIGNATURE_FEE_LAMPORTS,
  SYSTEM_PROGRAM,
  TX_VERSION_V2,
  U64_MAX,
} from "../constants.js";
import { signMlDsa44, verifyMlDsa44, type MlDsaKeypair } from "../crypto/mldsa.js";
import { findTypedSignerAddress, typedSignerAddressAtBump } from "./address.js";
import { transactionIdHex } from "./txid.js";

export interface TxV2Signer {
  publicKey: Uint8Array;
  secretKey?: Uint8Array;
  bump: number;
  address: Uint8Array;
}

export interface CompiledInstruction {
  programIndex: number;
  accountIndexes: number[];
  data: Uint8Array;
}

export interface TypedSignature {
  scheme: number;
  bump?: number;
  publicKey?: Uint8Array;
  signature: Uint8Array;
}

export interface ParsedTransactionV2 {
  version: number;
  numRequiredSignatures: number;
  numReadonlySignedAccounts: number;
  numReadonlyUnsignedAccounts: number;
  configMask: number;
  lifetimeSpecifier: Uint8Array;
  addresses: Uint8Array[];
  configValues: Uint8Array;
  instructions: CompiledInstruction[];
  message: Uint8Array;
  signatures: TypedSignature[];
  wire: Uint8Array;
}

export interface PaymentTransfer {
  fromIndex: number;
  toIndex: number;
  lamports: bigint;
}

function assertLen(bytes: Uint8Array, length: number, label: string): void {
  if (bytes.length !== length) throw new Error(`${label} must be ${length} bytes`);
}

function typedSignatureLength(scheme: number): number {
  if (scheme === SCHEME_ML_DSA_44) return ML_DSA44_TYPED_SIGNATURE_LEN;
  if (scheme === SCHEME_ED25519) return ED25519_TYPED_SIGNATURE_LEN;
  throw new Error(`Unsupported signature scheme ${scheme}`);
}

export function encodeMlDsaTypedSignature(
  bump: number,
  publicKey: Uint8Array,
  signature: Uint8Array,
): Uint8Array {
  assertLen(publicKey, ML_DSA44_PUBLIC_KEY_LEN, "ML-DSA-44 public key");
  if (signature.length !== ML_DSA44_SIGNATURE_LEN && !isZeroBytes(signature)) {
    throw new Error(`ML-DSA-44 signature must be ${ML_DSA44_SIGNATURE_LEN} bytes`);
  }
  const sig = signature.length === ML_DSA44_SIGNATURE_LEN ? signature : new Uint8Array(ML_DSA44_SIGNATURE_LEN);
  return concatBytes(Uint8Array.of(SCHEME_ML_DSA_44, bump & 0xff), publicKey, sig);
}

export function serializeMessageV2(input: {
  numRequiredSignatures: number;
  numReadonlySignedAccounts: number;
  numReadonlyUnsignedAccounts: number;
  lifetimeSpecifier: Uint8Array;
  addresses: Uint8Array[];
  instructions: CompiledInstruction[];
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
}): Uint8Array {
  assertLen(input.lifetimeSpecifier, 32, "Lifetime specifier");
  if (input.numRequiredSignatures < 1) throw new Error("At least one signature is required");
  if (input.numReadonlySignedAccounts >= input.numRequiredSignatures) {
    throw new Error("Fee payer cannot be readonly");
  }
  if (input.addresses.length > 64) throw new Error("Too many addresses");
  if (input.instructions.length > 64) throw new Error("Too many instructions");

  const parts: Uint8Array[] = [
    Uint8Array.of(
      TX_VERSION_V2,
      input.numRequiredSignatures,
      input.numReadonlySignedAccounts,
      input.numReadonlyUnsignedAccounts,
    ),
    u32Le(CONFIG_MASK_CU_AND_DATA),
    input.lifetimeSpecifier,
    Uint8Array.of(input.instructions.length, input.addresses.length),
  ];
  for (const address of input.addresses) {
    assertLen(address, 32, "Address");
    parts.push(address);
  }
  parts.push(u32Le(input.computeUnitLimit ?? COMPUTE_UNIT_LIMIT));
  parts.push(u32Le(input.loadedAccountsDataSizeLimit ?? LOADED_ACCOUNTS_DATA_SIZE_LIMIT));

  for (const ix of input.instructions) {
    if (ix.data.length > 0xffff) throw new Error("Instruction data exceeds u16");
    parts.push(Uint8Array.of(ix.programIndex, ix.accountIndexes.length));
    parts.push(u16Le(ix.data.length));
  }
  for (const ix of input.instructions) {
    parts.push(Uint8Array.from(ix.accountIndexes));
    parts.push(ix.data);
  }
  return concatBytes(...parts);
}

export function parseTransactionV2(wire: Uint8Array): ParsedTransactionV2 {
  if (wire.length > MAX_TX_V2_BYTES) {
    throw new Error(`Transaction is ${wire.length} bytes; the TxV2 cap is ${MAX_TX_V2_BYTES}`);
  }
  if (wire.length < 1 || wire[0] !== TX_VERSION_V2) {
    throw new Error("Transaction is not TransactionV2 (version byte 0x82)");
  }

  let offset = 0;
  const version = wire[offset++]!;
  const numRequiredSignatures = wire[offset++]!;
  const numReadonlySignedAccounts = wire[offset++]!;
  const numReadonlyUnsignedAccounts = wire[offset++]!;
  const configMask = Number(readUint(wire, offset, 4));
  offset += 4;
  const lifetimeSpecifier = wire.subarray(offset, offset + 32);
  offset += 32;
  const numInstructions = wire[offset++]!;
  const numAddresses = wire[offset++]!;

  const addresses: Uint8Array[] = [];
  for (let i = 0; i < numAddresses; i += 1) {
    addresses.push(wire.subarray(offset, offset + 32));
    offset += 32;
  }

  checkHeader(numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts, numInstructions, addresses);

  const configLen = popcount(configMask) * 4;
  const configValues = wire.subarray(offset, offset + configLen);
  offset += configLen;
  checkConfig(configMask, configValues);

  if (offset + numInstructions * 4 > wire.length) throw new Error("Message ended early");
  const headers: Array<{ programIndex: number; accountCount: number; dataLen: number }> = [];
  for (let i = 0; i < numInstructions; i += 1) {
    headers.push({
      programIndex: wire[offset]!,
      accountCount: wire[offset + 1]!,
      dataLen: Number(readUint(wire, offset + 2, 2)),
    });
    offset += 4;
  }

  const instructions: CompiledInstruction[] = [];
  for (const header of headers) {
    const accountIndexes = [...wire.subarray(offset, offset + header.accountCount)];
    offset += header.accountCount;
    const data = wire.subarray(offset, offset + header.dataLen);
    offset += header.dataLen;
    if ([header.programIndex, ...accountIndexes].some((index) => index >= numAddresses)) {
      throw new Error("An account index is out of range");
    }
    if (header.programIndex === 0) throw new Error("The fee payer cannot be a program");
    instructions.push({ programIndex: header.programIndex, accountIndexes, data });
  }

  const message = wire.subarray(0, offset);
  const signatures: TypedSignature[] = [];
  for (let i = 0; i < numRequiredSignatures; i += 1) {
    if (offset >= wire.length) throw new Error("Typed signatures ended early");
    const scheme = wire[offset]!;
    const length = typedSignatureLength(scheme);
    if (offset + length > wire.length) throw new Error("Typed signature truncated");
    if (scheme === SCHEME_ML_DSA_44) {
      signatures.push({
        scheme,
        bump: wire[offset + 1],
        publicKey: wire.subarray(offset + 2, offset + 2 + ML_DSA44_PUBLIC_KEY_LEN),
        signature: wire.subarray(offset + 2 + ML_DSA44_PUBLIC_KEY_LEN, offset + length),
      });
    } else {
      signatures.push({
        scheme,
        signature: wire.subarray(offset + 1, offset + length),
      });
    }
    offset += length;
  }
  if (offset !== wire.length) throw new Error("Trailing bytes after typed signatures");

  return {
    version,
    numRequiredSignatures,
    numReadonlySignedAccounts,
    numReadonlyUnsignedAccounts,
    configMask,
    lifetimeSpecifier,
    addresses,
    configValues,
    instructions,
    message,
    signatures,
    wire,
  };
}

/** Limits from SIMD-0385. A validator refuses a message that breaks one, whoever signed it. */
function checkHeader(
  signers: number,
  readonlySigned: number,
  readonlyUnsigned: number,
  instructions: number,
  addresses: Uint8Array[],
): void {
  if (signers > 12) throw new Error("Too many signers");
  if (readonlySigned >= signers) throw new Error("Fee payer cannot be readonly");
  if (instructions > 64) throw new Error("Too many instructions");
  if (addresses.length > 64) throw new Error("Too many addresses");
  if (addresses.length < signers + readonlyUnsigned) throw new Error("Too few addresses for the header");
  if (new Set(addresses.map(bytesToHex)).size !== addresses.length) throw new Error("An address appears twice");
}

/** Bits 0 and 1 are one 64-bit priority fee, 2 the compute limit, 3 the data limit, 4 the heap size. */
function checkConfig(mask: number, values: Uint8Array): void {
  if (mask >>> 5 !== 0) throw new Error("Unknown config bit");
  if ((mask & 3) === 1 || (mask & 3) === 2) throw new Error("Half a priority fee");
  if (mask & 16) {
    const heap = Number(readUint(values, values.length - 4, 4));
    if (heap < 32 * 1024 || heap > 256 * 1024 || heap % 1024 !== 0) throw new Error("Bad heap size");
  }
}

function popcount(value: number): number {
  let n = value >>> 0;
  let count = 0;
  while (n) {
    count += n & 1;
    n >>>= 1;
  }
  return count;
}

export function serializeTransactionV2(message: Uint8Array, signatures: Uint8Array[]): Uint8Array {
  const wire = concatBytes(message, ...signatures);
  if (wire.length > MAX_TX_V2_BYTES) {
    throw new Error(`Transaction is ${wire.length} bytes; the TxV2 cap is ${MAX_TX_V2_BYTES}`);
  }
  return wire;
}

export function signerFromKeypair(keypair: MlDsaKeypair): TxV2Signer {
  const derived = findTypedSignerAddress(keypair.publicKey);
  return {
    publicKey: keypair.publicKey,
    secretKey: keypair.secretKey,
    bump: derived.bump,
    address: derived.address,
  };
}

function uniqueAddresses(addresses: Uint8Array[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const address of addresses) {
    if (!out.some((existing) => equalBytes(existing, address))) out.push(address);
  }
  return out;
}

function indexOfAddress(addresses: Uint8Array[], address: Uint8Array): number {
  const index = addresses.findIndex((candidate) => equalBytes(candidate, address));
  if (index < 0) throw new Error("Address missing from transaction");
  return index;
}

/** One recipient of a payment with several. */
export interface PaymentShare {
  payTo: Uint8Array;
  lamports: bigint;
}

/** Several recipients have to be different accounts, and none of them one that already has a role in the payment. */
function checkShares(shares: PaymentShare[], input: { feePayer: Uint8Array; payer: Uint8Array; payTo: Uint8Array; lamports: bigint }): void {
  if (shares.length < 2 || shares.length > 3) throw new Error("A split payment has two or three recipients");
  for (const share of shares) assertLen(share.payTo, 32, "Pay-to");
  const accounts = [input.feePayer, input.payer, SYSTEM_PROGRAM, ...shares.map((share) => share.payTo)];
  if (uniqueAddresses(accounts).length !== accounts.length) {
    throw new Error("The recipients of a split payment must be different, and none can be the payer or the fee payer");
  }
  if (shares.some((share) => share.lamports <= 0n)) throw new Error("Every share must be positive");
  if (!equalBytes(shares[0]!.payTo, input.payTo) || shares.reduce((sum, share) => sum + share.lamports, 0n) !== input.lamports) {
    throw new Error("The shares don't add up to the payment");
  }
}

/**
 * Dual ML-DSA-44 payment: facilitator fee payer (signer 0) + agent payer (signer 1).
 * Zero Ed25519 signers. System Program transfer from agent to payTo.
 *
 * With `splits`, one transfer for each recipient, in that order. `payTo` is the first and `lamports` the total.
 */
export function buildDualSignedPaymentMessage(input: {
  feePayer: Uint8Array;
  payer: Uint8Array;
  payTo: Uint8Array;
  lamports: bigint;
  splits?: PaymentShare[];
  recentBlockhash: Uint8Array | string;
}): { message: Uint8Array; addresses: Uint8Array[]; transfer: PaymentTransfer } {
  if (input.lamports <= 0n) throw new Error("Payment amount must be positive");
  if (input.lamports > U64_MAX) throw new Error("Payment amount exceeds u64");
  const blockhash =
    typeof input.recentBlockhash === "string"
      ? decodeFixedBase58(input.recentBlockhash, 32, "Blockhash")
      : input.recentBlockhash;
  assertLen(input.feePayer, 32, "Fee payer");
  assertLen(input.payer, 32, "Payer");
  assertLen(input.payTo, 32, "Pay-to");
  if (equalBytes(input.feePayer, input.payer)) {
    throw new Error("Fee payer and agent payer must be distinct ML-DSA-44 addresses");
  }

  if (input.splits) checkShares(input.splits, input);
  const shares = input.splits ?? [{ payTo: input.payTo, lamports: input.lamports }];

  const addresses = uniqueAddresses([input.feePayer, input.payer, ...shares.map((share) => share.payTo), SYSTEM_PROGRAM]);
  const fromIndex = indexOfAddress(addresses, input.payer);
  const toIndex = indexOfAddress(addresses, input.payTo);
  const programIndex = indexOfAddress(addresses, SYSTEM_PROGRAM);

  const message = serializeMessageV2({
    numRequiredSignatures: 2,
    numReadonlySignedAccounts: 0,
    numReadonlyUnsignedAccounts: 1,
    lifetimeSpecifier: blockhash,
    addresses,
    instructions: shares.map((share) => ({
      programIndex,
      accountIndexes: [fromIndex, indexOfAddress(addresses, share.payTo)],
      data: concatBytes(u32Le(2), u64Le(share.lamports)),
    })),
  });

  return { message, addresses, transfer: { fromIndex, toIndex, lamports: shares[0]!.lamports } };
}

export function unsignedTypedSignatures(signers: TxV2Signer[]): Uint8Array[] {
  return signers.map((signer) =>
    encodeMlDsaTypedSignature(signer.bump, signer.publicKey, new Uint8Array(ML_DSA44_SIGNATURE_LEN)),
  );
}

export function signTransactionV2Message(
  message: Uint8Array,
  signers: TxV2Signer[],
  options?: { deterministic?: boolean },
): Uint8Array {
  const encoded = signers.map((signer) => {
    if (!signer.secretKey) throw new Error("Missing secret key for TransactionV2 signer");
    const signature = signMlDsa44(message, signer.secretKey, {
      context: signer.address,
      deterministic: options?.deterministic,
    });
    if (!verifyMlDsa44(signature, message, signer.publicKey, { context: signer.address })) {
      throw new Error("ML-DSA-44 self-check failed");
    }
    return encodeMlDsaTypedSignature(signer.bump, signer.publicKey, signature);
  });
  return serializeTransactionV2(message, encoded);
}

export function attachSignature(
  wire: Uint8Array,
  signerIndex: number,
  signer: TxV2Signer,
  options?: { deterministic?: boolean },
): Uint8Array {
  const parsed = parseTransactionV2(wire);
  if (signerIndex < 0 || signerIndex >= parsed.signatures.length) {
    throw new Error("Signer index out of range");
  }
  if (!signer.secretKey) throw new Error("Missing secret key");
  const signature = signMlDsa44(parsed.message, signer.secretKey, {
    context: signer.address,
    deterministic: options?.deterministic,
  });
  const encoded = parsed.signatures.map((existing, index) => {
    if (index === signerIndex) {
      return encodeMlDsaTypedSignature(signer.bump, signer.publicKey, signature);
    }
    if (existing.scheme !== SCHEME_ML_DSA_44 || !existing.publicKey || existing.bump === undefined) {
      throw new Error("PQ402 TransactionV2 payments require ML-DSA-44 typed signatures");
    }
    return encodeMlDsaTypedSignature(existing.bump, existing.publicKey, existing.signature);
  });
  return serializeTransactionV2(parsed.message, encoded);
}

export function verifyTypedSignature(parsed: ParsedTransactionV2, index: number): boolean {
  const typed = parsed.signatures[index];
  const address = parsed.addresses[index];
  if (!typed || !address) return false;
  if (typed.scheme !== SCHEME_ML_DSA_44 || !typed.publicKey || typed.bump === undefined) return false;
  if (isZeroBytes(typed.signature)) return false;
  let derived: Uint8Array;
  try {
    derived = typedSignerAddressAtBump(typed.publicKey, typed.bump);
  } catch {
    return false;
  }
  if (!equalBytes(derived, address)) return false;
  return verifyMlDsa44(typed.signature, parsed.message, typed.publicKey, { context: address });
}

export function findSystemTransfer(parsed: ParsedTransactionV2): PaymentTransfer | null {
  for (const ix of parsed.instructions) {
    const program = parsed.addresses[ix.programIndex];
    if (!program || !equalBytes(program, SYSTEM_PROGRAM)) continue;
    if (ix.data.length !== 12) continue;
    if (readUint(ix.data, 0, 4) !== 2n) continue;
    if (ix.accountIndexes.length < 2) continue;
    return {
      fromIndex: ix.accountIndexes[0]!,
      toIndex: ix.accountIndexes[1]!,
      lamports: readUint(ix.data, 4, 8),
    };
  }
  return null;
}

/**
 * True only when the message is byte-for-byte the canonical PQ402 payment: one
 * System transfer from payer to payTo, or one for each of `splits`, with the
 * standard compute limits. The facilitator co-signs as fee payer, so it must never sign anything else.
 */
export function isCanonicalPaymentMessage(
  parsed: ParsedTransactionV2,
  payment: { feePayer: Uint8Array; payer: Uint8Array; payTo: Uint8Array; lamports: bigint; splits?: PaymentShare[] },
): boolean {
  const expected = buildDualSignedPaymentMessage({ ...payment, recentBlockhash: parsed.lifetimeSpecifier });
  return equalBytes(expected.message, parsed.message);
}

export function computeTransactionId(wireOrMessage: Uint8Array): string {
  if (wireOrMessage[0] === TX_VERSION_V2 && wireOrMessage.length > 100) {
    try {
      return transactionIdHex(parseTransactionV2(wireOrMessage).message);
    } catch {
      return transactionIdHex(wireOrMessage);
    }
  }
  return transactionIdHex(wireOrMessage);
}

export function estimateDualSignedPaymentSize(payToDistinct: boolean): number {
  const addressCount = payToDistinct ? 4 : 3;
  const message =
    1 + 3 + 4 + 32 + 1 + 1 + addressCount * 32 + 8 + 4 + 2 + 12;
  return message + 2 * ML_DSA44_TYPED_SIGNATURE_LEN;
}

export function requiredFeeLamports(signatureCount = 2): bigint {
  return SIGNATURE_FEE_LAMPORTS * BigInt(signatureCount);
}

export function addressBase58(bytes: Uint8Array): string {
  return base58Encode(bytes);
}

export function addressBytes(value: string): Uint8Array {
  return decodeFixedBase58(value, 32, "Address");
}

export { base58Decode };
