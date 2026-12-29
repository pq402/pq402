import {
  ASSET_SOL,
  ASSET_USDC,
  base58Decode,
  checkQavviVerdict,
  decodeReceiptKey,
  HOSTED_RECEIPT_KEY,
  isMainnetWallet,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  PQ402_API_BASE,
  receiptKeyFingerprint,
  SUBMIT_REVIEWED,
  verifyReceipt,
  type SignedBridgeAuthorization,
  type PaywallOptions,
  type SignedDeliveryReceipt,
} from "../index.js";
import { trimEndChar } from "../bytes.js";
import { createCharge, refusal, type Charge, type Payment, type PaywallSteps } from "./charge.js";

/** What `withPQ402` and `pq402Middleware` take. An unknown option, or one that is `undefined`, is an error. */
export interface PQ402Options {
  /**
   * What one request costs. A string is in whole SOL or USDC: `"0.01"`, `"0.01 SOL"` or `"5 USDC"`. A bigint is in the
   * asset's smallest unit: `10_000_000n` lamports, or `5_000_000n` millionths of a USDC. A string such as `"5"` could mean
   * either, so it is refused without a point or the asset's name. So is a number, because floats round.
   */
  price: string | bigint;
  /** USDC needs `network: "solana-mainnet-bridge"`. */
  asset: "SOL" | "USDC";
  /** The address that is paid directly. On Mainnet, an ordinary wallet. */
  recipient: string;
  /**
   * The default is Edgenet, whose SOL has no value. `solana-mainnet-bridge` takes real money: Mainnet transfers settle
   * with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. `local-sim` needs the
   * `facilitatorUrl` of `pq402 dev`.
   */
  network?: typeof NETWORK_EDGENET_PQ | typeof NETWORK_MAINNET_BRIDGE | typeof NETWORK_LOCAL_SIM;
  /** The default is PQ402's hosted API, whose receipt key is built in. */
  facilitatorUrl?: string;
  /**
   * The ML-DSA-65 key that has to have signed the receipts, in base64, or its fingerprint. Without it, a facilitator of
   * your own is held to the key that its `/status` names at the time.
   */
  receiptKey?: string;
  /**
   * Mainnet only. Takes only payments whose authorization names a review by the optional integration with
   * `@qavvi/capsules`: `qavviCapsuleReview`, `transactionDigest` and a `qavviVerdict` that fits the payment. The terms say
   * so in `extra.requireQavviCapsule` and `extra.submit`, and PQ402's client from 0.7.0 on then signs nothing without a
   * review. **PQ402 doesn't check Qavvi's signature**, and never sees the review, so a payer can
   * claim one that never happened: this isn't a protection against the payer. **Another client can
   * ignore the terms and send the transfer anyway.** It is refused after its money has reached you, and you may owe a refund.
   */
  requireQavvi?: boolean;
  description?: string;
  mimeType?: string;
  /** This server's public origin, such as `https://example.com`. Set it behind a proxy that changes the address. */
  origin?: string;
  /**
   * The start of the path, if your framework or proxy takes it out before the request gets here. In Next.js, the `basePath`
   * of `next.config`, such as `/shop`. Then the terms and the receipt name the URL that buyers call.
   */
  basePath?: string;
  fetch?: typeof fetch;
}

/** The `error` of an answer that isn't about the payment itself. A 402 has the facilitator's reason there instead. */
export type PQ402ErrorCode =
  | "facilitator_key_mismatch"
  | "facilitator_unreachable"
  | "handler_failed"
  | "invalid_request"
  | "mainnet_unavailable"
  | "payment_body_unreadable"
  | "payment_too_large"
  | "qavvi_review_required"
  | "qavvi_verdict_mismatch"
  | "receipt_not_verified"
  | "transaction_digest_required"
  | "url_too_long";

/** A payment whose receipt was checked against the facilitator's key, the transaction that the buyer sent, and your price, address and URL. */
export interface VerifiedPayment extends Payment {
  receipt: SignedDeliveryReceipt;
}

/** The server is set up wrongly. Never caused by a request. */
export class PQ402OptionsError extends Error {
  constructor(
    /** The option to fix. */
    readonly option: string,
    message: string,
  ) {
    super(`${option}: ${message}`);
    this.name = "PQ402OptionsError";
  }
}

const KNOWN: Record<keyof PQ402Options, true> = {
  price: true, asset: true, recipient: true, network: true, facilitatorUrl: true, receiptKey: true,
  requireQavvi: true, description: true, mimeType: true, origin: true, basePath: true, fetch: true,
};
const DECIMALS = { [ASSET_SOL]: 9, [ASSET_USDC]: 6 } as const;
const U64_MAX = 2n ** 64n - 1n;

/** Exact: digits are moved, never calculated with floats. */
function smallestUnits(price: unknown, asset: PQ402Options["asset"]): bigint {
  const wrong = (message: string) => new PQ402OptionsError("price", message);
  const decimals = DECIMALS[asset];
  let units: bigint;
  if (typeof price === "bigint") units = price;
  else if (typeof price === "string") {
    const [, whole, fraction, unit] = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?(?: (SOL|USDC))?$/.exec(price) ?? [];
    if (whole === undefined) throw wrong(`write it as "0.01" or "0.01 ${asset}"`);
    if (unit !== undefined && unit !== asset) throw wrong(`"${price}" isn't in ${asset}, which is the asset`);
    if (fraction === undefined && unit === undefined) {
      throw wrong(`"${price}" could mean ${asset} or its smallest unit. Write "${price} ${asset}", or ${price}n for the smallest unit`);
    }
    if (fraction !== undefined && fraction.length > decimals) throw wrong(`${asset} has at most ${decimals} decimals`);
    units = BigInt(whole + (fraction ?? "").padEnd(decimals, "0"));
  } else throw wrong(`a ${typeof price} isn't accepted. Use a string such as "0.01 ${asset}", or a bigint in the smallest unit`);
  if (units < 1n || units > U64_MAX) throw wrong("it must be more than zero, and fit in 64 bits");
  return units;
}

function isAddress(value: unknown): value is string {
  try {
    return typeof value === "string" && value.length <= 44 && base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

/** The key is what receipts are checked with, so nobody on the way may change it. */
function safeUrl(value: unknown): string {
  try {
    const { protocol, hostname, search, hash } = new URL(String(value));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
    if ((protocol === "https:" || (protocol === "http:" && local)) && !search && !hash) return trimEndChar(String(value), "/");
  } catch {
    // Reported below.
  }
  throw new PQ402OptionsError("facilitatorUrl", "it must be an https address, or http on localhost, such as the default");
}

function readOptions(options: PQ402Options) {
  for (const [name, value] of Object.entries(options)) {
    if (!Object.hasOwn(KNOWN, name)) throw new PQ402OptionsError(name, "there is no such option");
    if (value === undefined) throw new PQ402OptionsError(name, "it is undefined. Leave it out, or give it a value");
  }
  const { price, asset, recipient, network = NETWORK_EDGENET_PQ, requireQavvi = false, receiptKey, facilitatorUrl, ...rest } = options;
  const mainnet = network === NETWORK_MAINNET_BRIDGE;
  if (!mainnet && network !== NETWORK_EDGENET_PQ && network !== NETWORK_LOCAL_SIM) throw new PQ402OptionsError("network", `${String(network)} isn't supported`);
  if (asset !== ASSET_SOL && asset !== ASSET_USDC) throw new PQ402OptionsError("asset", "it must be SOL or USDC");
  if (asset === ASSET_USDC && !mainnet) throw new PQ402OptionsError("asset", `USDC works only with network ${NETWORK_MAINNET_BRIDGE}`);
  if (!isAddress(recipient)) throw new PQ402OptionsError("recipient", "it must be the Solana address to pay");
  if (mainnet && !isMainnetWallet(recipient)) {
    throw new PQ402OptionsError("recipient", "on Mainnet it must be an ordinary wallet. Money sent to an ML-DSA-44 address can't be spent there");
  }
  if (typeof requireQavvi !== "boolean") throw new PQ402OptionsError("requireQavvi", "it must be true or false");
  if (requireQavvi && !mainnet) throw new PQ402OptionsError("requireQavvi", `it works only with network ${NETWORK_MAINNET_BRIDGE}`);
  if (network === NETWORK_LOCAL_SIM && facilitatorUrl === undefined) throw new PQ402OptionsError("facilitatorUrl", `${NETWORK_LOCAL_SIM} needs the address that pq402 dev prints`);
  const api = safeUrl(facilitatorUrl ?? PQ402_API_BASE);
  const trusted = receiptKey ?? (api === PQ402_API_BASE ? HOSTED_RECEIPT_KEY : undefined);
  if (trusted !== undefined && !fingerprint(trusted)) throw new PQ402OptionsError("receiptKey", "it must be an ML-DSA-65 public key in base64, or its fingerprint");
  const units = smallestUnits(price, asset);
  const paywall: PaywallOptions = {
    ...rest,
    ...(asset === ASSET_USDC ? { priceUsdc: units } : { priceLamports: units }),
    payTo: recipient,
    networks: [network],
    facilitatorUrl: api,
  };
  return { paywall, requireQavvi, trusted };
}

/** Null if it is neither a key nor a fingerprint. */
function fingerprint(key: unknown): string | null {
  if (typeof key !== "string") return null;
  if (/^[0-9a-f]{64}$/.test(key)) return key;
  return decodeReceiptKey(key) && receiptKeyFingerprint(key);
}

/** `createCharge` with the short options, and with the steps that they promise. */
export function dropInCharge(options: PQ402Options): (request: Request) => Promise<Exclude<Charge, { payment: Payment }> | { payment: VerifiedPayment; headers: Array<[string, string]> }> {
  const { paywall, requireQavvi, trusted } = readOptions(options);
  const steps: PaywallSteps = {
    terms({ accepts }) {
      for (const { extra } of accepts) {
        // Checked before anyone pays: on Mainnet, buyers send the money before they come back.
        const named = extra?.receiptPublicKey;
        if (named === undefined) return refusal(502, "facilitator_unreachable", "The facilitator didn't say which key signs its receipts. This request took no payment.");
        if (!decodeReceiptKey(named) || fingerprint(named) !== fingerprint(trusted ?? named)) {
          return refusal(502, "facilitator_key_mismatch", "The facilitator doesn't use the receipt key that this server expects. This request took no payment.");
        }
        if (requireQavvi) Object.assign(extra!, { requireQavviCapsule: true, submit: SUBMIT_REVIEWED });
      }
      return undefined;
    },
    beforeSettle({ payload }, payer, { extra }) {
      // Without a key the receipt couldn't be checked, so the payment isn't taken.
      if ((trusted ?? extra?.receiptPublicKey) === undefined) throw new Error("The facilitator's receipt key is unknown");
      return requireQavvi ? reviewProblem((payload as { authorization?: SignedBridgeAuthorization }).authorization?.fields, payer) : undefined;
    },
    proven(settle, { network, asset, payTo, amount, extra }, resource, submitted) {
      const checked = verifyReceipt(settle.receipt, { trustedKeys: (trusted ?? extra?.receiptPublicKey) as string, network, asset, payTo, minAmount: amount, resource });
      // No maximum age: a wrong clock would then refuse someone who has paid.
      if (!checked.valid) return false;
      // The answer may hold more than was checked.
      settle.receipt = checked.receipt;
      return settle.transaction === submitted && settle.receipt.fields.transaction === submitted;
    },
  };
  try {
    // The last step above lets no payment through without its receipt.
    return createCharge(paywall, steps) as ReturnType<typeof dropInCharge>;
  } catch (error) {
    throw new PQ402OptionsError("options", (error as Error).message);
  }
}

function reviewProblem(fields: SignedBridgeAuthorization["fields"] | undefined, payer: string | undefined): Response | undefined {
  const refuse = (error: PQ402ErrorCode, message: string) =>
    refusal(403, error, `${message} The payment wasn't settled here. If you have sent the transfer, don't pay again: contact the seller.`);
  if (fields?.qavviCapsuleReview === undefined || fields.qavviVerdict === undefined) {
    return refuse("qavvi_review_required", "The seller asks for a review by the optional @qavvi/capsules, and the authorization doesn't name one with its verdict.");
  }
  if (fields.transactionDigest === undefined) return refuse("transaction_digest_required", "The authorization names no transactionDigest, so the review isn't tied to the exact transaction.");
  // An unknown payer fits no policy.
  if (checkQavviVerdict({ ...fields, payer: payer ?? "" }) !== null) return refuse("qavvi_verdict_mismatch", "The review's verdict doesn't fit this payment.");
  return undefined;
}
