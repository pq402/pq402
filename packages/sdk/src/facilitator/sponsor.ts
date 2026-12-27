import { base58Decode, base58Encode } from "../base58.js";
import { isMainnetWallet, type MainnetRpc } from "../bridge/mainnet.js";

const MAX_U64 = 18_446_744_073_709_551_615n;

/** Which Mainnet wallets an operator would sponsor optional reviews for: those that hold enough of one SPL token. */
export interface ReviewSponsorOptions {
  /** The address of the token's mint. */
  mint: string;
  /** The least that a wallet has to hold, in the token's smallest unit. */
  minBalance: bigint;
}

/** Throws if the options could never work, so that a typing error isn't taken for "nobody is eligible". */
export function assertReviewSponsor({ mint, minBalance }: ReviewSponsorOptions): void {
  if (!isAddress(mint)) throw new Error("reviewSponsor.mint must be the address of an SPL token's mint");
  if (typeof minBalance !== "bigint" || minBalance < 1n || minBalance > MAX_U64) {
    throw new Error("reviewSponsor.minBalance must be a bigint above zero, in the token's smallest unit");
  }
}

/**
 * Whether the wallet holds enough, over all its accounts for the mint, in finalized state. False if that can't be read.
 * It doesn't show who is asking: have the caller prove that the wallet is theirs first.
 */
export async function holdsSponsorBalance(rpc: MainnetRpc, { mint, minBalance }: ReviewSponsorOptions, wallet: string): Promise<boolean> {
  if (!isMainnetWallet(wallet)) return false;
  try {
    await rpc.assertMainnet();
    const { value } = await rpc.call<{ value: TokenAccount[] }>("getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed", commitment: "finalized" }]);
    let balance = 0n;
    for (const { account } of value) {
      const { info } = account.data.parsed;
      // The server was asked for exactly these, but its answer isn't taken on trust.
      if (info.mint !== mint || info.owner !== wallet || info.state !== "initialized") continue;
      if (!/^[0-9]{1,20}$/.test(info.tokenAmount.amount)) return false;
      balance += BigInt(info.tokenAmount.amount);
    }
    return balance >= minBalance;
  } catch {
    return false;
  }
}

interface TokenAccount {
  account: { data: { parsed: { info: { mint: string; owner: string; state: string; tokenAmount: { amount: string } } } } };
}

function isAddress(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 44) return false;
  try {
    const bytes = base58Decode(value);
    return bytes.length === 32 && base58Encode(bytes) === value;
  } catch {
    return false;
  }
}
