// The order is for the size of a bundle: modules that have much in common are close together, where gzip finds it.
export { sha256Hash, blake3Hash, hashTransactionMessage } from "./crypto/hash.js";
export {
  EDGENET_RPC_URL,
  PQ402_ORIGIN,
  PQ402_API_BASE,
  TX_VERSION_V2,
  MAX_TX_V2_BYTES,
  ML_DSA44_PUBLIC_KEY_LEN,
  ML_DSA44_SECRET_KEY_LEN,
  ML_DSA44_SIGNATURE_LEN,
  ML_DSA44_TYPED_SIGNATURE_LEN,
  ML_DSA65_PUBLIC_KEY_LEN,
  ML_DSA65_SECRET_KEY_LEN,
  ML_DSA65_SIGNATURE_LEN,
  SCHEME_ED25519,
  SCHEME_ML_DSA_44,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  SCHEME_EXACT,
  SCHEME_EXACT_SPLIT,
  PAY_TO_SPLITS,
  ASSET_SOL,
  ASSET_USDC,
  USDC_MINT,
  USDC_DECIMALS,
  BRIDGE_NOTICE,
  X402_VERSION,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_TRANSACTION,
  AIRDROP_LAMPORTS_DEFAULT,
  AIRDROP_LAMPORTS_MAX,
  DEFAULT_MAX_LAMPORTS,
} from "./constants.js";

export {
  utf8ToBytes,
  bytesToUtf8,
  concatBytes,
  equalBytes,
  bytesToHex,
  hexToBytes,
  bytesToBase64,
  base64ToBytes,
  randomBytes,
} from "./bytes.js";
export { base58Encode, base58Decode } from "./base58.js";

// Next to ML-DSA, because the two libraries have much in common.
export {
  generateKemKeypair,
  decodeKemPublicKey,
  encryptPaidResponse,
  decryptPaidResponse,
  ResponseEncryptionError,
  HEADER_PQ402_KEM_PUBLIC_KEY,
  KEM_ENVELOPE_VERSION,
  MAX_ENCRYPTED_BODY_BYTES,
  ML_KEM768_PUBLIC_KEY_LEN,
  ML_KEM768_SECRET_KEY_LEN,
  ML_KEM768_CIPHERTEXT_LEN,
  type EncryptedResponse,
  type KemKeypair,
  type ResponseEncryptionErrorCode,
} from "./encryption/kem.js";
export {
  generateMlDsa44Keypair,
  deriveMlDsa44Keypair,
  mlDsa44PublicKeyFromSecret,
  signMlDsa44,
  verifyMlDsa44,
  generateMlDsa65Keypair,
  deriveMlDsa65Keypair,
  mlDsa65PublicKeyFromSecret,
  signMlDsa65,
  verifyMlDsa65,
  randomWalletSeed,
  type MlDsaKeypair,
} from "./crypto/mldsa.js";

export {
  isOnCurve,
  createProgramAddress,
  typedSignerAddressAtBump,
  findTypedSignerAddress,
} from "./solana/address.js";
export { transactionIdBytes, transactionIdHex, transactionIndexKey } from "./solana/txid.js";
export {
  parseTransactionV2,
  serializeMessageV2,
  serializeTransactionV2,
  buildDualSignedPaymentMessage,
  signTransactionV2Message,
  attachSignature,
  verifyTypedSignature,
  findSystemTransfer,
  isCanonicalPaymentMessage,
  computeTransactionId,
  estimateDualSignedPaymentSize,
  signerFromKeypair,
  unsignedTypedSignatures,
  encodeMlDsaTypedSignature,
  requiredFeeLamports,
  type PaymentShare,
  type TxV2Signer,
  type ParsedTransactionV2,
} from "./solana/txv2.js";
export { HOSTED_RECEIPT_KEY, receiptKeyFingerprint, decodeReceiptKey } from "./bridge/trust.js";
export {
  MainnetRpc,
  mainnetWalletFromSecretKey,
  isMainnetWallet,
  bridgeMemo,
  usdcAccount,
  buildBridgeTransaction,
  checkSignedBridgeTransaction,
  digestBridgeTransaction,
  type BridgeShare,
  type BridgeTransactionDigests,
  type MainnetWallet,
} from "./bridge/mainnet.js";
export { loadFacilitatorKeys, exportKeyMaterial, type FacilitatorKeys } from "./facilitator/keys.js";
export {
  MemoryPaymentStore,
  RedisRestPaymentStore,
  type PaymentStore,
  type SettlementStore,
  type RedisRestStoreOptions,
} from "./facilitator/store.js";
export { EdgenetRpc, RpcError, type SignatureStatus } from "./solana/rpc.js";

export {
  signBridgeAuthorization,
  verifyBridgeAuthorization,
  bridgeAuthorizationBytes,
  type BridgeAuthorizationFields,
  type SignedBridgeAuthorization,
} from "./bridge/authorization.js";
export {
  signDeliveryReceipt,
  verifyDeliveryReceipt,
  deliveryReceiptBytes,
  type DeliveryReceiptFields,
  type SignedDeliveryReceipt,
} from "./bridge/receipt.js";
// Its checks are much like those of the facilitator and the client around it.
export {
  createPaywall,
  withPq402Paywall,
  nextPaywall,
  expressPaywall,
  type ExactSeller,
  type PaywallOptions,
  type PaywallContext,
} from "./middleware/paywall.js";
export {
  preparePayment,
  sendPayment,
  refusalReason,
  callJson,
  type PreparePaymentOptions,
  type PreparedPayment,
  type PaymentResponse,
} from "./client/pay.js";

export { verifyReceipt, type ReceiptProblem, type ReceiptVerification, type VerifyReceiptOptions } from "./receipts/verify.js";
export {
  inspectBridgeTransaction,
  checkBridgeInstructions,
  type BridgeInspection,
  type BridgeInstruction,
  type ExpectedBridgeInstructions,
} from "./bridge/instructions.js";
export {
  bridgeFetch,
  prepareBridgePayment,
  broadcastBridgePayment,
  BridgePaymentError,
  SUBMIT_REVIEWED,
  type BridgePaymentOptions,
  type BridgeResult,
  type BridgeReviewRequest,
  type BridgeReviewResult,
  type BridgeSignRequest,
  type PreparedBridgePayment,
} from "./client/bridge.js";
export { canonicalJson } from "./bridge/canonical.js";

export {
  createPq402Client,
  pq402Fetch,
  type Pq402Client,
  type Pq402ClientOptions,
} from "./client/fetch.js";
export { isLoopback, isSecureUrl } from "./client/url.js";
export {
  createPaymentPayload,
  selectRequirement,
  usableOffers,
  agentFromKeypair,
  assertWithinLimit,
  readTerms,
  PaymentLimitError,
  type ClientKeys,
  type EdgenetSignRequest,
} from "./client/payment.js";

export { recoverReceipt, type RecoveredReceipt } from "./client/recover.js";

export { createFacilitator, Facilitator, type ExactSettler, type FacilitatorOptions, type FacilitatorStatus, type SupportedKind } from "./facilitator/core.js";
export type { ReviewSponsorOptions } from "./facilitator/sponsor.js";

export { encodeHeaderJson, decodeHeaderJson } from "./x402/codec.js";
export type {
  PaymentRequired,
  PaymentRequirements,
  PaymentPayload,
  VerifyResult,
  SettleResult,
  RecoverResult,
  FacilitatorRequest,
  ResourceInfo,
} from "./x402/types.js";

export {
  qavviReviewDigest,
  qavviReviewChallenge,
  verifyQavviReviewBinding,
  type QavviReviewCheck,
  type QavviReviewProblem,
} from "./qavvi/binding.js";
export {
  checkQavviVerdict,
  qavviPolicyHash,
  type QavviPaymentTerms,
  type QavviVerdict,
  type QavviVerdictProblem,
} from "./qavvi/verdict.js";
export {
  signSettlementWebhook,
  verifySettlementWebhook,
  HEADER_WEBHOOK_ID,
  HEADER_WEBHOOK_TIMESTAMP,
  HEADER_WEBHOOK_SIGNATURE,
  type SignSettlementWebhookInput,
  type SignedWebhook,
  type VerifySettlementWebhookInput,
  type WebhookProblem,
  type WebhookVerification,
} from "./webhooks/index.js";
export {
  createReceiptProof,
  receiptProofBytes,
  HEADER_PQ402_RECEIPT_PROOF,
  RECEIPT_PROOF_CONTEXT,
  type ReceiptProofFields,
  type ReceiptProofInput,
} from "./receipts/proof.js";
export {
  signPQ402Webhook,
  verifyPQ402Webhook,
  webhookKeyId,
  HEADER_PQ402_SIGNATURE,
  HEADER_PQ402_KEY_ID,
  HEADER_PQ402_TIMESTAMP,
  type SignPQ402WebhookInput,
  type VerifyPQ402WebhookInput,
  type PQ402WebhookProblem,
  type PQ402WebhookVerification,
} from "./webhooks/portable.js";
export * from "./checkout/index.js";
export * from "./sessions/index.js";
