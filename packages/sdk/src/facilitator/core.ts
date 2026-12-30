import { base58Encode } from "../base58.js";
import { base64ToBytes, bytesToBase64, bytesToHex, equalBytes } from "../bytes.js";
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
import { isDigest, isWholeNumber } from "../checks.js";
import { paymentRecipients, type PaymentRecipients } from "../checkout/splits.js";
import { checkBridgeTransaction, checkSignedBridgeTransaction, isMainnetSignature, isMainnetWallet, type BridgeTransactionDigests, type MainnetRpc } from "../bridge/mainnet.js";
import { signDeliveryReceipt, type DeliveryReceiptFields, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { EdgenetRpc, RpcError, sleep } from "../solana/rpc.js";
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
  RecoverResult,
  SettleResult,
  VerifyResult,
} from "../x402/types.js";
import { loadFacilitatorKeys, type FacilitatorKeys } from "./keys.js";
import { assertReviewSponsor, holdsSponsorBalance, type ReviewSponsorOptions } from "./sponsor.js";
import { dropRecord, finishRecord, hashTerms, inTime, openRecord, parseRecord, sealRecord, startRecord, type SettlementRecord } from "./settlements.js";
import { MemoryPaymentStore, PLAIN_CLAIM, settlementStore, type PaymentStore, type SettlementStore } from "./store.js";

/** Well past blockhash expiry, after which a transaction can no longer land. */
const PAYMENT_CLAIM_TTL_SECONDS = 86_400;
/** A Mainnet payment can be claimed for a day after it lands. The record that it was used lasts twice as long. */
const BRIDGE_MAX_AGE_SECONDS = 86_400;
const BRIDGE_CLAIM_TTL_SECONDS = 2 * BRIDGE_MAX_AGE_SECONDS;
/** Clocks differ. An old transaction landed at least a day before, because its claim had to expire first. */
const LANDED_TOLERANCE_MS = 3_600_000;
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
  /**
   * Off by default. Settles standard x402 `exact` payments too, for clients that don't know PQ402. Comes from
   * `createExactFacilitator` in `@pq402xyz/sdk/x402`. Its key pays their network fees.
   */
  exact?: ExactSettler;
  now?: () => Date;
}

/** Settles standard x402 payments on one network, which PQ402's own networks are told apart from by name. */
export interface ExactSettler {
  readonly network: string;
  readonly feePayer: string;
  supported(): SupportedKind;
  isReady(): Promise<boolean>;
  verify(request: FacilitatorRequest): Promise<VerifyResult>;
  settle(request: FacilitatorRequest): Promise<SettleResult>;
}

export interface SupportedKind {
  x402Version: number;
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
  /** Whether the store keeps what `recoverReceipt` needs. */
  receiptRecovery: boolean;
  modes: string[];
  uptimeSeconds: number;
  startedAt: string;
}

type ReceiptDraft = Omit<DeliveryReceiptFields, "settledAt">;
type BridgeEvidence = { transactionId: string; authorizationHash: string; amount: string } & Partial<BridgeTransactionDigests>;
type BridgeCheck = (VerifyResult & { isValid: false }) | (VerifyResult & { isValid: true; blockTime: number; extra: BridgeEvidence });
type NoReceipt = (errorReason: string, errorMessage?: string, transaction?: string) => RecoverResult;

/** The same answer for a payment that was never settled here and for one with other terms, so that it gives nothing away. */
const NOT_FOUND = ["receipt_not_found", "No settlement here matches this payment and these terms. That doesn't show that it wasn't paid: look the transaction up before paying again"] as const;
const UNKNOWN = ["settlement_unknown", "The payment may have gone through, and the network can't confirm it now. Ask again later, and don't pay again before looking the transaction up"] as const;
const UNREADABLE = ["receipt_unreadable", "The payment was settled here, but this facilitator's receipt key can't open its receipt, perhaps because the key has changed. Don't pay again"] as const;
const UNAVAILABLE = ["recovery_unavailable", "This facilitator's payment store doesn't keep what this needs"] as const;

const startedAtMs = Date.now();
const startedAtIso = new Date(startedAtMs).toISOString();

export class Facilitator {
  readonly keys: FacilitatorKeys;
  readonly rpc: EdgenetRpc;
  readonly payTo: string;
  readonly autoAirdrop: boolean;
  readonly network: typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM;
  readonly mainnetRpc: MainnetRpc | null;
  readonly exact: ExactSettler | null;
  private readonly reviewSponsor: ReviewSponsorOptions | null;
  private readonly apiBase: string;
  private readonly now: () => Date;
  private readonly store: PaymentStore;
  /** The same store, or null if it can't keep settlement records. */
  private readonly records: SettlementStore | null;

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
    this.keys = options.keys ?? loadFacilitatorKeys();
    this.rpc = options.rpc ?? new EdgenetRpc({ url: options.rpcUrl ?? envUrl() });
    this.payTo = options.payTo ?? envPayTo() ?? base58Encode(this.keys.mldsa44.address);
    this.autoAirdrop = options.autoAirdrop ?? envAutoAirdrop();
    this.network = options.network ?? NETWORK_EDGENET_PQ;
    this.mainnetRpc = options.mainnetRpc ?? null;
    this.reviewSponsor = options.reviewSponsor ? { ...options.reviewSponsor } : null;
    this.exact = options.exact ?? null;
    this.apiBase = options.apiBase ?? PQ402_API_BASE;
    this.now = options.now ?? (() => new Date());
    this.store = options.store ?? new MemoryPaymentStore();
    this.records = settlementStore(this.store);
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
    extensions: string[];
    signers: Record<string, string[]>;
  } {
    return {
      x402Version: X402_VERSION,
      origin: new URL(this.apiBase).origin,
      apiBase: this.apiBase,
      kinds: [
        {
          x402Version: X402_VERSION,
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
                x402Version: X402_VERSION,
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
        ...(this.exact ? [this.exact.supported()] : []),
      ],
      extensions: [],
      // The official x402 packages refuse the whole answer if a network's signers aren't a list.
      signers: {
        [this.network]: [base58Encode(this.keys.mldsa44.address)],
        ...(this.exact && { [this.exact.network]: [this.exact.feePayer] }),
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
      // Public, so only the origin. Paywalls on the same computer need the simulator's whole address.
      rpcUrl: this.network === NETWORK_LOCAL_SIM ? this.rpc.url : originOf(this.rpc.url),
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
      receiptPublicKey: this.receiptKey(),
      payTo: this.payTo,
      receiptRecovery: this.records !== null,
      // Without Mainnet, nobody should be asked for real money.
      modes: [this.network, ...((await bridgeReady) ? [NETWORK_MAINNET_BRIDGE] : [])],
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      startedAt: startedAtIso,
    };
  }

  async verify(request: FacilitatorRequest): Promise<VerifyResult> {
    try {
      if (this.exact?.network === networkOf(request)) return await this.exact.verify(request);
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
    if (this.exact?.network === networkOf(request)) return this.exact.settle(request);
    const verified = await this.verify(request);
    if (!verified.isValid) {
      return {
        success: false,
        errorReason: verified.invalidReason ?? "invalid_payload",
        errorMessage: verified.invalidMessage,
        payer: verified.payer,
        transaction: "",
        network: networkOf(request),
      };
    }

    if (request.paymentRequirements.network === NETWORK_MAINNET_BRIDGE) return this.settleBridge(request, verified);
    return this.settleEdgenet(request, verified.payer);
  }

  /**
   * Hands out the receipt of a payment that was settled here before, for example because the answer to `settle` was lost.
   * Takes the same request as `settle`, so only someone with the whole signed payment and its exact terms gets anything.
   *
   * It settles, claims and sends nothing, and it isn't proof that something is still owed: the first `settle` may have been
   * answered and delivered. If no receipt was saved, the chain is asked, and a payment it can't confirm stays unknown.
   *
   * `admit` is called once the payment's signatures and terms are checked, before the store or the chain is asked for the
   * receipt. If it returns false, the answer is `rate_limited`, so a limit there counts no junk.
   */
  async recoverReceipt(request: FacilitatorRequest, options: { admit?: () => boolean } = {}): Promise<RecoverResult> {
    const network = networkOf(request);
    const none = (errorReason: string, errorMessage?: string, transaction = ""): RecoverResult => ({ recovered: false, errorReason, ...(errorMessage && { errorMessage }), transaction, network });
    try {
      this.assertEnvelope(request);
      const bridge = network === NETWORK_MAINNET_BRIDGE;
      if (!bridge && network !== this.network) return none("unsupported_network");
      const checked = bridge ? this.checkBridgeOffline(request) : await this.verifyEdgenet(request);
      if (checked && !checked.isValid) return none(checked.invalidReason ?? "invalid_payload", checked.invalidMessage);
      if (options.admit && !options.admit()) return none("rate_limited");
      return await (bridge ? this.recoverBridge(request, none) : this.recoverEdgenet(request, checked!, none));
    } catch (error) {
      return none("invalid_payload", error instanceof Error ? error.message : "invalid payload");
    }
  }

  private async recoverEdgenet(request: FacilitatorRequest, { payer, extra }: VerifyResult, none: NoReceipt): Promise<RecoverResult> {
    const id = extra!.transactionId as string;
    if (!this.records) return none(...UNAVAILABLE, id);
    const asked = this.edgenetReceipt(request, id, payer!);
    const terms = hashEdgenetTerms(request, asked);
    const own = async (record: SettlementRecord) => record.holder !== undefined && (await inTime(this.records!.claimHolder(id))) === record.holder;
    try {
      const text = await inTime(this.records.readRecord(id));
      const record = parseRecord(text);
      if (record?.terms !== terms) return none(...NOT_FOUND, id);
      if (record.sealed) return this.original(record, asked) ?? none(...UNREADABLE, id);
      // Left over from a payment that was given up. The transaction names no URL, so it may since have paid for something else.
      if (!(await own(record))) return none(...NOT_FOUND, id);
      const status = await this.rpc
        .getSignatureStatus(id)
        .then(async (found) => found ?? (await this.rpc.getSignatureStatus(transactionIndexKey(id))))
        .catch(() => null);
      const settled = status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized";
      if (!settled) return none(...UNKNOWN, id);
      if (status.err) return none("transaction_failed", "The transaction failed on-chain, so no money moved", id);
      // Landed long before this claim: it paid for something else, under a claim that has expired.
      const landedAt = await this.rpc.call<unknown>("getBlockTime", [status.slot]).catch(() => null);
      if (typeof landedAt !== "number") return none(...UNKNOWN, id);
      if (landedAt * 1000 < Date.parse(record.at) - LANDED_TOLERANCE_MS) return none(...NOT_FOUND, id);
      // The claim still stands after the payment landed, so nobody else can have sent it in between.
      if (!(await own(record))) return none(...NOT_FOUND, id);
      return await this.signAgain(id, text, record, asked, record.at, PAYMENT_CLAIM_TTL_SECONDS, none);
    } catch {
      return none("payment_store_unavailable", undefined, id);
    }
  }

  private async recoverBridge(request: FacilitatorRequest, none: NoReceipt): Promise<RecoverResult> {
    const transaction = (request.paymentPayload.payload as BridgePaymentPayload).transaction!;
    const { fields, hash } = (request.paymentPayload.payload as BridgePaymentPayload).authorization;
    if (!this.records) return none(...UNAVAILABLE, transaction);
    const id = bridgeId(transaction);
    const terms = hashBridgeTerms(request, transaction);
    // The claim itself names the terms. Those of versions before 0.10.0 don't, and then only the price that was signed counts.
    const own = async () => {
      const holder = await inTime(this.records!.claimHolder(id));
      return holder?.startsWith(bridgeHolder(terms)) || (holder === PLAIN_CLAIM && request.paymentRequirements.amount === fields.amount);
    };
    try {
      const text = await inTime(this.records.readRecord(id));
      const record = parseRecord(text);
      if (record?.sealed) {
        if (record.terms !== terms) return none(...NOT_FOUND, transaction);
        // The payer and the amount that was sent are in the record.
        return this.original(record, this.bridgeReceipt(request, transaction, "", { authorizationHash: hash, amount: "" }), fields.nonce) ?? none(...UNREADABLE, transaction);
      }
      // Claimed here, but the receipt wasn't saved. The transaction names the authorization, so the chain still shows what was settled.
      if (!(await own())) return none(...NOT_FOUND, transaction);
      const paid = await this.checkBridgeOnChain(request, Infinity);
      if (!paid.isValid) {
        return ["mainnet_unavailable", "transaction_not_finalized"].includes(paid.invalidReason!) ? none(...UNKNOWN, transaction) : none(...NOT_FOUND, transaction);
      }
      if (!(await own())) return none(...NOT_FOUND, transaction);
      const { blockTime, extra } = paid;
      const at = new Date(blockTime * 1000).toISOString();
      return await this.signAgain(id, text, { v: 1, terms, at }, this.bridgeReceipt(request, transaction, paid.payer!, extra), at, BRIDGE_CLAIM_TTL_SECONDS, none, fields.nonce);
    } catch {
      return none("payment_store_unavailable", undefined, transaction);
    }
  }

  private original(record: SettlementRecord, asked: ReceiptDraft, nonce?: string): RecoverResult | null {
    const receipt = openRecord(record, asked, this.receiptKey(), nonce);
    return receipt && { recovered: true, reissued: false, receipt, transaction: receipt.fields.transaction, network: receipt.fields.network };
  }

  /**
   * Dated when the payment was taken, so that it doesn't look newer. Hands out only what it could save in place of exactly the
   * record it read. Throws if the store can't say.
   */
  private async signAgain(id: string, before: string | null, record: SettlementRecord, asked: ReceiptDraft, settledAt: string, ttlSeconds: number, none: NoReceipt, nonce?: string): Promise<RecoverResult> {
    const receipt = this.makeReceipt(asked, settledAt);
    const sealed = sealRecord(record, receipt, nonce);
    const kept = await finishRecord(this.records!, id, before, sealed, ttlSeconds);
    if (kept === sealed) return { recovered: true, reissued: true, receipt, transaction: asked.transaction, network: asked.network };
    // The settlement that is being recovered was still running, and finished first.
    return (kept && this.original(kept, asked, nonce)) ?? none(...NOT_FOUND, asked.transaction);
  }

  /** Saves the receipt of a settlement whose money has moved. Whatever goes wrong here, the settlement stands. */
  private async keepReceipt(id: string, before: SettlementRecord | null, record: SettlementRecord, receipt: SignedDeliveryReceipt, ttlSeconds: number, nonce?: string): Promise<SignedDeliveryReceipt> {
    if (!this.records) return receipt;
    try {
      const sealed = sealRecord(record, receipt, nonce);
      const kept = await finishRecord(this.records, id, before && JSON.stringify(before), sealed, ttlSeconds);
      return (kept && kept !== sealed && openRecord(kept, receipt.fields, this.receiptKey(), nonce)) || receipt;
    } catch {
      return receipt;
    }
  }

  private receiptKey(): string {
    return bytesToBase64(this.keys.mldsa65.publicKey);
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
    const { amount, network } = request.paymentRequirements;
    // A Mainnet transfer was sent before it comes here, so its terms are only read, whatever their form.
    const sent = network === NETWORK_MAINNET_BRIDGE && (request.paymentPayload.payload as BridgePaymentPayload).transaction !== undefined;
    const isText = (value: unknown) => sent || typeof value === "string";
    if (!isWholeNumber(amount) || !isText(amount)) throw new Error("amount must be a whole number as a string");
    // On Edgenet it is hashed after the payment is claimed, where nesting that is too deep would leave the claim behind.
    if (!isText(request.paymentPayload.resource?.url ?? "")) throw new Error("resource.url must be a string");
    for (const name of ["network", "amount", "payTo"] as const) {
      if (request.paymentPayload.accepted[name] !== request.paymentRequirements[name]) {
        throw new Error(`accepted ${name} does not match paymentRequirements`);
      }
    }
  }

  private async verifyEdgenet(request: FacilitatorRequest): Promise<VerifyResult> {
    const payload = request.paymentPayload.payload as EdgenetPaymentPayload;
    if (payload.mode !== this.network) {
      return refuse("mode_mismatch");
    }
    const requirements = request.paymentRequirements;
    if (requirements.asset !== ASSET_SOL && requirements.asset !== "lamports") {
      return refuse("unsupported_asset");
    }
    const wire = base64ToBytes(payload.transaction);
    if (wire.length > MAX_TX_V2_BYTES) {
      return refuse("transaction_too_large");
    }
    const parsed = parseTransactionV2(wire);
    if (parsed.numRequiredSignatures !== 2) {
      return refuse("expected_dual_mldsa44_signers");
    }
    if (parsed.signatures.some((sig) => sig.scheme !== SCHEME_ML_DSA_44)) {
      return refuse("ed25519_signer_not_allowed");
    }

    const feePayer = base58Encode(parsed.addresses[0]!);
    const expectedFeePayer = base58Encode(this.keys.mldsa44.address);
    if (feePayer !== expectedFeePayer || payload.feePayer !== expectedFeePayer) {
      return { ...refuse("fee_payer_mismatch"), payer: payload.payer };
    }

    const feeSig = parsed.signatures[0]!;
    if (!feeSig.publicKey || !equalBytes(feeSig.publicKey, this.keys.mldsa44.publicKey)) {
      return { ...refuse("fee_payer_key_mismatch"), payer: payload.payer };
    }

    if (!verifyTypedSignature(parsed, 1)) {
      return { ...refuse("invalid_agent_signature"), payer: payload.payer };
    }

    const payer = base58Encode(parsed.addresses[1]!);
    if (payload.payer !== payer) {
      return { ...refuse("payer_mismatch"), payer };
    }

    const { payTo, splits } = termsOf(requirements);
    const transfer = findSystemTransfer(parsed);
    if (!transfer) return { ...refuse("missing_sol_transfer"), payer };
    const from = base58Encode(parsed.addresses[transfer.fromIndex]!);
    const to = base58Encode(parsed.addresses[transfer.toIndex]!);
    if (from !== payer) return { ...refuse("transfer_source_mismatch"), payer };
    if (to !== payTo) return { ...refuse("transfer_recipient_mismatch"), payer };
    if (!splits && transfer.lamports < BigInt(requirements.amount)) {
      return { ...refuse("insufficient_amount"), payer };
    }
    const canonical = isCanonicalPaymentMessage(parsed, {
      feePayer: this.keys.mldsa44.address,
      payer: parsed.addresses[1]!,
      payTo: addressBytes(payTo),
      // A split has to be exact: every share is part of the terms.
      lamports: splits ? BigInt(requirements.amount) : transfer.lamports,
      splits: splits?.map((share) => ({ payTo: addressBytes(share.payTo), lamports: BigInt(share.amount) })),
    });
    if (!canonical && splits) return { ...refuse("split_mismatch"), payer };
    if (!canonical) return { ...refuse("unexpected_transaction_contents"), payer };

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
    const refused = this.checkBridgeOffline(request);
    if (refused) return refused;
    const checked = await this.checkBridgeOnChain(request, BRIDGE_MAX_AGE_SECONDS);
    if (!checked.isValid) return checked;
    const { isValid, payer, extra } = checked;
    return { isValid, payer, extra };
  }

  /** Everything that the authorization and the terms themselves say. Null if nothing is wrong. */
  private checkBridgeOffline(request: FacilitatorRequest): VerifyResult | null {
    const payload = request.paymentPayload.payload as BridgePaymentPayload;
    if (payload.mode !== NETWORK_MAINNET_BRIDGE) return refuse("mode_mismatch");
    const { authorization: auth, transaction } = payload;
    const confirmable = this.mainnetRpc && transaction !== undefined;
    // With a transaction, what counts is whether the money moved in time, not when it is claimed.
    const checked = verifyBridgeAuthorization(auth, transaction === undefined ? {} : { at: confirmable ? 0 : Date.now() });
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
    if (transaction === undefined) {
      if (typeof fields.amount !== "string") return refuse("invalid_authorization");
      if (typeof fields.resource !== "string") return refuse("resource_mismatch");
    }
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
    return null;
  }

  /** What Mainnet says about a payment that passed `checkBridgeOffline`. */
  private async checkBridgeOnChain(request: FacilitatorRequest, maxAgeSeconds: number): Promise<BridgeCheck> {
    const payload = request.paymentPayload.payload as BridgePaymentPayload;
    const { fields, hash: authorizationHash } = payload.authorization;
    const transaction = payload.transaction!;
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
      authorizationHash,
      minimum: BigInt(fields.amount),
      splits: fields.splits,
    });
    if ("reason" in paid) return refuse(paid.reason);
    if (typeof blockTime !== "number") return refuse("mainnet_unavailable");
    if (blockTime * 1000 > Date.parse(fields.expiresAt)) return refuse("authorization_expired");
    // The claim below is the only record that a transaction was used, so it has to outlive the transaction.
    if (this.now().getTime() - blockTime * 1000 > maxAgeSeconds * 1000) return refuse("transaction_too_old");
    let digests: BridgeTransactionDigests | undefined;
    if (fields.transactionDigest !== undefined) {
      // The payer signed for one exact message, so the bytes that landed have to be it.
      const wire = await this.mainnetRpc!.getFinalizedBytes(transaction).catch(() => null);
      if (!wire) return refuse("mainnet_unavailable");
      const same = checkSignedBridgeTransaction(wire, { ...fields, authorizationHash, amount: paid.amount, payer: paid.payer });
      if ("reason" in same) {
        const verdict = same.reason === "qavvi_verdict_mismatch" || (fields.qavviVerdict !== undefined && same.reason === "unexpected_transaction_contents");
        return refuse(verdict ? same.reason : "transaction_digest_mismatch");
      }
      if (same.transaction !== transaction) return refuse("transaction_digest_mismatch");
      digests = same.digests;
    }
    return {
      isValid: true,
      blockTime,
      payer: paid.payer,
      extra: { transactionId: transaction, authorizationHash, amount: paid.amount.toString(), ...digests },
    };
  }

  private async settleBridge(request: FacilitatorRequest, verified: VerifyResult): Promise<SettleResult> {
    const extra = verified.extra as BridgeEvidence;
    const transaction = extra.transactionId;
    const payer = verified.payer!;
    const fail = (errorReason: string): SettleResult => ({
      success: false,
      errorReason,
      payer,
      transaction,
      network: NETWORK_MAINNET_BRIDGE,
    });
    const terms = hashBridgeTerms(request, transaction);
    // Claimed only now, after every check: a stranger who copied the signature must not be able to use it up.
    try {
      if (!(await this.claim(bridgeId(transaction), BRIDGE_CLAIM_TTL_SECONDS, `${bridgeHolder(terms)}:${randomId()}`))) return fail("transaction_replayed");
    } catch {
      return fail("payment_store_unavailable");
    }
    const at = this.now().toISOString();
    const receipt = this.makeReceipt(this.bridgeReceipt(request, transaction, payer, extra), at);
    const record: SettlementRecord = { v: 1, terms, at };
    return {
      success: true,
      payer,
      transaction,
      network: NETWORK_MAINNET_BRIDGE,
      amount: extra.amount,
      receipt: await this.keepReceipt(bridgeId(transaction), null, record, receipt, BRIDGE_CLAIM_TTL_SECONDS, (request.paymentPayload.payload as BridgePaymentPayload).authorization.fields.nonce),
    };
  }

  private bridgeReceipt(request: FacilitatorRequest, transaction: string, payer: string, evidence: Omit<BridgeEvidence, "transactionId">): ReceiptDraft {
    const { fields } = (request.paymentPayload.payload as BridgePaymentPayload).authorization;
    const { authorizationHash, amount, transactionDigest = fields.transactionDigest, messageSha256, messageBlake3 } = evidence;
    return {
      mode: NETWORK_MAINNET_BRIDGE,
      network: NETWORK_MAINNET_BRIDGE,
      transaction,
      payer,
      payTo: fields.payTo,
      amount,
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
      ...(transactionDigest !== undefined && { transactionDigest }),
      ...(messageSha256 !== undefined && { messageSha256 }),
      ...(messageBlake3 !== undefined && { messageBlake3 }),
    };
  }

  private async settleEdgenet(request: FacilitatorRequest, payer?: string): Promise<SettleResult> {
    const payload = request.paymentPayload.payload as EdgenetPaymentPayload;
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
    const holder = `settle:${randomId()}`;
    try {
      if (!(await this.claim(txid, PAYMENT_CLAIM_TTL_SECONDS, holder))) return fail("transaction_replayed");
    } catch {
      return fail("payment_store_unavailable");
    }

    let mayHaveBroadcast = false;
    const asked = this.edgenetReceipt(request, txid, payer ?? payload.payer);
    const record: SettlementRecord = { v: 1, terms: hashEdgenetTerms(request, asked), at: this.now().toISOString(), holder };
    const forget = async () => {
      if (this.records) await dropRecord(this.records, txid, record);
    };
    try {
      // The chain also remembers payments settled by another instance or before a restart.
      const indexKey = transactionIndexKey(txid);
      const landed =
        (await this.rpc.getSignatureStatus(txid)) ?? (await this.rpc.getSignatureStatus(indexKey));
      if (landed) return fail("transaction_replayed");

      if (this.autoAirdrop) await this.ensureFeePayerFunds();
      if (this.records) {
        // Before the money can move: if this process then stops, the record says what the payment was for.
        try {
          if (!(await startRecord(this.records, txid, record, PAYMENT_CLAIM_TTL_SECONDS))) return fail("transaction_replayed");
        } catch {
          await forget();
          await inTime(this.store.release(txid)).catch(() => undefined);
          return fail("payment_store_unavailable");
        }
      }
      mayHaveBroadcast = true;
      let answered = true;
      // Only needed if the answer below is lost, so nothing waits for it.
      const slotBefore = this.rpc.getSlot().catch(() => null);
      try {
        await this.rpc.sendTransaction(wire, false);
      } catch (error) {
        if (error instanceof RpcError && /already been processed|AlreadyProcessed/i.test(error.message)) {
          // Somebody else settled it, perhaps for other terms.
          await forget();
          return fail("transaction_replayed");
        }
        // A preflight failure is the one send error that guarantees nothing was broadcast.
        if (error instanceof RpcError && error.code === RPC_PREFLIGHT_FAILURE) mayHaveBroadcast = false;
        // JSON-RPC error codes are negative: the node refused. Otherwise its answer is lost, and only the chain knows. Never send again.
        if (error instanceof RpcError && error.code! < 0) throw error;
        answered = false;
      }
      const { slot } = await this.rpc.confirm(txid);
      // Without the node's word that it took the transaction now, it may have landed earlier, for something else.
      if (!answered && !(slot > ((await slotBefore) ?? Infinity))) throw new Error("The payment can't be confirmed as a new one");
      const receipt = await this.keepReceipt(txid, record, record, this.makeReceipt(asked), PAYMENT_CLAIM_TTL_SECONDS);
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
      if (!mayHaveBroadcast) {
        await forget();
        await inTime(this.store.release(txid)).catch(() => undefined);
      }
      return fail("settlement_failed", settleProblem(error));
    }
  }

  /**
   * `holder` has to be new for each attempt. If the answer to the claim is lost, or is about a command that something on the way
   * sent twice, it shows whether this attempt or another one has the claim.
   */
  private async claim(id: string, ttlSeconds: number, holder: string): Promise<boolean> {
    if (!this.records) return this.store.claim(id, ttlSeconds);
    const store = this.store as SettlementStore;
    let claimed: boolean | null = null;
    try {
      claimed = await store.claim(id, ttlSeconds, holder);
    } catch {
      // It may have been made. Asked below.
    }
    if (claimed) return true;
    const kept = await inTime(store.claimHolder(id)).catch(() => null);
    if (kept === holder) return true;
    if (claimed === null && kept === null) throw new Error("The payment store didn't answer");
    return false;
  }

  private edgenetReceipt(request: FacilitatorRequest, transaction: string, payer: string): ReceiptDraft {
    const { payTo, splits, order } = termsOf(request.paymentRequirements);
    return {
      mode: this.network,
      network: this.network,
      transaction,
      payer,
      payTo,
      amount: request.paymentRequirements.amount,
      asset: request.paymentRequirements.asset,
      resource: request.paymentPayload.resource?.url ?? "",
      ...(splits !== undefined && { splits }),
      ...(order !== undefined && { order }),
    };
  }

  private makeReceipt(fields: ReceiptDraft, settledAt = this.now().toISOString()): SignedDeliveryReceipt {
    return signDeliveryReceipt({ ...fields, settledAt }, this.keys.mldsa65);
  }

  private async ensureFeePayerFunds(): Promise<void> {
    const address = base58Encode(this.keys.mldsa44.address);
    const balance = await this.rpc.getBalance(address);
    if (balance >= 20_000_000n) return;
    try {
      const signature = await this.rpc.requestAirdrop(address, AIRDROP_LAMPORTS_DEFAULT);
      const status = await waitForLegacySignature(this.rpc, signature);
      if (status?.err) throw new Error(`Facilitator airdrop failed: ${JSON.stringify(status.err)}`);
    } catch (error) {
      // What is left can still pay for this payment.
      if (balance < requiredFeeLamports(2)) throw error;
    }
  }
}

/** Who the seller's terms pay and which order they name. Throws if they are malformed. */
function termsOf(requirements: PaymentRequirements): PaymentRecipients & { order?: string } {
  const order = requirements.extra?.orderDigest;
  if (order !== undefined && !isDigest(order)) throw new Error("extra.orderDigest must be 64 lowercase hex characters");
  return { ...paymentRecipients(requirements), order };
}

/** Parsed JSON can hold an object here that String() can't convert. */
const networkOf = (request: FacilitatorRequest): string => {
  const network: unknown = request?.paymentRequirements?.network;
  return typeof network === "string" ? network : "";
};

const refuse = (invalidReason: string, invalidMessage?: string): VerifyResult & { isValid: false } => ({ isValid: false, invalidReason, invalidMessage });

/** Where the claim and the record of a Mainnet payment are kept. */
const bridgeId = (transaction: string) => `mainnet:${transaction}`;
/**
 * A Mainnet claim names its terms, so a receipt can only be signed again for what was settled. A random part follows, which
 * claims of 0.10.1 and earlier don't have.
 */
const bridgeHolder = (terms: string) => `terms:${terms}`;
const randomId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

function hashEdgenetTerms({ paymentRequirements }: FacilitatorRequest, { network, transaction, payTo, amount, asset, resource, splits, order }: ReceiptDraft): string {
  return hashTerms({ network, transaction, scheme: paymentRequirements.scheme, payTo, amount, asset, resource, splits, order });
}

function hashBridgeTerms({ paymentPayload, paymentRequirements }: FacilitatorRequest, transaction: string): string {
  const { fields, hash } = (paymentPayload.payload as BridgePaymentPayload).authorization;
  const { scheme, amount } = paymentRequirements;
  const { network, payTo, asset, resource, splits, order, nonce } = fields;
  return hashTerms({ network, transaction, scheme, payTo, amount, asset, resource, splits, order, authorizationHash: hash, nonce });
}

async function waitForLegacySignature(rpc: EdgenetRpc, signature: string) {
  for (let i = 0; i < 40; i += 1) {
    const status = await rpc.getSignatureStatus(signature);
    if (status?.err) return status;
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      return status;
    }
    await sleep(500);
  }
  return rpc.getSignatureStatus(signature);
}

/** Fixed messages, because the RPC server's own can say anything. */
function settleProblem(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  if (/insufficient ?funds ?for ?rent/i.test(text)) return "An account would hold less than the network's minimum. The recipient's address may be new";
  if (/insufficient|no record of a prior credit|custom program error: 0x1\b/i.test(text)) return "Insufficient funds";
  if (/blockhash not found|BlockhashNotFound/i.test(text)) return "Blockhash not found";
  return "The network didn't accept or confirm the payment";
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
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
