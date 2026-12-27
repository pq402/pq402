import { createPaywall, type PaymentRequired } from '@pq402xyz/sdk';
import { isCap, SessionRefusal, sessionTerms } from './session';
import { depositFacilitator } from './session-deposit';
import { SESSION_LIMITS } from './session-rules';

/** The 402 terms of a session's deposit. `/sessions/open` and the paid MCP tools ask for the same one. */
export async function depositTerms(resource: string, cap: unknown = String(SESSION_LIMITS.minCap)): Promise<PaymentRequired> {
  if (!isCap(cap)) throw new SessionRefusal(400, 'invalid_cap', `cap must be a string of lamports from ${SESSION_LIMITS.minCap} to ${SESSION_LIMITS.maxCap}.`);
  const paywall = createPaywall({ priceLamports: cap, description: 'Deposit for a PQ402 agent session', facilitator: depositFacilitator() });
  // Only the address goes in. A payment in a header has no signed open request, so it must not settle.
  const response = await paywall(new Request(resource, { method: 'POST' }), () => { throw new Error('Unpaid'); });
  const terms = (await response.json()) as PaymentRequired;
  return { ...terms, accepts: terms.accepts.map((item) => ({ ...item, extra: { ...item.extra, session: sessionTerms() } })) };
}
