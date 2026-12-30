import { createPaywall, type Facilitator, type PaymentPayload, type SettleResult } from "@pq402xyz/sdk";
import { release, reserve, type Reservation } from "@/lib/agent-policy-budget";
import { broadcastNothing, checkPolicy, CheckList, tryOut, type Refusal } from "@/lib/agent-policy-check";
import { readEndpoint } from "@/lib/agent-policy-endpoints";
import { ENDPOINTS, fixedPrice, formatSol, isEndpoint, MAX_AMOUNT, type Endpoint, type EndpointInput, type Session } from "@/lib/agent-policy-rules";
import { json, optionsResponse, withCors } from "@/lib/cors";
import { getFacilitator, neverSettle } from "@/lib/facilitator";
import { MAX_RESOURCE_URL, Unavailable } from "@/lib/paid";
import { auditInput } from "@/lib/paid-audit";
import { publicUrl } from "@/lib/public-origin";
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

type Order = { endpoint: Endpoint; amount: string; input: EndpointInput; certificate?: unknown; paymentPayload?: PaymentPayload };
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

  // The answer is ready before the money moves, so nobody pays for a failed lookup. The payment is reserved and
  // tried out before that, so that one that can't pay doesn't use up the Mainnet allowance.
  let data: Record<string, unknown> = {};
  let unpayable: SettleResult | null = null;
  try {
    if (fixedPrice(order.endpoint) !== null) unpayable = await tryOut(facilitator, order.paymentPayload, transaction);
    if (!unpayable) data = await readEndpoint[order.endpoint](facilitator.rpc, order.input);
  } catch (error) {
    // If this fails, the amount stays counted, which is the safe side.
    await release(id, transaction).catch(() => undefined);
    return answer({ ok: false, error: "resource_unavailable" }, 503, { "Retry-After": error instanceof Unavailable ? String(error.retryAfterSeconds) : "5" });
  }

  let attempted = false;
  let settled: SettleResult | undefined;
  const recording: Facilitator = Object.create(facilitator, {
    settle: { value: async (body: Parameters<Facilitator["settle"]>[0]) => { attempted = true; return (settled = unpayable ?? (await facilitator.settle(body))); } },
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
 * would skip the policy. The URL names the endpoint and what was asked, so the receipt does too.
 */
function paywallRequest(request: Request, { paymentPayload, ...order }: Order): Request {
  const url = new URL(publicUrl(request));
  url.search = resourceSearch(order);
  return new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(paymentPayload ? { paymentPayload } : {}) });
}

/** A checked address is base58, so nothing here needs escaping. */
const resourceSearch = ({ endpoint, input }: Pick<Order, "endpoint" | "input">) => `?endpoint=${endpoint}${input.address ? `&address=${input.address}` : ""}`;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readOrder(text: string): Order | { error: string } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { error: "invalid_json" };
  }
  if (!isObject(body) || Object.keys(body).some((key) => !["endpoint", "amount", "input", "certificate", "paymentPayload"].includes(key))) return { error: "invalid_request" };
  const { endpoint, amount, certificate, paymentPayload } = body;
  if (!isEndpoint(endpoint)) return { error: "unknown_endpoint" };
  if (typeof amount !== "string" || !/^[1-9][0-9]{0,9}$/.test(amount) || Number(amount) > MAX_AMOUNT) return { error: "invalid_amount" };
  const price = fixedPrice(endpoint);
  if (price !== null && amount !== String(price)) return { error: "invalid_amount" };
  const input = readInput(endpoint, body.input);
  if ("error" in input) return input;
  if (paymentPayload === undefined) return { endpoint, amount, input };
  if (!isObject(paymentPayload) || !isObject(paymentPayload.accepted) || !isObject(paymentPayload.payload) || typeof paymentPayload.payload.transaction !== "string") {
    return { error: "invalid_payment" };
  }
  // The payer writes this and doesn't sign it. It stops a payment quoted for one address from buying another by mistake, and each payment buys one answer anyway.
  if (price !== null && !isFor(paymentPayload.resource, resourceSearch({ endpoint, input }))) return { error: "resource_mismatch" };
  return { endpoint, amount, input, certificate, paymentPayload: paymentPayload as unknown as PaymentPayload };
}

function readInput(endpoint: Endpoint, value: unknown): EndpointInput | { error: string } {
  if (endpoint !== "mainnet/quantum-audit") return value === undefined ? {} : { error: "invalid_request" };
  if (value === undefined) return { error: "address_required" };
  if (!isObject(value) || Object.keys(value).some((key) => key !== "address")) return { error: "invalid_request" };
  if (value.address === undefined) return { error: "address_required" };
  if (typeof value.address !== "string" || value.address.length > 100) return { error: "invalid_address" };
  try {
    return { address: auditInput(value.address) };
  } catch {
    return { error: "invalid_address" };
  }
}

function isFor(resource: unknown, search: string): boolean {
  if (!isObject(resource) || typeof resource.url !== "string" || resource.url.length > MAX_RESOURCE_URL) return false;
  try {
    return new URL(resource.url).search === search;
  } catch {
    return false;
  }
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
