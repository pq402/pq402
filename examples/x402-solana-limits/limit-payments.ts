// Copy this file into your project. It applies a PQ402 spending policy to the `beforePayment` hook of `x402-solana`.
import { ASSET_USDC, base58Decode, USDC_MINT } from "@pq402xyz/sdk";
import { Pq402AgentError, type SpendingPolicy } from "@pq402xyz/sdk/agents";

export interface PaymentLimits {
  /** From `createSpendingPolicy`. Use one object for every client in the process. */
  policy: SpendingPolicy;
  /** The Solana address of the wallet that pays. If the user changes the wallet, call `limitPayments` again with the same policy. */
  buyer: string;
  /** The most for one payment, in millionths of a USDC. */
  maxPerPayment: bigint;
  /** The only sellers that may be paid, such as `https://shop.example`. Write them here as in the policy's `sellers`, and each seller once. */
  allowedOrigins: string[];
  /** If set, the only Solana addresses that may receive a payment. */
  allowedPayTo?: string[];
}

/** What is read of the hook's two arguments. They are matched by shape, so this file doesn't need `x402-solana`. */
export interface HookRequirements { scheme: string; network: string; asset: string; amount: string; payTo: string; extra?: { feePayer?: unknown } }
export interface HookContext { requestUrl: string; responseUrl: string; signal?: AbortSignal }
export type HookDecision = { abort: true; reason: string } | { abort: false };

/** The names of Mainnet in versions 1 and 2 of x402. */
const MAINNET = ["solana", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"];
const THIS_COMPUTER = /^((.+\.)?localhost|127(\.\d+){3}|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\])$/;

class Refused extends Error {}

/** One spelling for each seller, as in PQ402's MCP server: without a dot at the end, and with one name for this computer. */
function sellerOf(address: string): string {
  const { protocol, hostname, port } = new URL(address);
  const name = hostname.replace(/\.+$/, "");
  return `${protocol}//${THIS_COMPUTER.test(name) ? "localhost" : name}${port && `:${port}`}`;
}

function isAddress(value: unknown): value is string {
  try {
    return typeof value === "string" && value.length <= 44 && base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

/** Refuses unless every limit allows the payment. An approved payment stays counted, because the hook never learns its outcome. */
export function limitPayments({ policy, buyer, maxPerPayment, allowedOrigins, allowedPayTo }: PaymentLimits) {
  if (typeof policy?.reserve !== "function" || typeof policy.refused !== "function") throw new Error("policy must come from createSpendingPolicy");
  if (!isAddress(buyer)) throw new Error("buyer must be the Solana address of the wallet that pays");
  if (typeof maxPerPayment !== "bigint" || maxPerPayment < 0n) throw new Error("maxPerPayment must be a bigint of zero or more");
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) throw new Error("allowedOrigins needs at least one origin");
  for (const origin of allowedOrigins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin || !/^(https:|http:\/\/localhost(:|$))/.test(sellerOf(origin))) {
      throw new Error(`${origin} must be only a scheme and a host, with https unless it is localhost`);
    }
  }
  if (allowedPayTo !== undefined && !(Array.isArray(allowedPayTo) && allowedPayTo.every(isAddress))) throw new Error("allowedPayTo must be a list of Solana addresses");
  // Every spelling counts for the one in the list, which is also the one that the policy's `sellers` can name.
  const listed = new Map(allowedOrigins.map((origin) => [sellerOf(origin), origin]));
  if (listed.size !== allowedOrigins.length) throw new Error("allowedOrigins has the same seller twice, perhaps in two spellings");
  const receivers = allowedPayTo && new Set(allowedPayTo);

  function check({ scheme, network, asset, amount, payTo, extra }: HookRequirements, { requestUrl, responseUrl }: HookContext) {
    if (!URL.canParse(requestUrl) || !URL.canParse(responseUrl)) throw new Refused("invalid_url: The URL must be text, with a scheme and a host.");
    const seller = listed.get(sellerOf(requestUrl));
    if (seller === undefined) throw new Refused("origin_not_allowed: This origin is not on the allowlist.");
    if (sellerOf(responseUrl) !== sellerOf(requestUrl)) throw new Refused("redirect_refused: Another origin answered than the one requested.");
    // The client doesn't compare the seller's network with its own, so no other name may pass, not even one of a test network.
    if (scheme !== "exact" || !MAINNET.includes(network) || asset !== USDC_MINT) throw new Refused("unsupported_terms: Only exact payments in USDC on Solana Mainnet are allowed.");
    if (typeof amount !== "string" || !/^[1-9]\d{0,19}$/.test(amount)) throw new Refused("unsupported_terms: The amount is not valid.");
    if (!isAddress(payTo)) throw new Refused("unsupported_terms: The receiver is not a Solana address.");
    if (receivers && !receivers.has(payTo)) throw new Refused("receiver_not_allowed: This receiver is not on the allowlist.");
    // The seller names who pays the network fee in SOL, which no limit here counts. The client can't pay without that name.
    if (!isAddress(extra?.feePayer)) throw new Refused("unsupported_terms: The payer of the network fee is missing or not a Solana address.");
    if (extra.feePayer === buyer) throw new Refused("unsupported_terms: The buyer would have to pay the network fee.");
    return { seller, network: "mainnet" as const, asset: ASSET_USDC, amount: BigInt(amount) };
  }

  return async function beforePayment(requirements: HookRequirements, context: HookContext): Promise<HookDecision> {
    const signal = context?.signal;
    signal?.throwIfAborted();
    try {
      const payment = check(requirements, context);
      if (payment.amount > maxPerPayment) {
        // Counts towards a freeze. The refusal doesn't wait for the policy's store, but the next payment does.
        void policy.refused(payment, "over_call_limit").catch(() => undefined);
        throw new Pq402AgentError("over_call_limit");
      }
      const asked = policy.reserve(payment);
      let stop!: () => void;
      const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", (stop = () => reject(signal.reason))));
      try {
        // The policy's store may never answer.
        const hold = await Promise.race([asked, aborted]);
        signal?.throwIfAborted();
        // Sees a stop that came while the store was busy. Nothing is awaited after it.
        hold.confirm();
        // From here on the client can pay. If this can't be saved, the amount stays counted.
        void hold.sent().catch(() => undefined);
        return { abort: false };
      } catch (error) {
        // The client hasn't signed anything yet, so the money is free again, also if the policy answers only later.
        void asked.then((hold) => hold.release()).catch(() => undefined);
        throw error;
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Refused) return { abort: true, reason: `${error.message} Nothing was paid.` };
      if (error instanceof Pq402AgentError) return { abort: true, reason: `${error.code}: ${error.message}` };
      return { abort: true, reason: "policy_unavailable: The spending policy couldn't check this payment. Nothing was paid." };
    }
  };
}
