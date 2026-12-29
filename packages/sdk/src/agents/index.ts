import { callerSignal } from "../client/in-time.js";
import { createPayer, isOutcomeUnknown, Pq402AgentError, type BudgetLine, type Pq402FetchOptions } from "./payer.js";
import type { PolicyStatus } from "./policy.js";

export {
  Pq402AgentError,
  type AgentErrorCode,
  type AgentPayment,
  type BudgetLine,
  type MainnetSpending,
  type Pq402FetchOptions,
  type Pq402MainnetOptions,
} from "./payer.js";
export {
  createSpendingPolicy,
  type PolicyBlock,
  type PolicyEvent,
  type PolicyHold,
  type PolicyPayment,
  type PolicyStatus,
  type PolicyStore,
  type SpendingLimits,
  type SpendingPolicy,
  type SpendingPolicyOptions,
  type SpendingRules,
} from "./policy.js";
export { createPq402Tool, type Pq402Tool, type Pq402ToolOptions, type Pq402ToolResult } from "./tool.js";

export type Pq402AgentFetch = typeof fetch & {
  /** What was spent or reserved, and what is left. */
  budget(): BudgetLine[];
  /** The status of the spending policy, or null without one. */
  policy(): Promise<PolicyStatus | null>;
};

/**
 * A `fetch` that pays 402 answers by itself, only at the allowed origins and within a hard budget. Throws a
 * `Pq402AgentError` whose `paid` says whether money may have moved. That includes an answer without a 2xx status to a
 * payment that nothing proves: its `Response` is then the error's `cause`. The budget is kept in memory: a new
 * object, or a restart, starts from zero.
 */
export function createPq402Fetch(options: Pq402FetchOptions): Pq402AgentFetch {
  const payer = createPayer(options);
  const pay: typeof fetch = async (input, init) => {
    const { url, method, headers, body, redirect } = new Request(input, init);
    const request = { url, method, headers: new Headers(headers), signal: callerSignal(input, init), redirect };
    const { response, payment } = await payer.request(body ? { ...request, body: await new Response(body).arrayBuffer() } : request);
    if (isOutcomeUnknown(response, payment)) throw new Pq402AgentError("payment_outcome_unknown", { cause: response, paid: "unknown", payment });
    return response;
  };
  return Object.assign(pay, { budget: payer.budget, policy: payer.policy });
}
