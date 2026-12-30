import { afterAll, beforeAll, expect, it } from "vitest";
import { createPq402Fetch, createSpendingPolicy, Pq402AgentError } from "../src/agents/index.js";
import { startSimulator, type Simulator } from "../src/cli/dev/server.js";
import { BridgePaymentError, CheckoutError, type PreparedBridgePayment } from "../src/index.js";

let simulator: Simulator;
beforeAll(async () => {
  simulator = await startSimulator({ port: 0 });
});
afterAll(() => simulator.close());

interface Failure { thrown: Error; at?: "hook" | "fetch"; withPolicy?: boolean; abort?: boolean }

/** Pays a simulated price, with code of the app that fails, and says how it ended and how often a payment was sent. */
async function failing({ thrown, at = "hook", withPolicy = false, abort = false }: Failure) {
  let state: string | null = null;
  const store = { read: async () => state, write: async (next: string) => void (state = next) };
  let sent = 0;
  const stop = new AbortController();
  const pay = createPq402Fetch({
    allowedOrigins: [simulator.origin],
    maxPerCall: 1_000n,
    budget: 1_000_000n,
    ...(withPolicy && { policy: createSpendingPolicy({ store, test: { perDay: { lamports: 1_000_000n } } }) }),
    fetch: (input, init) => {
      if (init?.body && String(input).endsWith("/protected")) sent += 1;
      return at === "fetch" ? Promise.reject(thrown) : fetch(input, init);
    },
    beforeEdgenetSign: () => {
      if (!abort) throw thrown;
      stop.abort(thrown);
    },
  });
  const error = await pay(`${simulator.origin}/protected`, { signal: stop.signal }).then(() => null, (cause: unknown) => cause);
  return { error, sent, reserved: pay.budget()[0]!.reserved };
}

const unpaid = { sent: 0, reserved: "0" };

it.each([
  { at: "hook", withPolicy: false },
  { at: "hook", withPolicy: true },
  { at: "fetch", withPolicy: false },
] as const)("passes on a payment that the app's own code made: %o", async (where) => {
  for (const paid of ["unknown", "yes"] as const) {
    const own = new Pq402AgentError("payment_outcome_unknown", { paid });
    expect(await failing({ thrown: own, ...where })).toEqual({ error: own, ...unpaid });
    expect(await failing({ thrown: new Error("The check failed", { cause: own }), ...where })).toEqual({ error: own, ...unpaid });
    const real = new BridgePaymentError("Real money", paid, {} as PreparedBridgePayment);
    const code = paid === "yes" ? "paid_without_answer" : "payment_outcome_unknown";
    expect(await failing({ thrown: real, ...where })).toMatchObject({ error: { name: "Pq402AgentError", code, paid, cause: real }, ...unpaid });
  }
  const checkout = new CheckoutError("outcome_unknown", "No clear answer", { paid: "unknown" });
  expect(await failing({ thrown: checkout, ...where })).toMatchObject({ error: { code: "payment_outcome_unknown", paid: "unknown", cause: checkout }, ...unpaid });
  const several = new AggregateError([new Error("no"), new Error("The check failed", { cause: checkout })]);
  expect(await failing({ thrown: several, ...where })).toMatchObject({ error: { code: "payment_outcome_unknown", paid: "unknown", cause: several }, ...unpaid });
  // As many as `Promise.any` can give, and one that can't be read.
  const unreadable = Object.defineProperty(new Error("no"), "cause", { get: () => { throw new TypeError("unreadable"); } });
  for (const count of [60, 9_000]) {
    const many = new AggregateError([...Array.from({ length: count }, () => new Error("no"))], "all failed", { cause: new Error("The check failed", { cause: checkout }) });
    expect(await failing({ thrown: many, ...where })).toMatchObject({ error: { code: "payment_outcome_unknown", paid: "unknown" }, ...unpaid });
  }
  // Beyond the limit of the search, one that isn't wrapped is still found.
  const flood = new AggregateError([...Array.from({ length: 200_000 }, () => new Error("no")), checkout]);
  expect(await failing({ thrown: flood, ...where })).toMatchObject({ error: { code: "payment_outcome_unknown", paid: "unknown" }, ...unpaid });
  const last = new AggregateError([unreadable, ...Array.from({ length: 60 }, () => new Error("no")), new Error("The check failed", { cause: checkout })]);
  expect(await failing({ thrown: last, ...where })).toMatchObject({ error: { code: "payment_outcome_unknown", paid: "unknown" }, ...unpaid });
});

it("says that nothing was paid if the app's code refuses for another reason", async () => {
  const loop = new Error("a cause that is its own");
  loop.cause = loop;
  const several: AggregateError = new AggregateError([loop, new Error("no")]);
  several.errors.push(several);
  for (const thrown of [new Error("no"), loop, several, new Pq402AgentError("over_budget"), new BridgePaymentError("Cancelled", "no", {} as PreparedBridgePayment)]) {
    expect(await failing({ thrown })).toMatchObject({ error: { code: "payment_not_made", paid: "no", cause: thrown }, ...unpaid });
    expect(await failing({ thrown, at: "fetch" })).toMatchObject({ error: { code: "request_failed", paid: "no", cause: thrown }, ...unpaid });
  }
});

it.each([true, false])("says that nothing was paid if the reason of an abort is another payment's error, with a policy: %s", async (withPolicy) => {
  const thrown = new Pq402AgentError("payment_outcome_unknown", { paid: "unknown" });
  expect(await failing({ thrown, abort: true, withPolicy })).toMatchObject({ error: { code: "payment_not_made", paid: "no" }, ...unpaid });
});
