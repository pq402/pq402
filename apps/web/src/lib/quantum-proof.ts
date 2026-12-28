import type { SignedBridgeAuthorization, SignedDeliveryReceipt } from '@pq402xyz/sdk';
import type { CheckSigned, Signed } from './agent-chat-rules';
import { loadSdk } from './live-payment';

type Sdk = Awaited<ReturnType<typeof loadSdk>>;
type Policy = typeof import('./agent-policy');

/** The contexts the SDK uses for receipts and Mainnet authorizations. It doesn't export them. docs/PROTOCOL.md names both, and tests check them against real signatures. */
const RECEIPT_CONTEXT = 'pq402-archival-receipt';
const AUTHORIZATION_CONTEXT = 'pq402-mainnet-bridge';

/** The agent's own signature in a transaction it signed. The other signature in there is PQ402's, still empty. */
export function paymentSigned(sdk: Sdk, wire: Uint8Array, agentPublicKey: Uint8Array, signMs: number): Signed {
  const { message, signatures } = sdk.parseTransactionV2(wire);
  const own = signatures.find(({ publicKey }) => publicKey && sdk.equalBytes(publicKey, agentPublicKey));
  if (!own) throw new Error('The transaction doesn’t carry the agent’s signature.');
  return {
    step: 'payment', scheme: 'ML-DSA-44', message: sdk.bytesToBase64(message), publicKey: sdk.bytesToBase64(agentPublicKey),
    signature: sdk.bytesToBase64(own.signature), signMs,
  };
}

/** The payment authorization on Mainnet. The wallet's own Ed25519 signature is not in it. */
export const authorizationSigned = (sdk: Sdk, { fields, publicKey, signature }: SignedBridgeAuthorization, signMs: number): Signed =>
  ({ step: 'payment', scheme: 'ML-DSA-65', message: sdk.bytesToBase64(sdk.bridgeAuthorizationBytes(fields)), publicKey, signature, signMs });

/** The receipt exactly as it arrived, whether or not it verifies. */
export const receiptSigned = (sdk: Sdk, { fields, publicKey, signature }: SignedDeliveryReceipt): Signed =>
  ({ step: 'receipt', scheme: 'ML-DSA-65', message: sdk.bytesToBase64(sdk.deliveryReceiptBytes(fields)), publicKey, signature, signMs: null });

/** ML-DSA takes a context string beside the message, and each kind of signature has its own. A test network payment's is the address of the key that signed it. */
const CONTEXTS: Record<string, (sdk: Sdk, policy: Policy, publicKey: Uint8Array) => Uint8Array> = {
  'budget ML-DSA-65': (_, policy) => policy.CERTIFICATE_CONTEXT,
  'payment ML-DSA-44': (sdk, _, publicKey) => sdk.findTypedSignerAddress(publicKey).address,
  'payment ML-DSA-65': (sdk) => sdk.utf8ToBytes(AUTHORIZATION_CONTEXT),
  'receipt ML-DSA-65': (sdk) => sdk.utf8ToBytes(RECEIPT_CONTEXT),
};

/**
 * Checks a signature in this browser. `ms` is the verification alone. Data that can't be read is not valid.
 * Rejects only when the code for the check doesn't load, because that says nothing about the signature.
 */
export const checkSigned: CheckSigned = async (signed, flip = false) => {
  const [sdk, policy] = await Promise.all([loadSdk(), import('./agent-policy')]);
  let started: number | null = null;
  try {
    const publicKey = sdk.base64ToBytes(signed.publicKey), signature = sdk.base64ToBytes(signed.signature);
    // Decoding makes a new array, so the flip never reaches the message that is on the page.
    const message = sdk.base64ToBytes(signed.message);
    if (flip) message[message.length >> 1]! ^= 1;
    const context = CONTEXTS[`${signed.step} ${signed.scheme}`]!(sdk, policy, publicKey);
    const verify = signed.scheme === 'ML-DSA-44' ? sdk.verifyMlDsa44 : sdk.verifyMlDsa65;
    started = performance.now();
    const valid = verify(signature, message, publicKey, { context });
    return { valid, ms: performance.now() - started };
  } catch { return { valid: false, ms: started === null ? 0 : performance.now() - started }; }
};
