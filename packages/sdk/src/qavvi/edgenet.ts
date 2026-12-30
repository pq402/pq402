import { canonicalBytes } from "../bridge/canonical.js";
import { QAVVI_EDGENET_DOMAIN } from "../constants.js";
import {
  base58Decode,
  buildDualSignedPaymentMessage,
  bytesToHex,
  EdgenetRpc,
  equalBytes,
  NETWORK_EDGENET_PQ,
  randomBytes,
  sha256Hash,
  type EdgenetSignRequest,
} from "../index.js";
import { loadQavvi } from "./load.js";

/**
 * Qavvi's hosted Intel TDX worker, as `@qavvi/capsules` 0.32 pins it. The package's own Edgenet client names an Edgenet that
 * was since replaced, so its lower-level functions are used here with the same worker, measurements and checks. A test
 * compares these values with the package.
 */
const WORKER = "eacac8db5f10a43e95c1f9dd3a399b934e0aa57cfc6ccdbd9877c537599e7bc3";
const WORKER_URL = "https://qavvi.xyz/api/solana/v1/tdx";
const MEASUREMENTS = {
  mrTd: "2a674327c50218dba880066b349b8d559d749ed68dce33fd651c184a877d084b07a9e583767a7ad5da13ed91deec2b70",
  rtMr0: "68102e7b524af310f7b7d426ce75481e36c40f5d513a9009c046e9d37e31551f0134d954b496a3357fd61d03f07ffe96",
  rtMr1: "21d36d7a206505748362d8d6621add7d1ffd286f9f0621a9186f78f4cf83d7534453349f8ba88e4855e43c083628c33a",
  rtMr2: "d234c5ee806a40c0290470f72eba805ef56d002a03b671b663370d9567a4fde7e0e9b16860a12bf4c5bbafa75f5a85a6",
  rtMr3: "715e984b58f46e655449b51141a39bacd805c1ec93005b95468e01fe2fa532f072731613ab95000a0c39509b60f30006",
  mrConfigId: "0326a43eb1bffa1428e0400c32ad6a1e24ad9f90a723afd0b691efc6390a3b28fd000000000000000000000000000000",
  mrOwner: "0".repeat(96),
  mrOwnerConfig: "0".repeat(96),
};
const MAX_COLLATERAL_CHARS = 512 * 1024;

export interface QavviEdgenetGuardOptions {
  /** The most that one payment may move, in lamports. All recipients of a split payment count together. */
  maxLamports: bigint;
  /** Called with a review that passed, before the wallet signs. If it throws, nothing is signed or sent. */
  onReview?: (review: QavviEdgenetReview) => Promise<void> | void;
  /** Where the guard reads the genesis hash that goes into the policy. */
  rpc?: EdgenetRpc;
}

/** A review that passed. */
export interface QavviEdgenetReview {
  /** The review's ID, or one for each recipient. */
  reviewIds: string[];
  /** The transaction that would be signed, as its BLAKE3 ID. The review's challenge commits to it. */
  transaction: string;
  payer: string;
  amount: string;
  maxLamports: string;
  challenge: string;
  workerPin: string;
  /** When the worker signed, by its own clock, in Unix milliseconds. */
  reviewedAt: number;
  expiresAt: number;
}

/** The payment is outside the guard's policy. Nothing was signed, and nothing was sent to anyone. */
export class QavviPolicyError extends Error {
  readonly code = "qavvi_policy_refused";
  /** The reason exactly as the policy check gave it. */
  readonly reason: string;
  readonly amount: string;
  readonly maxLamports: string;
  constructor(reason: string, amount: string, maxLamports: string) {
    super(`The Qavvi guard refused the payment before signing: ${reason} Amount: ${amount} lamports. Limit: ${maxLamports} lamports.`);
    this.reason = reason;
    this.amount = amount;
    this.maxLamports = maxLamports;
    this.name = "QavviPolicyError";
  }
}

/**
 * A `beforeEdgenetSign` hook for `preparePayment`, `createPq402Client`, `createPq402Fetch`, `createPaymentPayload` and
 * `createSessionClient`: an optional check of each Edgenet payment by `@qavvi/capsules`, a separate open-source package, before the wallet signs.
 *
 * PQ402 first compares every byte of the TransactionV2 message with the payment. The policy check of `@qavvi/capsules` then
 * runs here, on a stand-in with the same payer, recipient, amount and blockhash. If it passes, Qavvi's Intel TDX worker
 * makes the same check and signs it, with a challenge that commits to the exact message. Whatever fails, nothing is signed.
 */
export function createQavviEdgenetGuard(options: QavviEdgenetGuardOptions): (request: EdgenetSignRequest) => Promise<void> {
  const { maxLamports, onReview } = options;
  if (!(maxLamports >= 1n)) throw new Error("maxLamports must be above zero");
  const limit = String(maxLamports);
  return async (request) => {
    const { network, payer: sender, amount, recentBlockhash, message, transaction } = request;
    if (network !== NETWORK_EDGENET_PQ) throw new Error(`The Qavvi guard reviews only payments on ${NETWORK_EDGENET_PQ}, so nothing was signed`);
    if (!equalBytes(expectedMessage(request), message)) throw new Error("The transaction isn't exactly the payment that would be reviewed, so nothing was signed");
    const [capsules, { createTdxVerifier }, { capsuleHttpTransport }] = await loadQavvi(() =>
      Promise.all([import("@qavvi/capsules"), import("@qavvi/capsules/tdx/verify"), import("@qavvi/capsules/http")]),
    );
    const genesisHash = await (options.rpc ?? new EdgenetRpc()).call<string>("getGenesisHash");
    const shares = request.splits ?? [{ payTo: request.payTo, amount }];
    if (shares.length > 1 && BigInt(amount) > maxLamports) throw new QavviPolicyError("The recipients together get more than the limit.", amount, limit);
    const reviews = shares.map((share) => {
      const policy = { genesisHash, sender, recipient: share.payTo, maxLamports: limit };
      const standIn = capsules.createTransferMessage({ sender, recipient: share.payTo, lamports: share.amount, recentBlockhash, format: "v0" });
      try {
        capsules.reviewTransfer(standIn, policy);
      } catch (error) {
        throw new QavviPolicyError((error as Error).message, amount, limit);
      }
      return { policy, message: standIn };
    });

    // The nonce makes each challenge new, and the transaction ID is a hash of the whole message.
    const nonce = bytesToHex(randomBytes(32));
    const challenge = bytesToHex(sha256Hash(canonicalBytes(QAVVI_EDGENET_DOMAIN, { nonce, genesisHash, transaction })));
    const context = {
      challenge,
      workerPin: WORKER,
      verifyHardware: createTdxVerifier({ measurements: MEASUREMENTS, loadCollateral }),
    };
    const transport = capsuleHttpTransport({ url: WORKER_URL });
    const passed = await Promise.all(
      reviews.map(async (review) => {
        const disclosure = await capsules.reviewSolanaTransaction({ ...context, ...review, transport, walletPolicy: true });
        // Checks the worker's signature, Intel's quote and the binding to this policy, message and challenge once more.
        const checked = await capsules.inspectSolanaTransaction({ ...context, ...review, ...disclosure });
        return { ...checked, issuedAt: disclosure.capsule.evidence.receipt.issuedAt };
      }),
    );
    const expiresAt = Math.min(...passed.map((review) => review.expiresAt));
    if (!passed.every((review) => review.hardwareVerified) || !(expiresAt > Date.now())) throw new Error("Qavvi's review has expired, so nothing was signed");
    await onReview?.({
      reviewIds: passed.map((review) => review.reviewId),
      transaction, payer: sender, amount, maxLamports: limit, challenge, workerPin: WORKER,
      reviewedAt: Math.max(...passed.map((review) => review.issuedAt)),
      expiresAt,
    });
    // `onReview` may have waited for a person.
    if (!(expiresAt > Date.now())) throw new Error("Qavvi's review has expired, so nothing was signed");
  };
}

function expectedMessage({ feePayer, payer, payTo, amount, splits, recentBlockhash }: EdgenetSignRequest): Uint8Array {
  return buildDualSignedPaymentMessage({
    feePayer: base58Decode(feePayer),
    payer: base58Decode(payer),
    payTo: base58Decode(payTo),
    lamports: BigInt(amount),
    splits: splits?.map((share) => ({ payTo: base58Decode(share.payTo), lamports: BigInt(share.amount) })),
    recentBlockhash,
  }).message;
}

/** Intel's certificates and revocation lists, as Qavvi relays them. Intel signs them, so the relay can't change them. */
async function loadCollateral(): Promise<object> {
  const response = await fetch(`${WORKER_URL}/collateral`, { credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  if (response.status !== 200 || text.length > MAX_COLLATERAL_CHARS) throw new Error("Intel's verification data couldn't be loaded");
  return JSON.parse(text) as object;
}
