import { base58Decode, isSecureUrl, type ExactSettler, type FacilitatorRequest, type SettlementStore, type SettleResult } from "@pq402xyz/sdk";
import { createExactFacilitator, EXACT_USDC, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, type ExactFacilitatorOptions, type ExactNetwork } from "@pq402xyz/sdk/x402";
import { countUse } from "./pay-store";
import { standardSettleTotalLimiter } from "./rate-limit";

const PREFIX = "PQ402_STANDARD_X402_";
/** With the default caps, one payment costs the fee payer at most 20,000 lamports, so a day costs at most 0.02 SOL. */
const DEFAULT_DAILY_SETTLEMENTS = 1_000;
/** 0.01 USDC. Without a minimum, dust could use up the day for everyone. */
const DEFAULT_MIN_USDC = 10_000;
/** If anyone may sell, how many sellers have to use up their share before the day is over for all. */
const SHARES_FOR_ANYONE = 10;
const DEFAULT_UNITS = 200_000;
const DEFAULT_PRICE = 50_000;
const DAY_SECONDS = 86_400;
/** A route has 60 seconds. If it ran out after the payment was sent, nobody would learn what became of it. */
const RPC_TIMEOUT_MS = 4_000;
const CONFIRM_TIMEOUT_MS = 20_000;

export type StandardExactSettings = Omit<ExactFacilitatorOptions, "store" | "fetch"> & { dailySettlements: number };

/**
 * Off unless a network is set. Then all the settings it needs have to be there, because this pays network fees for others.
 * No error repeats a value: one of them could be the key, pasted into the wrong line.
 */
export function standardExactSettings(env: Record<string, string | undefined> = process.env): StandardExactSettings | undefined {
  const read = (name: string) => env[PREFIX + name]?.trim() || undefined;
  const need = (name: string) => {
    const value = read(name);
    if (!value) throw new Error(`${PREFIX}${name} is missing`);
    return value;
  };
  const wholeNumber = (name: string) => {
    const value = read(name);
    if (value === undefined) return undefined;
    if (!/^[1-9][0-9]{0,8}$/.test(value)) throw new Error(`${PREFIX}${name} must be a whole number above zero`);
    return Number(value);
  };
  const names = ["NETWORK", "FEE_PAYER_KEY", "RPC_URL", "PAY_TO", "MAX_COMPUTE_UNITS", "MAX_COMPUTE_UNIT_PRICE", "DAILY_SETTLEMENTS", "MIN_USDC"];
  if (!names.some(read)) return undefined;

  const network = need("NETWORK");
  if (network !== NETWORK_SOLANA_MAINNET && network !== NETWORK_SOLANA_DEVNET) {
    throw new Error(`${PREFIX}NETWORK must be ${NETWORK_SOLANA_MAINNET} or ${NETWORK_SOLANA_DEVNET}`);
  }
  const feePayer = readKey(need("FEE_PAYER_KEY"));
  const rpcUrl = need("RPC_URL");
  if (!URL.canParse(rpcUrl) || !isSecureUrl(new URL(rpcUrl))) throw new Error(`${PREFIX}RPC_URL must be an https address`);
  const wallets = need("PAY_TO").split(/[\s,]+/).filter(Boolean);
  const anyone = wallets.length === 1 && wallets[0] === "*";
  if (!anyone && !wallets.every(isWallet)) throw new Error(`${PREFIX}PAY_TO must be wallet addresses with commas between them, or * alone for anyone`);
  const maxComputeUnits = wholeNumber("MAX_COMPUTE_UNITS") ?? DEFAULT_UNITS;
  const maxComputeUnitPrice = wholeNumber("MAX_COMPUTE_UNIT_PRICE") ?? DEFAULT_PRICE;
  const dailySettlements = wholeNumber("DAILY_SETTLEMENTS") ?? DEFAULT_DAILY_SETTLEMENTS;
  const perPayment = 10_000 + Math.ceil((maxComputeUnits * maxComputeUnitPrice) / 1_000_000);
  return {
    network: network satisfies ExactNetwork,
    feePayer,
    rpcUrl,
    payTo: anyone ? undefined : wallets,
    maxComputeUnits,
    maxComputeUnitPrice,
    assets: { [EXACT_USDC[network]]: BigInt(wholeNumber("MIN_USDC") ?? DEFAULT_MIN_USDC) },
    // Counted in the store with the payments, so it also holds if the limits here fail.
    feeBudget: { lamports: BigInt(dailySettlements) * BigInt(perPayment), perSeconds: DAY_SECONDS },
    dailySettlements,
    confirmTimeoutMs: CONFIRM_TIMEOUT_MS,
  };
}

function isWallet(value: string): boolean {
  try {
    return value.length <= 44 && base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

/** As wallets export it, in base58, or as the list of 64 numbers that `solana-keygen` writes. */
function readKey(text: string): Uint8Array {
  try {
    const key = text.startsWith("[") ? readList(JSON.parse(text)) : base58Decode(text);
    if (key.length === 32 || key.length === 64) return key;
  } catch {
    // Reported below, without the parser's message, which may quote the key.
  }
  throw new Error(`${PREFIX}FEE_PAYER_KEY must be an Ed25519 secret key in base58, or the list of numbers from solana-keygen`);
}

function readList(list: unknown): Uint8Array {
  if (!Array.isArray(list) || !list.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error("Not bytes");
  return Uint8Array.from(list as number[]);
}

/** Settles standard x402 payments, within limits for all callers together: each one costs the fee payer real SOL. */
export function standardExactSettler({ dailySettlements, ...options }: StandardExactSettings, store: SettlementStore, shared: boolean): ExactSettler {
  // Mainnet can't tell whether a payment was used here, so every instance has to know.
  if (options.network === NETWORK_SOLANA_MAINNET && !shared) throw new Error("On Mainnet it needs the shared payment store");
  const settler = createExactFacilitator({
    ...options,
    store,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) }),
  });
  // One seller's payments can't use up the day of the others.
  const perSeller = Math.ceil(dailySettlements / (options.payTo?.length ?? SHARES_FOR_ANYONE));
  const refuse = (errorReason: string, payer?: string, errorMessage?: string): SettleResult => ({
    success: false, errorReason, ...(errorMessage && { errorMessage }), ...(payer && { payer }), transaction: "", network: settler.network,
  });
  return {
    network: settler.network,
    feePayer: settler.feePayer,
    supported: () => settler.supported(),
    isReady: () => settler.isReady(),
    verify: (request) => settler.verify(request),
    async settle(request: FacilitatorRequest) {
      // First, so that only payments that would settle count, and junk can't use up what everyone shares.
      const { isValid, payer, extra } = await settler.verify(request);
      // `settle` checks again and gives the reason. A payment that was sent already costs nothing more, and its buyer has to get an answer.
      if (!isValid || extra?.settlement === "pending") return settler.settle(request);
      if (!standardSettleTotalLimiter.check("all").allowed) return refuse("rate_limited", payer);
      const share = `standard-x402:${request.paymentRequirements.payTo}`;
      try {
        if (!(await countUse(share, perSeller, DAY_SECONDS, 0))) return refuse("rate_limited", payer, "This seller's payments for today are used up. Nothing was sent");
        if (!(await countUse("standard-x402", dailySettlements, DAY_SECONDS, 0))) return refuse("rate_limited", payer);
      } catch {
        return refuse("payment_store_unavailable", payer);
      }
      const result = await settler.settle(request);
      // Counted once it was sent, so that copies of one payment count once. Requests at once can go slightly over, but not over `feeBudget`.
      if (result.transaction && result.errorReason !== "duplicate_settlement") {
        await Promise.allSettled([share, "standard-x402"].map((name) => countUse(name, 1, DAY_SECONDS)));
      }
      return result;
    },
  };
}
