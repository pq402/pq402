import { base58Encode } from "../base58.js";
import { base64ToBytes, bytesToBase64, equalBytes } from "../bytes.js";
import {
  AIRDROP_LAMPORTS_DEFAULT,
  ASSET_SOL,
  ASSET_USDC,
  BRIDGE_NOTICE,
  EDGENET_RPC_URL,
  MAX_TX_V2_BYTES,
  PQ402_API_BASE,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  SCHEME_EXACT,
  SCHEME_ML_DSA_44,
  USDC_MINT,
  X402_VERSION,
} from "../constants.js";
import { verifyBridgeAuthorization } from "../bridge/authorization.js";
import { isDigest } from "../checkout/order.js";
import { paymentRecipients, type PaymentRecipients } from "../checkout/splits.js";
import { checkBridgeTransaction, checkSignedBridgeTransaction, isMainnetSignature, isMainnetWallet, type BridgeTransactionDigests, type MainnetRpc } from "../bridge/mainnet.js";
import { signDeliveryReceipt, type DeliveryReceiptFields, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { EdgenetRpc, RpcError } from "../solana/rpc.js";
import {
  addressBytes,
  attachSignature,
  computeTransactionId,
  findSystemTransfer,
  isCanonicalPaymentMessage,
  parseTransactionV2,
  requiredFeeLamports,
  verifyTypedSignature,
} from "../solana/txv2.js";
import { transactionIndexKey } from "../solana/txid.js";
import { canonicalJson } from "../bridge/canonical.js";
import type {
  BridgePaymentPayload,
  EdgenetPaymentPayload,
  FacilitatorRequest,
  PaymentRequirements,
  SettleResult,
  VerifyResult,
} from "../x402/types.js";
import { loadFacilitatorKeys, type FacilitatorKeys } from "./keys.js";
import { assertReviewSponsor, holdsSponsorBalance, type ReviewSponsorOptions } from "./sponsor.js";
import { MemoryPaymentStore, type PaymentStore } from "./store.js";

/** Well past blockhash expiry, after which a transaction can no longer land. */
const PAYMENT_CLAIM_TTL_SECONDS = 86_400;
/** A Mainnet payment can be claimed for a day after it lands. The record that it was used lasts twice as long. */
const BRIDGE_MAX_AGE_SECONDS = 86_400;
const RPC_PREFLIGHT_FAILURE = -32002;

export interface FacilitatorOptions {
  keys?: FacilitatorKeys;
  rpc?: EdgenetRpc;
  rpcUrl?: string;
  payTo?: string;
  autoAirdrop?: boolean;
  /** What `rpc` is connected to. Only a simulator is `local-sim`; every payment and receipt says which it was. */
  network?: typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM;
  /** Where this facilitator's API is served, as `/status` and `/supported` report it. Defaults to PQ402's own. */
  apiBase?: string;
  /** Records used payments. Defaults to in-process memory; share one store across instances. */
  store?: PaymentStore;
  /**
   * Accepts Bridge Mode payments, checked through this Mainnet RPC server. Needs `store`: Mainnet can't
   * tell whether a payment has been used, so a store that forgets lets it be used again.
   */
  mainnetRpc?: MainnetRpc;
  /**
   * Off by default. Lets `sponsorsReview` say which wallets hold enough of an SPL token for you to sponsor an optional
   * review. Needs `mainnetRpc`. Verifying and settling payments never look at it.
   */
  reviewSponsor?: ReviewSponsorOptions;
  now?: () => Date;
}

export interface SupportedKind {
  scheme: string;
  network: string;
  extra: Record<string, unknown>;
}

export interface FacilitatorStatus {
  ok: boolean;
  origin: string;
  apiBase: string;
  cluster: string;
  rpcUrl: string;
  health: string | null;
  solanaCore: string | null;
  featureSet: number | null;
  slot: number | null;
  facilitator: {
    address: string;
    publicKey: string;
    bump: number;
    balanceLamports: string | null;
    ephemeralKeys: boolean;
  };
  receiptPublicKey: string;
  payTo: string;
  modes: string[];
  uptimeSeconds: number;
  startedAt: string;
}

const startedAtMs = Date.now();
const startedAtIso = new Date(startedAtMs).toISOString();

export class Facilitator {
  readonly keys: FacilitatorKeys;
  readonly rpc: EdgenetRpc;
  readonly payTo: string;
  readonly autoAirdrop: boolean;
  readonly network: typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM;
  readonly mainnetRpc: MainnetRpc | null;
  private readonly reviewSponsor: ReviewSponsorOptions | null;
  private readonly apiBase: string;
  private readonly now: () => Date;
  private readonly store: PaymentStore;

  constructor(options: FacilitatorOptions = {}) {
    // The default RPC server is Edgenet's, whose payments must never be labeled as simulated.
    if (options.network === NETWORK_LOCAL_SIM && !options.rpc && !options.rpcUrl) {
      throw new Error(`A ${NETWORK_LOCAL_SIM} facilitator needs the rpc or rpcUrl of the simulator`);
    }
    if (options.mainnetRpc && !options.store) {
      throw new Error("Bridge Mode needs a payment store that survives a restart, such as RedisRestPaymentStore");
    }
    if (options.mainnetRpc && options.network === NETWORK_LOCAL_SIM) {
      throw new Error(`A ${NETWORK_LOCAL_SIM} facilitator can't accept real money`);
    }
    if (options.reviewSponsor) {
      if (!options.mainnetRpc) throw new Error("reviewSponsor needs mainnetRpc, which reads the balances");
      assertReviewSponsor(options.reviewSponsor);
    }
    this.reviewSponsor = options.reviewSponsor ? { ...options.reviewSponsor } : null;
    this.mainnetRpc = options.mainnetRpc ?? null;
    this.keys = options.keys ?? loadFacilitatorKeys();
    this.rpc = options.rpc ?? new EdgenetRpc({ url: options.rpcUrl ?? envUrl() });
    this.payTo = options.payTo ?? envPayTo() ?? base58Encode(this.keys.mldsa44.address);
    this.autoAirdrop = options.autoAirdrop ?? envAutoAirdrop();
    this.network = options.network ?? NETWORK_EDGENET_PQ;
    this.apiBase = options.apiBase ?? PQ402_API_BASE;
    this.store = options.store ?? new MemoryPaymentStore();
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Whether `reviewSponsor` covers this Mainnet wallet. False without that option, and if the balance can't be read.
   * It doesn't show who is asking: have the caller prove that the wallet is theirs first.
   */
  async sponsorsReview(wallet: string): Promise<boolean> {
    return this.reviewSponsor !== null && holdsSponsorBalance(this.mainnetRpc!, this.reviewSponsor, wallet);
  }

  getSupported(): {
    kinds: SupportedKind[];
    x402Version: number;
    origin: string;
    apiBase: string;
    signers: Record<string, string>;
  } {
    return {
      x402Version: X402_VERSION,
      origin: new URL(this.apiBase).origin,
      apiBase: this.apiBase,
      kinds: [
        {
          scheme: SCHEME_EXACT,
          network: this.network,
          extra: {
            asset: ASSET_SOL,
            transactionVersion: 2,
            signatureScheme: "ml-dsa-44",
            feePayer: base58Encode(this.keys.mldsa44.address),
            payTo: this.payTo,
            maxTransactionBytes: MAX_TX_V2_BYTES,
          },
        },
        ...(this.mainnetRpc
          ? [
              {
                scheme: SCHEME_EXACT,
                network: NETWORK_MAINNET_BRIDGE,
                extra: {
                  notice: BRIDGE_NOTICE,
                  assets: [ASSET_SOL, ASSET_USDC],
                  usdcMint: USDC_MINT,
                  authorizationScheme: "ml-dsa-65",
                  transferScheme: "ed25519",
                  commitment: "finalized",
                },
              },
            ]
          : []),
      ],
      signers: {
        [this.network]: base58Encode(this.keys.mldsa44.address),
      },
    };
  }

  async getStatus(): Promise<FacilitatorStatus> {
    const address = base58Encode(this.keys.mldsa44.address);
    let health: string | null = null;
    let solanaCore: string | null = null;
    let featureSet: number | null = null;
    let slot: number | null = null;
    let balanceLamports: string | null = null;
    let ok: boolean;
    const bridgeReady = this.mainnetRpc?.isReady() ?? false;
    try {
      const [healthResult, version, slotResult, balance] = await Promise.all([
        this.rpc.getHealth(),
        this.rpc.getVersion(),
        this.rpc.getSlot(),
        this.rpc.getBalance(address),
      ]);
      health = healthResult;
      solanaCore = version["solana-core"];
      featureSet = version["feature-set"];
      slot = slotResult;
      balanceLamports = balance.toString();
      ok = healthResult === "ok";
      if (this.autoAirdrop && balance < 50_000_000n) {
        await this.ensureFeePayerFunds();
        balanceLamports = (await this.rpc.getBalance(address)).toString();
      }
    } catch {
      ok = false;
    }
    return {
      ok,
      origin: new URL(this.apiBase).origin,
      apiBase: this.apiBase,
      cluster: this.network === NETWORK_LOCAL_SIM ? NETWORK_LOCAL_SIM : "edgenet",
      rpcUrl: this.rpc.url,
      health,
      solanaCore,
      featureSet,
      slot,
      facilitator: {
        address,
        publicKey: bytesToBase64(this.keys.mldsa44.publicKey),
        bump: this.keys.mldsa44.bump,
        balanceLamports,
        ephemeralKeys: this.keys.ephemeral,
      },
      receiptPublicKey: bytesToBase64(this.keys.mldsa65.publicKey),
      payTo: this.payTo,
      // Without Mainnet, nobody should be asked for real money.
      modes: [this.network, ...((await bridgeReady) ? [NETWORK_MAINNET_BRIDGE] : [])],
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      startedAt: startedAtIso,
    };
  }

  async verify(request: FacilitatorRequest): Promise<VerifyResult> {
    try {
      this.assertEnvelope(request);
      const network = request.paymentRequirements.network;
      if (network === this.network) return await this.verifyEdgenet(request);
      if (network === NETWORK_MAINNET_BRIDGE) return await this.verifyBridge(request);
      return { isValid: false, invalidReason: "unsupported_network" };
    } catch (error) {
      return {
        isValid: false,
        invalidReason: "invalid_payload",
        invalidMessage: error instanceof Error ? error.message : "invalid payload",
      };
    }
  }

  async settle(request: FacilitatorRequest): Promise<SettleResult> {
    const verified = await this.verify(request);
    if (!verified.isValid) {
      return {
        success: false,
        errorReason: verified.invalidReason ?? "invalid_payload",
        errorMessage: verified.invalidMessage,
        payer: verified.payer,
        transaction: "",
        network: String(request?.paymentRequirements?.network ?? ""),
      };
    }

    if (request.paymentRequirements.network === NETWORK_MAINNET_BRIDGE) return this.settleBridge(request, verified);
    return this.settleEdgenet(request, verified.payer);
  }

  async faucet(address: string, lamports = AIRDROP_LAMPORTS_DEFAULT): Promise<{ signature: string; address: string; lamports: number }> {
    addressBytes(address);
    const signature = await this.rpc.requestAirdrop(address, lamports);
    const status = await this.rpc.confirm(signature);
    if (status.err) throw new Error(`Airdrop failed: ${JSON.stringify(status.err)}`);
    return { signature, address, lamports };
  }

  private assertEnvelope(request: FacilitatorRequest): void {
    if (request.x402Version !== X402_VERSION) throw new Error("x402Version must be 2");
    if (!request.paymentPayload || !request.paymentRequirements) {
      throw new Error("paymentPayload and paymentRequirements are required");
    }
    if (!request.paymentPayload.accepted || !request.paymentPayload.payload) {
      throw new Error("paymentPayload.accepted and paymentPayload.payload are required");
    }
    if (!/^[0-9]{1,20}$/.test(String(request.paymentRequirements.amount))) {
      throw new Error("amount must be a whole number");
    }
    if (request.paymentPayload.accepted.network !== request.paymentRequirements.network) {
      throw new Error("accepted network does not match paymentRequirements");
    }
    if (request.paymentPayload.accepted.amount !== request.paymentRequirements.amount) {
      throw new Error("accepted amount does not match paymentRequirements");
    }
    if (request.paymentPayload.accepted.payTo !== request.paymentRequirements.payTo) {
      throw new Error("accepted payTo does not match paymentRequirements");
    }
  }

  private async verifyEdgenet(request: FacilitatorRequest): Promise<VerifyResult> {
    const payload = request.paymentPayload.payload as EdgenetPaymentPayload;
    if (payload.mode !== this.network) {
      return { isValid: false, invalidReason: "mode_mismatch" };
    }
    const requirements = request.paymentRequirements;
    if (requirements.asset !== ASSET_SOL && requirements.asset !== "lamports") {
      return { isValid: false, invalidReason: "unsupported_asset" };
    }
    const wire = base64ToBytes(payload.transaction);
    if (wire.length > MAX_TX_V2_BYTES) {
      return { isValid: false, invalidReason: "transaction_too_large" };
    }
    const parsed = parseTransactionV2(wire);
    if (parsed.numRequiredSignatures !== 2) {
      return { isValid: false, invalidReason: "expected_dual_mldsa44_signers" };
    }
    if (parsed.signatures.some((sig) => sig.scheme !== SCHEME_ML_DSA_44)) {
      return { isValid: false, invalidReason: "ed25519_signer_not_allowed" };
    }

    const feePayer = base58Encode(parsed.addresses[0]!);
    const expectedFeePayer = base58Encode(this.keys.mldsa44.address);
    if (feePayer !== expectedFeePayer || payload.feePayer !== expectedFeePayer) {
      return { isValid: false, invalidReason: "fee_payer_mismatch", payer: payload.payer };
    }

    const feeSig = parsed.signatures[0]!;
    if (!feeSig.publicKey || !equalBytes(feeSig.publicKey, this.keys.mldsa44.publicKey)) {
      return { isValid: false, invalidReason: "fee_payer_key_mismatch", payer: payload.payer };
    }

    if (!verifyTypedSignature(parsed, 1)) {
      return { isValid: false, invalidReason: "invalid_agent_signature", payer: payload.payer };
    }

    const payer = base58Encode(parsed.addresses[1]!);
    if (payload.payer !== payer) {
      return { isValid: false, invalidReason: "payer_mismatch", payer };
    }

    const { payTo, splits } = termsOf(requirements);
    const transfer = findSystemTransfer(parsed);
    if (!transfer) return { isValid: false, invalidReason: "missing_sol_transfer", payer };
    const from = base58Encode(parsed.addresses[transfer.fromIndex]!);
    const to = base58Encode(parsed.addresses[transfer.toIndex]!);
    if (from !== payer) return { isValid: false, invalidReason: "transfer_source_mismatch", payer };
    if (to !== payTo) return { isValid: false, invalidReason: "transfer_recipient_mismatch", payer };
    if (!splits && transfer.lamports < BigInt(requirements.amount)) {
      return { isValid: false, invalidReason: "insufficient_amount", payer };
    }
    const canonical = isCanonicalPaymentMessage(parsed, {
      feePayer: this.keys.mldsa44.address,
      payer: parsed.addresses[1]!,
      payTo: addressBytes(payTo),
      // A split has to be exact: every share is part of the terms.
      lamports: splits ? BigInt(requirements.amount) : transfer.lamports,
      splits: splits?.map((share) => ({ payTo: addressBytes(share.payTo), lamports: BigInt(share.amount) })),
    });
    if (!canonical && splits) return { isValid: false, invalidReason: "split_mismatch", payer };
    if (!canonical) return { isValid: false, invalidReason: "unexpected_transaction_contents", payer };

    return {
      isValid: true,
      payer,
      extra: {
        transactionId: computeTransactionId(wire),
        feeLamports: requiredFeeLamports(2).toString(),
      },
    };
  }

  /**
   * Bridge Mode: an ordinary Ed25519 transfer on Mainnet, tied to an ML-DSA-65 authorization by its
   * memo. A Mainnet transaction is public, so its signature alone never counts: only whoever
   * holds the authorization can use it, for the URL that it names.
   */
  private async verifyBridge(request: FacilitatorRequest): Promise<VerifyResult> {
    const refuse = (invalidReason: string, invalidMessage?: string): VerifyResult => ({ isValid: false, invalidReason, invalidMessage });
    const payload = request.paymentPayload.payload as BridgePaymentPayload;
    if (payload.mode !== NETWORK_MAINNET_BRIDGE) return refuse("mode_mismatch");
    const { authorization: auth, transaction } = payload;
    const confirmable = this.mainnetRpc && transaction !== undefined;
    // With a transaction, what counts is whether the money moved in time, not when it is claimed.
    const checked = verifyBridgeAuthorization(auth, confirmable ? { at: 0 } : {});
    if (!checked.valid) return refuse(checked.reason ?? "invalid_authorization");
    const { fields } = auth;
    const requirements = request.paymentRequirements;
    const minimum = BigInt(requirements.amount);
    const { payTo, splits, order } = termsOf(requirements);
    if (fields.payTo !== payTo) return refuse("pay_to_mismatch");
    if (BigInt(fields.amount) < minimum) return refuse("insufficient_amount");
    if (fields.asset !== requirements.asset) return refuse("asset_mismatch");
    if (canonicalJson(fields.splits) !== canonicalJson(splits)) return refuse("split_mismatch");
    if (fields.order !== order) return refuse("order_mismatch");
    if (!confirmable) {
      // A signed authorization is a promise, not a payment.
      return {
        ...refuse(
          "bridge_transfer_unconfirmed",
          this.mainnetRpc
            ? "The authorization is valid, but the payment has no Mainnet transaction"
            : "The authorization is valid, but this facilitator doesn't check Mainnet transfers",
        ),
        payer: auth.publicKey,
        extra: { authorizationValid: true, authorizationHash: auth.hash },
      };
    }

    if (fields.asset !== ASSET_SOL && fields.asset !== ASSET_USDC) return refuse("unsupported_asset");
    if (minimum < 1n) return refuse("insufficient_amount");
    if (!(splits ?? [fields]).every((item) => isMainnetWallet(item.payTo))) return refuse("pay_to_mismatch", "payTo is not an ordinary Mainnet wallet");
    if (fields.resource !== request.paymentPayload.resource?.url) return refuse("resource_mismatch");
    if (!isMainnetSignature(transaction)) return refuse("invalid_payload", "transaction is not a Mainnet signature");

    let final: Awaited<ReturnType<MainnetRpc["waitForFinalized"]>>;
    try {
      await this.mainnetRpc!.assertMainnet();
      final = await this.mainnetRpc!.waitForFinalized(transaction);
    } catch {
      // The error could name the RPC server, whose URL may hold a key.
      return refuse("mainnet_unavailable");
    }
    if (!final) return refuse("transaction_not_finalized");
    if (!final.transaction) return refuse("transaction_failed");
    const { blockTime } = final.transaction;
    const paid = checkBridgeTransaction(transaction, final.transaction, {
      payTo: fields.payTo,
      asset: fields.asset,
      authorizationHash: auth.hash,
      minimum: BigInt(fields.amount),
      splits: fields.splits,
    });
    if ("reason" in paid) return refuse(paid.reason);
    if (typeof blockTime !== "number") return refuse("mainnet_unavailable");
    if (blockTime * 1000 > Date.parse(fields.expiresAt)) return refuse("authorization_expired");
    // The claim below is the only record that a transaction was used, so it has to outlive the transaction.
    if (this.now().getTime() - blockTime * 1000 > BRIDGE_MAX_AGE_SECONDS * 1000) return refuse("transaction_too_old");
    let digests: BridgeTransactionDigests | undefined;
    if (fields.transactionDigest !== undefined) {
      // The payer signed for one exact message, so the bytes that landed have to be it.
      const wire = await this.mainnetRpc!.getFinalizedBytes(transaction).catch(() => null);
      if (!wire) return refuse("mainnet_unavailable");
      const same = checkSignedBridgeTransaction(wire, { ...fields, authorizationHash: auth.hash, amount: paid.amount, payer: paid.payer });
      if ("reason" in same) {
        const verdict = same.reason === "qavvi_verdict_mismatch" || (fields.qavviVerdict !== undefined && same.reason === "unexpected_transaction_contents");
        return refuse(verdict ? same.reason : "transaction_digest_mismatch");
      }
      if (same.transaction !== transaction) return refuse("transaction_digest_mismatch");
      digests = same.digests;
    }
    return {
      isValid: true,
      payer: paid.payer,
      extra: { transactionId: transaction, authorizationHash: auth.hash, amount: paid.amount.toString(), ...digests },
    };
  }

  private async settleBridge(request: FacilitatorRequest, verified: VerifyResult): Promise<SettleResult> {
    const { transactionId: transaction, authorizationHash, amount, ...digests } = verified.extra as Record<string, string>;
    const { fields } = (request.paymentPayload.payload as BridgePaymentPayload).authorization;
    const payer = verified.payer!;
    const fail = (errorReason: string): SettleResult => ({
      success: false,
      errorReason,
      payer,
      transaction: transaction!,
      network: NETWORK_MAINNET_BRIDGE,
    });
    // Claimed only now, after every check: a stranger who copied the signature must not be able to use it up.
    try {
      if (!(await this.store.claim(`mainnet:${transaction}`, 2 * BRIDGE_MAX_AGE_SECONDS))) return fail("transaction_replayed");
    } catch {
      return fail("payment_store_unavailable");
    }
    return {
      success: true,
      payer,
      transaction: transaction!,
      network: NETWORK_MAINNET_BRIDGE,
      amount,
      receipt: this.makeReceipt({
        mode: NETWORK_MAINNET_BRIDGE,
        network: NETWORK_MAINNET_BRIDGE,
        transaction: transaction!,
        payer,
        payTo: fields.payTo,
        amount: amount!,
        asset: fields.asset,
        resource: fields.resource,
        authorizationHash,
        // Copied from the authorization, whose signature and format were checked. The review itself isn't checked here.
        ...(fields.qavviCapsuleReview !== undefined && { qavviCapsuleReview: fields.qavviCapsuleReview }),
        // Compared with the terms and the finalized bytes above. The review itself never comes here.
        ...(fields.qavviVerdict !== undefined && { qavviVerdict: fields.qavviVerdict }),
        ...(fields.splits !== undefined && { splits: fields.splits }),
        ...(fields.order !== undefined && { order: fields.order }),
        // Only there if the authorization names a digest, and only after it was compared with the finalized bytes.
        ...digests,
      }),
    };
  }

  private async settleEdgenet(request: FacilitatorRequest, payer?: string): Promise<SettleResult> {
    const payload = request.paymentPayload.payload as EdgenetPaymentPayload;
    const { payTo, splits, order } = termsOf(request.paymentRequirements);
    let wire = base64ToBytes(payload.transaction);
    const parsed = parseTransactionV2(wire);
    if (!verifyTypedSignature(parsed, 0)) {
      wire = attachSignature(wire, 0, this.keys.mldsa44);
    }
    const txid = computeTransactionId(wire);
    const fail = (errorReason: string, errorMessage?: string): SettleResult => ({
      success: false,
      errorReason,
      errorMessage,
      payer,
      transaction: txid,
      network: this.network,
    });

    // Reserve the payment before broadcasting, so simultaneous requests cannot share it.
    try {
      if (!(await this.store.claim(txid, PAYMENT_CLAIM_TTL_SECONDS))) return fail("transaction_replayed");
    } catch {
      return fail("payment_store_unavailable");
    }

    let mayHaveBroadcast = false;
    try {
      // The chain also remembers payments settled by another instance or before a restart.
      const indexKey = transactionIndexKey(txid);
      const landed =
        (await this.rpc.getSignatureStatus(txid)) ?? (await this.rpc.getSignatureStatus(indexKey));
      if (landed) return fail("transaction_replayed");

      if (this.autoAirdrop) await this.ensureFeePayerFunds();
      mayHaveBroadcast = true;
      try {
        await this.rpc.sendTransaction(wire, false);
      } catch (error) {
        if (error instanceof RpcError && /already been processed|AlreadyProcessed/i.test(error.message)) {
          return fail("transaction_replayed");
        }
        // A preflight failure is the one send error that guarantees nothing was broadcast.
        if (error instanceof RpcError && error.code === RPC_PREFLIGHT_FAILURE) mayHaveBroadcast = false;
        throw error;
      }
      await this.rpc.confirm(txid);
      const receipt = this.makeReceipt({
        mode: this.network,
        network: this.network,
        transaction: txid,
        payer: payer ?? payload.payer,
        payTo,
        amount: request.paymentRequirements.amount,
        asset: request.paymentRequirements.asset,
        resource: request.paymentPayload.resource?.url ?? "",
        ...(splits !== undefined && { splits }),
        ...(order !== undefined && { order }),
      });
      return {
        success: true,
        payer: payer ?? payload.payer,
        transaction: txid,
        network: this.network,
        amount: request.paymentRequirements.amount,
        receipt,
        indexKey,
      };
    } catch (error) {
      if (!mayHaveBroadcast) await this.store.release(txid).catch(() => undefined);
      return fail("settlement_failed", error instanceof Error ? error.message : "settlement failed");
    }
  }

  private makeReceipt(fields: Omit<DeliveryReceiptFields, "settledAt">): SignedDeliveryReceipt {
    return signDeliveryReceipt(
      {
        ...fields,
        settledAt: this.now().toISOString(),
      },
      this.keys.mldsa65,
    );
  }

  private async ensureFeePayerFunds(): Promise<void> {
    const address = base58Encode(this.keys.mldsa44.address);
    const balance = await this.rpc.getBalance(address);
    if (balance >= 20_000_000n) return;
    const signature = await this.rpc.requestAirdrop(address, AIRDROP_LAMPORTS_DEFAULT);
    const status = await waitForLegacySignature(this.rpc, signature);
    if (status?.err) throw new Error(`Facilitator airdrop failed: ${JSON.stringify(status.err)}`);
  }
}

/** Who the seller's terms pay and which order they name. Throws if they are malformed. */
function termsOf(requirements: PaymentRequirements): PaymentRecipients & { order?: string } {
  const order = requirements.extra?.orderDigest;
  if (order !== undefined && !isDigest(order)) throw new Error("extra.orderDigest must be 64 lowercase hex characters");
  return { ...paymentRecipients(requirements), order };
}

async function waitForLegacySignature(rpc: EdgenetRpc, signature: string) {
  for (let i = 0; i < 40; i += 1) {
    const status = await rpc.getSignatureStatus(signature);
    if (status?.err) return status;
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return rpc.getSignatureStatus(signature);
}

function envUrl(): string {
  if (typeof process !== "undefined" && process.env?.PQ402_EDGENET_RPC_URL) {
    return process.env.PQ402_EDGENET_RPC_URL;
  }
  return EDGENET_RPC_URL;
}

function envPayTo(): string | undefined {
  if (typeof process !== "undefined" && process.env?.PQ402_PAY_TO?.trim()) {
    return process.env.PQ402_PAY_TO.trim();
  }
  return undefined;
}

function envAutoAirdrop(): boolean {
  if (typeof process === "undefined" || !process.env) return true;
  const value = process.env.PQ402_AUTO_AIRDROP;
  if (value === undefined || value === "") return true;
  return value !== "false" && value !== "0";
}

export function createFacilitator(options?: FacilitatorOptions): Facilitator {
  return new Facilitator(options);
}

export type { PaymentRequirements };
