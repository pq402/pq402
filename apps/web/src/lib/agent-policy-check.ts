import {
  ASSET_SOL, base58Encode, base64ToBytes, computeTransactionId, findSystemTransfer, parseTransactionV2, SCHEME_EXACT, X402_VERSION,
  type Facilitator, type PaymentPayload, type SettleResult,
} from '@pq402xyz/sdk';
import { isOwnerSignatureValid, readCertificate, validity } from './agent-policy';
import { CHECKS, formatSol, type Certificate, type CheckId, type Endpoint, type PolicyCheck, type PolicyCode } from './agent-policy-rules';

const ORDER = Object.keys(CHECKS) as CheckId[];

/** Records each check as it is made. After a failure, the rest are listed as not run. */
export class CheckList {
  private readonly made: PolicyCheck[] = [];
  pass(id: CheckId, detail?: string) { this.made.push({ id, outcome: 'pass', detail }); }
  fail(id: CheckId, code: PolicyCode, detail: string): Refusal {
    this.made.push({ id, outcome: 'fail', detail });
    return { code, message: detail };
  }
  list(): PolicyCheck[] { return ORDER.map((id) => this.made.find((check) => check.id === id) ?? { id, outcome: 'not_run' }); }
}
/** `transaction` is set once the payment is known to be the certified agent's. */
export type Refusal = { code: PolicyCode; message: string; transaction?: string };
export type Allowed = { certificate: Certificate; transaction: string; lamports: number };

const sol = (lamports: number | string | bigint) => `${formatSol(lamports)} test SOL`;

/**
 * Everything that can be decided without the session budget. It signs and stores nothing.
 * The payer and amount come from the signed transaction, never from what the caller says about it.
 */
export async function checkPolicy(
  input: { certificate?: unknown; paymentPayload: PaymentPayload; endpoint: Endpoint; amount: string },
  { facilitator, checks, now }: { facilitator: Facilitator; checks: CheckList; now: number },
): Promise<Allowed | Refusal> {
  const read = readCertificate(input.certificate);
  if ('problem' in read) return checks.fail('certificate', 'certificate_invalid', read.problem);
  const { certificate } = read;
  const { fields } = certificate;
  checks.pass('certificate');

  if (!isOwnerSignatureValid(certificate)) return checks.fail('owner_signature', 'owner_signature_invalid', 'The owner’s key did not sign these limits.');
  checks.pass('owner_signature');

  const verified = await facilitator.verify({
    x402Version: X402_VERSION, paymentPayload: input.paymentPayload,
    paymentRequirements: { scheme: SCHEME_EXACT, network: facilitator.network, amount: input.amount, asset: ASSET_SOL, payTo: facilitator.payTo, maxTimeoutSeconds: 60 },
  });
  if (!verified.isValid) return checks.fail('payment', 'payment_invalid', `The facilitator refused the payment: ${verified.invalidReason ?? 'invalid_payload'}.`);
  const wire = base64ToBytes((input.paymentPayload.payload as { transaction: string }).transaction);
  const parsed = parseTransactionV2(wire);
  const transfer = findSystemTransfer(parsed)!;
  checks.pass('payment');

  if (base58Encode(parsed.addresses[transfer.fromIndex]!) !== fields.agentAddress) return checks.fail('agent', 'agent_mismatch', 'Another key signed this payment, not the certified agent’s.');
  checks.pass('agent');

  // From here on this is the agent's own payment under its owner's certificate, so a refusal is final for it.
  const transaction = computeTransactionId(wire);
  const refuse = (...reason: Parameters<CheckList['fail']>): Refusal => ({ ...checks.fail(...reason), transaction });

  const state = validity(fields, now);
  if (state === 'not_yet_valid') return refuse('validity', 'certificate_not_yet_valid', 'issuedAt is ahead of the server’s clock.');
  if (state === 'expired') return refuse('validity', 'certificate_expired', `The certificate expired at ${fields.expiresAt}.`);
  checks.pass('validity', `Until ${fields.expiresAt}`);

  if (!fields.scope.includes(input.endpoint)) return refuse('scope', 'endpoint_out_of_scope', `${input.endpoint} is not in the signed scope.`);
  checks.pass('scope', input.endpoint);

  if (transfer.lamports !== BigInt(input.amount)) return refuse('amount', 'amount_mismatch', `The transaction moves ${sol(transfer.lamports)}, not ${sol(input.amount)}.`);
  checks.pass('amount', sol(transfer.lamports));

  if (transfer.lamports > BigInt(fields.maxPerRequest)) return refuse('per_request', 'over_max_per_request', `${sol(transfer.lamports)} is above the ${sol(fields.maxPerRequest)} limit for one request.`);
  checks.pass('per_request', `At most ${sol(fields.maxPerRequest)}`);

  return { certificate, transaction, lamports: Number(transfer.lamports) };
}

/**
 * Edgenet simulates the payment and moves nothing. Null when it would go through, or else what settling it would have answered.
 * Throws when Edgenet can't say.
 */
export async function tryOut({ rpc, network }: Facilitator, paymentPayload: PaymentPayload, transaction: string): Promise<SettleResult | null> {
  // The facilitator hasn't signed yet, so signatures aren't part of it. `verify` checked the agent's.
  const answer = await rpc.call<{ value?: { err?: unknown } }>('simulateTransaction', [
    (paymentPayload.payload as { transaction: string }).transaction, { encoding: 'base64', sigVerify: false, commitment: 'confirmed' },
  ]);
  const problem = answer?.value?.err;
  if (problem === undefined) throw new Error('Unexpected simulation');
  // The last two are about the facilitator's own balance, which it tops up when it settles.
  if (problem === null || problem === 'InsufficientFundsForFee' || problem === 'AccountNotFound') return null;
  // One that already landed may have been paid under another certificate, so its amount stays counted.
  if (problem === 'AlreadyProcessed') return { success: false, errorReason: 'transaction_replayed', transaction, network };
  return { success: false, errorReason: 'settlement_failed', transaction: '', network };
}

/**
 * True only if this settlement attempt certainly broadcast nothing: it stopped at verification, or before the payment was claimed.
 * `settlement_failed` can mean a payment that lands later, and `transaction_replayed` one that already did.
 */
export const broadcastNothing = (result: SettleResult) =>
  !result.success && (result.transaction === '' || result.errorReason === 'payment_store_unavailable');
