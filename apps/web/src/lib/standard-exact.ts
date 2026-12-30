import { base58Decode, isSecureUrl, type ExactSettler, type SettlementStore } from "@pq402xyz/sdk";
import { createExactFacilitator, EXACT_USDC, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, type ExactFacilitatorOptions, type ExactNetwork } from "@pq402xyz/sdk/x402";
import { giveUseBack, takeUse } from "./pay-store";
import { standardSettleTotalLimiter, standardTotalLimiter } from "./rate-limit";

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
/**
 * A route has 60 seconds. Usually far fewer are needed, but these don't keep it under that: with a very slow RPC server or store,
 * it can run out after the payment was sent. The record then lets the same request be sent again.
 */
const RPC_TIMEOUT_MS = 4_000;
const CONFIRM_TIMEOUT_MS = 15_000;

export type StandardExactSettings = Omit<ExactFacilitatorOptions, "store" | "fetch"> & { dailySettlements: number; perSeller: number };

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
  // One seller's payments can't use up the day of the others.
  const perSeller = anyone ? Math.ceil(dailySettlements / SHARES_FOR_ANYONE) : Math.max(1, Math.floor(dailySettlements / wallets.length));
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
    feeBudget: { lamports: BigInt(anyone ? dailySettlements : perSeller * wallets.length) * BigInt(perPayment), perSeconds: DAY_SECONDS },
    dailySettlements,
    perSeller,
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

/**
 * As wallets export it, in base58, or as the list of 64 numbers that `solana-keygen` writes. Both have the public key as the second
 * half, which the facilitator compares. Without it, any wallet's address would be taken as a key.
 */
function readKey(text: string): Uint8Array {
  try {
    const key = text.startsWith("[") ? readList(JSON.parse(text)) : base58Decode(text);
    if (key.length === 64) return key;
  } catch {
    // Reported below, without the parser's message, which may quote the key.
  }
  throw new Error(`${PREFIX}FEE_PAYER_KEY must be an Ed25519 secret key of 64 bytes in base58, or the list of numbers from solana-keygen`);
}

function readList(list: unknown): Uint8Array {
  if (!Array.isArray(list) || !list.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error("Not bytes");
  return Uint8Array.from(list as number[]);
}

/** Settles standard x402 payments, within limits for all callers together: each one costs the fee payer real SOL. */
export function standardExactSettler({ dailySettlements, perSeller, ...options }: StandardExactSettings, store: SettlementStore, shared: boolean): ExactSettler {
  // Mainnet can't tell whether a payment was used here, so every instance has to know.
  if (options.network === NETWORK_SOLANA_MAINNET && !shared) throw new Error("On Mainnet it needs the shared payment store");
  /** What each payment uses a part of. The shares of named sellers add up to the day. */
  const shares = (payTo: string): Array<[name: string, limit: number]> => [
    [`standard-x402:${payTo}`, perSeller],
    ...(options.payTo === undefined ? [["standard-x402", dailySettlements] as [string, number]] : []),
  ];
  return createExactFacilitator({
    ...options,
    store,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) }),
    // Only payments whose signature and terms are good get here, so junk can't use up what everyone shares.
    admit: () => standardTotalLimiter.check("all").allowed,
    // It is for sellers who aren't ours, so anyone can send payments that fail on purpose.
    refuseClockGuards: true,
    // Taken before a payment is sent, whatever becomes of it, and given back only if it never landed.
    async reserve({ payTo, at }) {
      const taken: string[] = [];
      try {
        let hasShare = true;
        for (const [name, limit] of shares(payTo)) {
          hasShare = await takeUse(name, limit, DAY_SECONDS, at);
          if (!hasShare) break;
          taken.push(name);
        }
        // Last, so a seller without a share left can't use up the minute of the others.
        if (hasShare && standardSettleTotalLimiter.check("all").allowed) return true;
      } catch (error) {
        await giveBack(taken, at);
        throw error;
      }
      await giveBack(taken, at);
      return false;
    },
    release: ({ payTo, at }) => giveBack(shares(payTo).map(([name]) => name), at),
  });
}

const giveBack = (names: string[], at: number) => Promise.allSettled(names.map((name) => giveUseBack(name, DAY_SECONDS, at)));
