import { createPaywall, type Facilitator, type PaymentPayload, type SettleResult } from "@pq402xyz/sdk";
import { release, reserve, type Reservation } from "@/lib/agent-policy-budget";
import { broadcastNothing, checkPolicy, CheckList, type Refusal } from "@/lib/agent-policy-check";
import { readEndpoint } from "@/lib/agent-policy-endpoints";
import { ENDPOINTS, formatSol, isEndpoint, MAX_AMOUNT, type Endpoint, type Session } from "@/lib/agent-policy-rules";
import { json, optionsResponse, withCors } from "@/lib/cors";
import { getFacilitator, neverSettle } from "@/lib/facilitator";
import { agentRateLimiter, clientIp, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY_BYTES = 64 * 1024;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Without a payment the answer is 402. With one, the certificate is enforced before anything is co-signed. */
export async function POST(request: Request) {
  const limited = agentRateLimiter.check(clientIp(request));
  if (!limited.allowed) {
    const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
    return json(body, 429, headers, request);
  }
  const answer = (body: unknown, status: number, headers?: HeadersInit) => json(body, status, { "Cache-Control": "no-store", ...headers }, request);

  const text = await readBody(request);
  if (text === null) return answer({ ok: false, error: "body_too_large" }, 413);
  const order = readOrder(text);
  if ("error" in order) return answer({ ok: false, error: order.error }, 400);

  try {
    const facilitator = getFacilitator();
    if (!order.paymentPayload) return withCors(await askForPayment(request, order, facilitator), request);
    return await pay(request, { ...order, paymentPayload: order.paymentPayload }, facilitator, answer);
  } catch {
    // The cause may name an RPC server, so it stays here.
    return answer({ ok: false, error: "service_unavailable" }, 503, { "Retry-After": "5" });
  }
}

type Order = { endpoint: Endpoint; amount: string; certificate?: unknown; paymentPayload?: PaymentPayload };
type PaidOrder = Order & { paymentPayload: PaymentPayload };
type Answer = (body: unknown, status: number, headers?: HeadersInit) => Response;

async function pay(request: Request, order: PaidOrder, facilitator: Facilitator, answer: Answer): Promise<Response> {
  const checks = new CheckList();
  // Time spent on the policy alone, without the lookup or the settlement.
  let policyMs = 0;
  let from = performance.now();
  const pause = () => { policyMs = Math.round((policyMs + performance.now() - from) * 10) / 10; };
  const refuse = ({ code, message }: Refusal, session?: Session) =>
    answer({ ok: false, error: code, message, checks: checks.list(), policyMs, ...(session && { session }) }, 403);

  const allowed = await checkPolicy(order, { facilitator, checks, now: Date.now() });
  pause();
  if ("code" in allowed) {
    if (allowed.transaction) await neverSettle(allowed.transaction);
    return refuse(allowed);
  }
  const { certificate: { id, fields }, transaction, lamports } = allowed;

  // The answer is ready before the money moves, so nobody pays for a failed lookup.
  let data: Record<string, unknown>;
  try {
    data = await readEndpoint[order.endpoint](facilitator.rpc);
  } catch {
    return answer({ ok: false, error: "resource_unavailable" }, 503, { "Retry-After": "5" });
  }

  from = performance.now();
  const cap = Number(fields.sessionCap);
  let reservation: Reservation;
  try {
    reservation = await reserve({ certificateId: id, transaction, lamports, cap, expiresAt: Date.parse(fields.expiresAt), now: Date.now() });
  } catch {
    return answer({ ok: false, error: "policy_store_unavailable" }, 503, { "Retry-After": "5" });
  }
  pause();
  const session = (spent: number): Session => ({ cap: String(cap), spent: String(spent), remaining: String(cap - spent) });
  if (reservation.outcome === "already_used") {
    return refuse(checks.fail("replay", "payment_already_used", "This payment was already sent under this certificate. It counts once."), session(reservation.spent));
  }
  checks.pass("replay");
  if (reservation.outcome === "over_cap") {
    await neverSettle(transaction);
    const left = formatSol(cap - reservation.spent);
    return refuse(checks.fail("session_cap", "session_cap_reached", `${formatSol(lamports)} test SOL is more than the ${left} left of the ${formatSol(cap)} session cap.`), session(reservation.spent));
  }
  checks.pass("session_cap", `${formatSol(reservation.spent)} of ${formatSol(cap)} test SOL used`);

  let attempted = false;
  let settled: SettleResult | undefined;
  const recording: Facilitator = Object.create(facilitator, {
    settle: { value: async (body: Parameters<Facilitator["settle"]>[0]) => { attempted = true; return (settled = await facilitator.settle(body)); } },
  });
  const paywall = paywallFor(order, recording);
  let response: Response;
  let held = true;
  try {
    response = await paywall(paywallRequest(request, order), async (_request, { settle }) =>
      Response.json({
        ok: true, endpoint: order.endpoint, data, transaction: settle.transaction, network: settle.network, amount: settle.amount,
        receipt: settle.receipt, checks: checks.list(), session: session(reservation.spent), policyMs,
      }, { headers: { "Cache-Control": "no-store" } }));
  } finally {
    if (settled ? broadcastNothing(settled) : !attempted) {
      held = await release(id, transaction).then(() => false, () => true);
    }
  }
  if (response.status !== 402) return withCors(response, request);
  // The facilitator didn't settle it. The terms stay as the paywall wrote them.
  const terms = (await response.json()) as Record<string, unknown>;
  const headers = new Headers(response.headers);
  return withCors(Response.json({ ...terms, checks: checks.list(), policyMs, session: session(reservation.spent - (held ? 0 : lamports)), reservationHeld: held }, { status: 402, headers }), request);
}

const paywallFor = ({ endpoint, amount }: Order, facilitator: Facilitator) =>
  createPaywall({ priceLamports: amount, description: ENDPOINTS[endpoint].about, facilitator });
const askForPayment = (request: Request, order: Order, facilitator: Facilitator) =>
  paywallFor(order, facilitator)(paywallRequest(request, order), () => { throw new Error("Unpaid"); });

/**
 * A new request that holds only the payment that was checked. The paywall also reads payments from headers, and one there
 * would skip the policy. The address names the endpoint, so the receipt does too.
 */
function paywallRequest(request: Request, { endpoint, paymentPayload }: Order): Request {
  const url = new URL(request.url);
  url.search = `?endpoint=${endpoint}`;
  return new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(paymentPayload ? { paymentPayload } : {}) });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readOrder(text: string): Order | { error: string } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { error: "invalid_json" };
  }
  if (!isObject(body) || Object.keys(body).some((key) => !["endpoint", "amount", "certificate", "paymentPayload"].includes(key))) return { error: "invalid_request" };
  const { endpoint, amount, certificate, paymentPayload } = body;
  if (!isEndpoint(endpoint)) return { error: "unknown_endpoint" };
  if (typeof amount !== "string" || !/^[1-9][0-9]{0,9}$/.test(amount) || Number(amount) > MAX_AMOUNT) return { error: "invalid_amount" };
  if (paymentPayload === undefined) return { endpoint, amount };
  if (!isObject(paymentPayload) || !isObject(paymentPayload.accepted) || !isObject(paymentPayload.payload) || typeof paymentPayload.payload.transaction !== "string") {
    return { error: "invalid_payment" };
  }
  return { endpoint, amount, certificate, paymentPayload: paymentPayload as unknown as PaymentPayload };
}

/** Null when the body is too large. Counts what arrives, because Content-Length can be missing or wrong. */
async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_BODY_BYTES) { void reader.cancel().catch(() => undefined); return null; }
    text += decoder.decode(value, { stream: true });
  }
}
