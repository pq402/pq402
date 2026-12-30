// Built as a file of its own, which the framework subpaths share. The rest comes from the package's main entry.
import {
  base58Encode,
  bridgeAuthorizationBytes,
  base64ToBytes,
  blake3Hash,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  canonicalJson,
  deliveryReceiptBytes,
  findTypedSignerAddress,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_RECEIPT_PROOF,
  ML_DSA44_PUBLIC_KEY_LEN,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  RECEIPT_PROOF_CONTEXT,
  receiptProofBytes,
  verifyMlDsa44,
  verifyMlDsa65,
  verifyReceipt,
  type BridgeAuthorizationFields,
  type DeliveryReceiptFields,
  type PaymentStore,
  type ReceiptProblem,
  type SignedDeliveryReceipt,
  type VerifyReceiptOptions,
} from "../index.js";
import { checkBasePath, withBasePath } from "../middleware/request-url.js";
import { HOSTED_RECEIPT_PUBLIC_KEY } from "./hosted-key.js";

export interface RequireReceiptOptions extends Pick<VerifyReceiptOptions, "trustedKeys" | "maxAgeSeconds" | "order"> {
  /**
   * This server's public origin, such as `https://example.com`. A proof is made for one URL. If the address came from the
   * request's `Host` header, another site could pass on a proof that was made for it.
   */
  origin: string;
  /**
   * The start of the path, if your framework or proxy takes it out before the request gets here. In Next.js, the `basePath`
   * of `next.config`, such as `/shop`. The proof is made for the URL that buyers call.
   */
  basePath?: string;
  /** Your address. The hosted facilitator signs receipts for every seller, so without this, any payment would do. */
  payTo: string;
  /** Such as `solana-edgenet-pq`, whose SOL has no value, or `solana-mainnet-bridge`. */
  network: string;
  /** `SOL` or `USDC`. */
  asset: string;
  /** What `payTo` has to have been paid, in the asset's smallest unit. */
  minAmount: bigint | number | string;
  /**
   * What the receipt has to be for. The default is the requested URL, with its query. Give the URL, or a list, if it was
   * bought at another one. `null` accepts a payment for anything you sell at this price or above.
   */
  resource?: string | readonly string[] | null;
  /** How old a proof may be. From 5 to 300. The default is 60. */
  proofMaxAgeSeconds?: number;
  /**
   * Remembers used proofs, so that one can't be sent again. The default is this process's memory. If more than one instance
   * serves the route, share a store, such as `RedisRestPaymentStore`. If it fails, nobody gets in.
   */
  nonceStore?: Pick<PaymentStore, "claim">;
  /**
   * Accepts a receipt without proof that the sender paid. **Receipts are public:** PQ402 Pay has a page for each one, so
   * with this, anyone who finds a buyer's receipt gets in. Only for content that you would show to anyone.
   */
  allowBearer?: boolean;
}

/** What the handler gets. */
export interface ReceiptAccess {
  receipt: SignedDeliveryReceipt;
  /** Whether the sender showed that they hold the key that paid. False only with `allowBearer`. */
  payerProven: boolean;
}

const REFUSALS = {
  receipt_required: [401, "Send your PQ402 receipt and a proof that you paid. createReceiptProof in @pq402xyz/sdk makes both headers."],
  proof_required: [401, "Receipts are public, so a receipt alone isn't enough. Send a proof signed with the key that paid."],
  invalid_receipt: [401, "The receipt can't be read."],
  invalid_proof: [401, "The proof isn't a signature by its key for this receipt, method and URL."],
  proof_expired: [401, "The proof is too old, or this server's clock and yours disagree. Make a new one for each request."],
  proof_replayed: [401, "This proof was used before. Make a new one for each request."],
  receipt_not_accepted: [403, "The receipt doesn't open this."],
  not_the_payer: [403, "The proof was signed, but not with the key that paid for this receipt."],
  payer_not_provable: [403, "This receipt names no key that could prove who paid, so it can't be used here."],
  invalid_request: [400, "The request has an address that this server can't match with a proof."],
  nonce_store_unavailable: [503, "Whether this proof was used before can't be checked now. Try again later with a new one."],
} as const;
type Refusal = keyof typeof REFUSALS;

/** `reason` says what was wrong with a receipt that was read but not accepted. */
function refuse(code: Refusal, reason?: ReceiptProblem): { answer: Response } {
  const [status, message] = REFUSALS[code];
  return {
    answer: Response.json(
      { error: code, ...(reason && { reason }), message },
      { status, headers: { "cache-control": "no-store", ...(status === 401 && { "www-authenticate": "PQ402-Receipt" }) } },
    ),
  };
}

/** Each header, before anything is decoded. Node.js takes 16 KB for all of them unless it is told otherwise. */
const MAX_HEADER_CHARS = 16_000;
const CLOCK_SKEW_SECONDS = 30;
const MAX_NONCES = 100_000;
/** So that one buyer can't fill the store for everyone. */
const MAX_NONCES_PER_RECEIPT = 1_000;

/** Holds each nonce until its proof has expired. Refuses when it is full, instead of forgetting one that could still be used. */
class MemoryNonceStore implements Pick<PaymentStore, "claim"> {
  private readonly used = new Map<string, number>();
  private readonly perReceipt = new Map<string, number>();
  async claim(id: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    // Every entry lives equally long, so the oldest is always the first to go.
    for (const [key, expiresAt] of this.used) {
      if (expiresAt > now) break;
      this.used.delete(key);
      const [receipt, left] = this.countOf(key);
      if (left > 1) this.perReceipt.set(receipt, left - 1);
      else this.perReceipt.delete(receipt);
    }
    if (this.used.has(id)) return false;
    const [receipt, count] = this.countOf(id);
    if (this.used.size >= MAX_NONCES || count >= MAX_NONCES_PER_RECEIPT) throw new Error("Too many proofs at once");
    this.used.set(id, now + ttlSeconds * 1000);
    this.perReceipt.set(receipt, count + 1);
    return true;
  }
  /** The ID without its nonce, and how many are held for it. */
  private countOf(id: string): [string, number] {
    const receipt = id.slice(0, id.lastIndexOf(":"));
    return [receipt, this.perReceipt.get(receipt) ?? 0];
  }
}

export interface GateRequest {
  method: string;
  /** The path and query, exactly as the framework's router sees them. */
  target: string;
  header(name: string): string | null | undefined;
}
export type GateResult = { answer: Response } | { access: ReceiptAccess };

/** Cut out as text, because `new URL` would tidy up what a router may have matched as it was. */
export const targetOf = ({ url }: Request): string => url.slice(url.indexOf("/", url.indexOf("//") + 2)).split("#")[0]!;

/** Throws if an option is missing or wrong, so that a route never opens because of a missing setting. */
export function createReceiptGate(options: RequireReceiptOptions): (request: GateRequest) => Promise<GateResult> {
  const { origin: address, basePath: givenBasePath, proofMaxAgeSeconds = 60, nonceStore = new MemoryNonceStore(), allowBearer = false, resource, ...constraints } = options;
  for (const name of ["origin", "payTo", "network", "asset", "minAmount"] as const) {
    if (options[name] === undefined || options[name] === "") throw new Error(`requireReceipt needs ${name}`);
  }
  if ("nonceStore" in options && options.nonceStore === undefined) throw new Error("requireReceipt: nonceStore is undefined. Leave it out for one process, or give it a shared store");
  if (/^0*$/.test(String(options.minAmount).trim())) throw new Error("requireReceipt: minAmount must be above zero");
  if ("resource" in options && resource === undefined) throw new Error("requireReceipt: resource is undefined. Leave it out, or give it a value");
  const { origin, protocol } = new URL(address);
  if (!/^https?:$/.test(protocol)) throw new Error("requireReceipt: origin must be an http or https origin");
  if (!(proofMaxAgeSeconds >= 5 && proofMaxAgeSeconds <= 300)) throw new Error("requireReceipt: proofMaxAgeSeconds must be from 5 to 300");
  if (typeof allowBearer !== "boolean") throw new Error("requireReceipt: allowBearer must be true or false");
  const basePath = checkBasePath(givenBasePath);
  // Throws on an option that verifyReceipt can't use.
  verifyReceipt(null, constraints);

  return async ({ method, target, header }) => {
    // Browsers ask with OPTIONS before they send these headers. It must not reach what is protected.
    if (method === "OPTIONS") return { answer: new Response(null, { status: 204 }) };
    // A router may match "/a/../b" as it is written, while the proof and the receipt are for "/b".
    const url = origin + (basePath ? withBasePath(basePath, target) : target);
    if (!target.startsWith("/") || !URL.canParse(url) || new URL(url).href !== url) return refuse("invalid_request");

    const sent = header(HEADER_PQ402_RECEIPT);
    if (!sent) return refuse("receipt_required");
    const given = sent.length > MAX_HEADER_CHARS ? null : readReceipt(sent);
    if (!given) return refuse("invalid_receipt");
    const sentProof = allowBearer ? null : header(HEADER_PQ402_RECEIPT_PROOF);
    if (!allowBearer && !sentProof) return refuse("proof_required");
    const proof = sentProof ? readProof(sentProof) : null;
    if (sentProof && !proof) return refuse("invalid_proof");
    if (proof && !isFresh(proof.issuedAt, proofMaxAgeSeconds)) return refuse("proof_expired");

    const checked = verifyReceipt(given, { ...constraints, ...(resource !== null && { resource: resource ?? url }) });
    if (!checked.valid) return checked.reason === "invalid_receipt" || checked.reason === "receipt_too_large" ? refuse("invalid_receipt") : refuse("receipt_not_accepted", checked.reason);
    const { receipt } = checked;
    if (!proof) return { access: { receipt, payerProven: false } };

    const verify = payerCheck(receipt.fields, proof);
    if (typeof verify === "string") return refuse(verify);
    const { issuedAt, nonce } = proof;
    const message = receiptProofBytes({ method, url, receipt: receipt.hash, issuedAt, nonce });
    if (!verify(proof.signature, message, proof.publicKey, { context: RECEIPT_PROOF_CONTEXT })) return refuse("invalid_proof");
    // Last, so that nobody else can use up a payer's nonce.
    try {
      const unused = await nonceStore.claim(`receipt-proof:${receipt.hash}:${nonce}`, proofMaxAgeSeconds + CLOCK_SKEW_SECONDS + 1);
      if (unused !== true) return refuse("proof_replayed");
    } catch {
      return refuse("nonce_store_unavailable");
    }
    return { access: { receipt, payerProven: true } };
  };
}

interface Proof {
  issuedAt: string;
  nonce: string;
  authorization?: unknown;
  signature: Uint8Array;
  publicKey: Uint8Array;
}

/** Who has to have signed, from what the facilitator put into the receipt. */
function payerCheck(fields: DeliveryReceiptFields, { publicKey, authorization }: Proof): typeof verifyMlDsa44 | "not_the_payer" | "payer_not_provable" {
  if (fields.network === NETWORK_EDGENET_PQ || fields.network === NETWORK_LOCAL_SIM) {
    // The payer is the address of an ML-DSA-44 key.
    const address = publicKey.length === ML_DSA44_PUBLIC_KEY_LEN ? base58Encode(findTypedSignerAddress(publicKey).address) : null;
    return address === fields.payer ? verifyMlDsa44 : "not_the_payer";
  }
  // The payer is an Ed25519 wallet. The receipt also names the authorization by its hash, and that names an ML-DSA-65 key.
  if (fields.network !== NETWORK_MAINNET_BRIDGE || fields.authorizationHash === undefined) return "payer_not_provable";
  if (typeof authorization !== "object" || authorization === null) return "not_the_payer";
  const complete = { ...authorization, payerPublicKey: bytesToBase64(publicKey) } as BridgeAuthorizationFields;
  const hash = bytesToHex(blake3Hash(bridgeAuthorizationBytes(complete)));
  return hash === fields.authorizationHash ? verifyMlDsa65 : "not_the_payer";
}

function isFresh(issuedAt: string, maxAgeSeconds: number): boolean {
  const age = Date.now() - Date.parse(issuedAt);
  return age >= -CLOCK_SKEW_SECONDS * 1000 && age <= maxAgeSeconds * 1000;
}

function readProof(value: string): Proof | null {
  const read = value.length > MAX_HEADER_CHARS ? null : readParts(value);
  if (!read) return null;
  const { issuedAt, nonce, authorization } = read.json as Partial<Proof>;
  if (typeof issuedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(issuedAt)) return null;
  if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(nonce)) return null;
  return { issuedAt, nonce, authorization, signature: read.signature, publicKey: read.publicKey };
}

/** The short form from `createReceiptProof`, or base64 JSON as in the answer to a payment. `verifyReceipt` checks what is in it. */
function readReceipt(value: string): unknown {
  if (!value.includes(".")) return value;
  // Without a key, it is signed with the hosted facilitator's. Whether that one is trusted here is checked like any other.
  const read = readParts(value.split(".").length === 2 ? `${value}.${HOSTED_KEY_PART}` : value);
  if (!read) return null;
  const fields = read.json as unknown as DeliveryReceiptFields;
  return { fields, signature: bytesToBase64(read.signature), publicKey: bytesToBase64(read.publicKey), hash: bytesToHex(blake3Hash(deliveryReceiptBytes(fields))) };
}

const HOSTED_KEY_PART = HOSTED_RECEIPT_PUBLIC_KEY.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** `<JSON>.<signature>.<public key>`, each as base64url in its one spelling. */
function readParts(value: string): { json: Record<string, unknown>; signature: Uint8Array; publicKey: Uint8Array } | null {
  const [json, signature, publicKey, ...more] = value.split(".").map(fromBase64Url);
  if (!json || !signature || !publicKey || more.length) return null;
  try {
    const read: unknown = JSON.parse(bytesToUtf8(json));
    // Throws if it is nested too deeply to be hashed later.
    canonicalJson(read);
    return typeof read === "object" && read !== null && !Array.isArray(read) ? { json: read as Record<string, unknown>, signature, publicKey } : null;
  } catch {
    return null;
  }
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  const standard = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const bytes = base64ToBytes(standard);
  return bytesToBase64(bytes) === standard ? bytes : null;
}
