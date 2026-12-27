import { base58Decode } from "./base58.js";

export const EDGENET_RPC_URL = "https://edgenet.solana.com";
export const PQ402_ORIGIN = "https://pq402.com";
export const PQ402_API_BASE = "https://pq402.com/api/v1";

/** SIMD-0759 TransactionV2 version byte. 130 = 0x82. */
export const TX_VERSION_V2 = 0x82;

/** Edgenet packet cap observed for v1/v2 (SIMD-0742 size, applied to v2). */
export const MAX_TX_V2_BYTES = 8192;

export const ML_DSA44_PUBLIC_KEY_LEN = 1312;
export const ML_DSA44_SECRET_KEY_LEN = 2560;
export const ML_DSA44_SIGNATURE_LEN = 2420;
/** scheme (1) + bump (1) + public key (1312) + signature (2420). */
export const ML_DSA44_TYPED_SIGNATURE_LEN = 3734;

export const ML_DSA65_PUBLIC_KEY_LEN = 1952;
export const ML_DSA65_SECRET_KEY_LEN = 4032;
export const ML_DSA65_SIGNATURE_LEN = 3309;

export const SCHEME_ED25519 = 0x00;
export const SCHEME_ML_DSA_44 = 0x01;
export const ED25519_TYPED_SIGNATURE_LEN = 65;

/** Bits 2 and 3: compute-unit limit and loaded-accounts data size. */
export const CONFIG_MASK_CU_AND_DATA = 0x0c;
export const COMPUTE_UNIT_LIMIT = 200_000;
/**
 * Edgenet rejects an unset loaded-accounts limit (bit 3) because the default is 0.
 * 256 KiB covers a dual-signer System transfer.
 */
export const LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 262_144;

export const KEY_DERIVE_PREFIX_MLDSA44 = "solana-ml-dsa-44-key-derive-v1";
export const TYPED_SIGNER_SEED = "typed-signer";
export const PDA_MARKER = "ProgramDerivedAddress";
export const TXID_PREFIX = "solana-tx-message-v1";

export const SYSTEM_PROGRAM_B58 = "11111111111111111111111111111111";
export const SYSTEM_PROGRAM = base58Decode(SYSTEM_PROGRAM_B58);

export const NETWORK_EDGENET_PQ = "solana-edgenet-pq";
/** The simulator started by `pq402 dev`. Its payments never leave the computer it runs on. */
export const NETWORK_LOCAL_SIM = "local-sim";
export const NETWORK_MAINNET_BRIDGE = "solana-mainnet-bridge";
export const SCHEME_EXACT = "exact";
/** One payment to two or three recipients, in one transaction. */
export const SCHEME_EXACT_SPLIT = "exact-split";
/** `payTo` of split terms. Not an address, so a client that doesn't know splits refuses instead of paying one wallet. */
export const PAY_TO_SPLITS = "extra.splits";
export const ASSET_SOL = "SOL";
/** Circle's USDC on Mainnet. Amounts are in its smallest unit: 1 USDC is 1,000,000. */
export const ASSET_USDC = "USDC";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;
/** Goes with everything that describes Bridge Mode, so nobody takes a Mainnet payment for a quantum-safe one. */
export const BRIDGE_NOTICE =
  "Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.";

export const X402_VERSION = 2;
export const HEADER_PAYMENT_REQUIRED = "PAYMENT-REQUIRED";
export const HEADER_PAYMENT_SIGNATURE = "PAYMENT-SIGNATURE";
export const HEADER_PAYMENT_RESPONSE = "PAYMENT-RESPONSE";
export const HEADER_PQ402_RECEIPT = "X-PQ402-RECEIPT";
export const HEADER_PQ402_TRANSACTION = "X-PQ402-TRANSACTION";

export const BRIDGE_AUTH_DOMAIN = "pq402-bridge-auth-v1";
export const BRIDGE_TRANSACTION_DOMAIN = "pq402-bridge-transaction-v1";
export const BRIDGE_RECEIPT_DOMAIN = "pq402-delivery-receipt-v1";
export const BRIDGE_CONTEXT = utf8("pq402-mainnet-bridge");
export const RECEIPT_CONTEXT = utf8("pq402-archival-receipt");
export const QAVVI_REVIEW_DOMAIN = "pq402-qavvi-review-v1";
export const QAVVI_POLICY_DOMAIN = "pq402-qavvi-policy-v1";
export const QAVVI_VERDICT_DOMAIN = "pq402-qavvi-verdict-v1";
export const QAVVI_EDGENET_DOMAIN = "pq402-qavvi-edgenet-v1";
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const WEBHOOK_DOMAIN = "pq402-settlement-webhook-v1";
export const WEBHOOK_CONTEXT = utf8("pq402-settlement-webhook");
export const PQ402_WEBHOOK_DOMAIN = "pq402-webhook-v1";
export const PQ402_WEBHOOK_CONTEXT = utf8("pq402-webhook");

/** The most a client pays for one request unless `maxLamports` says otherwise: 0.01 SOL. */
export const DEFAULT_MAX_LAMPORTS = 10_000_000n;
export const U64_MAX = 0xffff_ffff_ffff_ffffn;

export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const AIRDROP_LAMPORTS_DEFAULT = 1_000_000_000;
export const AIRDROP_LAMPORTS_MAX = 1_000_000_000_000;
export const SIGNATURE_FEE_LAMPORTS = 5_000n;

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}
