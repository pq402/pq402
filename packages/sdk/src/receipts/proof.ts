import { bytesToBase64, randomBytes, trimEndChar, utf8ToBytes } from "../bytes.js";
import { base58Encode } from "../base58.js";
import type { BridgeAuthorizationFields } from "../bridge/authorization.js";
import { canonicalBytes, canonicalHashHex, canonicalJson } from "../bridge/canonical.js";
import type { SignedDeliveryReceipt } from "../bridge/receipt.js";
import { HOSTED_RECEIPT_KEY, receiptKeyFingerprint } from "../bridge/trust.js";
import { isSecureUrl } from "../client/url.js";
import { BRIDGE_AUTH_DOMAIN, HEADER_PQ402_RECEIPT, ML_DSA44_PUBLIC_KEY_LEN, NETWORK_MAINNET_BRIDGE } from "../constants.js";
import { signMlDsa44, signMlDsa65 } from "../crypto/mldsa.js";
import { findTypedSignerAddress } from "../solana/address.js";

export const HEADER_PQ402_RECEIPT_PROOF = "X-PQ402-RECEIPT-PROOF";
/** No transaction, authorization or session message uses it, so none of those signatures can pass as a proof, or the other way round. */
export const RECEIPT_PROOF_CONTEXT: Uint8Array = utf8ToBytes("pq402-receipt-proof");
const PROOF_DOMAIN = "pq402-receipt-proof-v1";

/** What the payer signs to show that a receipt is theirs. It is never sent whole: the server fills in what it was asked for. */
export interface ReceiptProofFields {
  method: string;
  url: string;
  /** The receipt's `hash`. */
  receipt: string;
  issuedAt: string;
  /** 16 random bytes, base64url. */
  nonce: string;
}

export const receiptProofBytes = (fields: ReceiptProofFields): Uint8Array => canonicalBytes(PROOF_DOMAIN, fields);

export interface ReceiptProofInput {
  receipt: SignedDeliveryReceipt;
  /** The key that paid. Edgenet: your ML-DSA-44 wallet. Mainnet Bridge: the ML-DSA-65 `authorizationKey`. */
  key: { publicKey: Uint8Array; secretKey?: Uint8Array };
  /** Mainnet Bridge only: the authorization you paid with, `payment.payload.payload.authorization`. The receipt names its hash. */
  authorization?: { fields: BridgeAuthorizationFields };
  /** The exact URL you are about to request, and its method. The default is `GET`. */
  url: string | URL;
  method?: string;
}

/**
 * The headers that open a route behind `requireReceipt`: your receipt, and a fresh signature by the key that paid. Good
 * for one request to this method and URL, for about a minute. Makes no network call. Throws if the key isn't the payer's.
 */
export function createReceiptProof({ receipt, key, authorization, url: address, method = "GET" }: ReceiptProofInput): Record<string, string> {
  const url = new URL(address);
  url.hash = "";
  if (!isSecureUrl(url)) throw new Error("A receipt proof is only for https, or for localhost");
  if (!key.secretKey) throw new Error("The key that paid has to be able to sign");
  const { fields } = receipt;
  const bridge = fields.network === NETWORK_MAINNET_BRIDGE;
  if (bridge) {
    const matches =
      authorization !== undefined &&
      authorization.fields.payerPublicKey === bytesToBase64(key.publicKey) &&
      canonicalHashHex(BRIDGE_AUTH_DOMAIN, authorization.fields) === fields.authorizationHash;
    if (!matches) throw new Error("A Mainnet Bridge receipt needs the authorization that it names, and the key that signed it");
  } else if (key.publicKey.length !== ML_DSA44_PUBLIC_KEY_LEN || base58Encode(findTypedSignerAddress(key.publicKey).address) !== fields.payer) {
    throw new Error("This key isn't the payer of the receipt");
  }

  const issuedAt = new Date().toISOString();
  const nonce = base64Url(randomBytes(16));
  const message = receiptProofBytes({ method: method.toUpperCase(), url: url.href, receipt: receipt.hash, issuedAt, nonce });
  const signature = (bridge ? signMlDsa65 : signMlDsa44)(message, key.secretKey, { context: RECEIPT_PROOF_CONTEXT });
  // The key comes in the last part already. Sent twice, it would take the headers over the 16 KB that Node.js accepts.
  const named = bridge && { authorization: { ...authorization!.fields, payerPublicKey: undefined } };
  return {
    [HEADER_PQ402_RECEIPT]: parts(fields, standardToUrl(receipt.signature), ...(receiptKeyFingerprint(receipt.publicKey) === HOSTED_RECEIPT_KEY ? [] : [standardToUrl(receipt.publicKey)])),
    [HEADER_PQ402_RECEIPT_PROOF]: parts({ issuedAt, nonce, ...named }, base64Url(signature), base64Url(key.publicKey)),
  };
}

const standardToUrl = (value: string) => trimEndChar(value.replace(/\+/g, "-").replace(/\//g, "_"), "=");
const base64Url = (bytes: Uint8Array) => standardToUrl(bytesToBase64(bytes));
/** Base64 around base64 would add a third, so keys and signatures stand beside the JSON. */
const parts = (json: unknown, ...keys: string[]) => [base64Url(utf8ToBytes(canonicalJson(json))), ...keys].join(".");
