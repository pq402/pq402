import { bytesToUtf8, concatBytes, HEADER_PAYMENT_SIGNATURE, type PaywallOptions } from "../index.js";
import { createReceiptGate, type ReceiptAccess, type RequireReceiptOptions } from "../receipts/gate.js";
import { createCharge, PAID_CACHE_CONTROL, refusal, unreadablePayment, type Payment } from "./charge.js";
import { dropInCharge, PQ402OptionsError, type PQ402ErrorCode, type PQ402Options, type VerifiedPayment } from "./drop-in.js";
import { requestUrl } from "./request-url.js";

export { PQ402OptionsError };
export type { PQ402ErrorCode, PQ402Options, VerifiedPayment };
export type { Payment, PaywallOptions, ReceiptAccess, RequireReceiptOptions };

/** A payment is about 25 KB. `express.json()` stops at 100 KB too. */
const MAX_BODY_BYTES = 102_400;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as Node.js types it, or its requests wouldn't fit
type Listener = (...args: any[]) => void;

/** The parts of Express's request that are used here. */
export interface ExpressRequest {
  method: string;
  url: string;
  originalUrl?: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  readableEnded: boolean;
  on(event: string, listener: Listener): unknown;
  off(event: string, listener: Listener): unknown;
  resume(): unknown;
}

/** The parts of Express's response that are used here. */
export interface ExpressResponse {
  statusCode: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as Express types it, or a handler in the same call couldn't read `locals.payment`
  locals: Record<string, any>;
  setHeader(name: string, value: string): unknown;
  end(body?: Uint8Array): unknown;
}

/**
 * Express middleware that charges for the handler after it. Put it on the route: `app.all("/report", paywall(options), handler)`.
 * With `app.use`, it also charges for paths below that don't exist. Use it for `GET`, which returns the price, and for `POST`,
 * which carries the payment. It works with or without `express.json()`. Handlers find the payment in
 * `res.locals.payment`. If one fails, Express's error response still has the receipt. Put CORS middleware before this one.
 */
export function paywall(options: PaywallOptions) {
  return chargeFirst(createCharge(options));
}

/**
 * Express middleware that charges for the handler after it, in one call. Put it on the route:
 * `app.all("/report", pq402Middleware(options), handler)`. Use it for `GET`, which returns the price, and for
 * `POST`, which carries the payment. It works with or without `express.json()`. Handlers run once the payment has settled
 * and its receipt has been verified, and find both in `res.locals.payment`, a `VerifiedPayment`. Runs on Edgenet, with test
 * SOL, unless `network` says otherwise. Put CORS middleware before this one. Needs SDK 0.9.0. A wrong option throws a
 * `PQ402OptionsError` when the server starts.
 */
export function pq402Middleware(options: PQ402Options) {
  return chargeFirst(dropInCharge(options));
}

function chargeFirst(charge: ReturnType<typeof createCharge>) {
  return async (req: ExpressRequest, res: ExpressResponse, next: (error?: unknown) => void): Promise<void> => {
    let paid: boolean;
    try {
      const request = await toRequest(req);
      const result = request instanceof Response ? { answer: request } : await charge(request);
      paid = "payment" in result;
      if ("answer" in result) {
        await sendAnswer(res, result.answer);
      } else {
        // Set before the handler runs, so streams and error pages carry them as well.
        for (const [name, value] of result.headers) res.setHeader(name, value);
        res.setHeader("cache-control", PAID_CACHE_CONTROL);
        res.locals.payment = result.payment;
      }
    } catch (error) {
      return next(error);
    }
    if (paid) next();
  };
}

/**
 * Express middleware that lets only the payer of a receipt through, and charges nothing. The caller sends the headers
 * from `createReceiptProof`. Checked offline. Handlers find the receipt in `res.locals.receiptAccess`. It never reads the
 * body, and the proof doesn't cover it. Put CORS middleware before this one.
 */
export function requireReceipt(options: RequireReceiptOptions) {
  const gate = createReceiptGate(options);
  return async (req: ExpressRequest, res: ExpressResponse, next: (error?: unknown) => void): Promise<void> => {
    try {
      const header = (name: string) => {
        const value = req.headers[name.toLowerCase()];
        return Array.isArray(value) ? value.join(", ") : value;
      };
      const result = await gate({ method: req.method, target: req.originalUrl ?? req.url, header });
      if ("answer" in result) return await sendAnswer(res, result.answer);
      res.setHeader("cache-control", PAID_CACHE_CONTROL);
      res.locals.receiptAccess = result.access;
    } catch (error) {
      return next(error);
    }
    next();
  };
}

async function sendAnswer(res: ExpressResponse, answer: Response): Promise<void> {
  res.statusCode = answer.status;
  answer.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(new Uint8Array(await answer.arrayBuffer()));
}

/** Returns a response instead if the request can't be used. */
async function toRequest(req: ExpressRequest): Promise<Request | Response> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    // HTTP/2 lists its pseudo-headers here too.
    if (value !== undefined && !name.startsWith(":")) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  let body: string | undefined;
  if (!/^(GET|HEAD|OPTIONS)$/.test(req.method)) {
    if (req.body === undefined && !req.readableEnded && headers.get("content-type")?.includes("application/json")) {
      const read = await readBody(req);
      if (read === null) return refusal(413, "payment_too_large", "The request body is too long to be a payment. No payment was read. If you already paid, contact the seller.");
      body = read;
      // The stream is used up, so whoever comes next gets what a body parser would have left.
      try {
        req.body = JSON.parse(read);
      } catch {
        req.body = undefined;
      }
    } else if (req.body !== undefined && req.body !== null) {
      const { body: parsed } = req;
      body = typeof parsed === "string" ? parsed : parsed instanceof Uint8Array ? bytesToUtf8(parsed) : JSON.stringify(parsed);
    } else if (headers.get(HEADER_PAYMENT_SIGNATURE) === "body") return unreadablePayment();
  }
  headers.delete("content-length");
  const host = req.headers.host ?? req.headers[":authority"];
  try {
    return new Request(requestUrl(req.protocol, host, req.originalUrl ?? req.url), { method: req.method, headers, body });
  } catch {
    return refusal(400, "invalid_request", "The request has an invalid address or method.");
  }
}

/** Null if it is too long. The rest is then read and dropped, so the connection can still carry the answer. */
function readBody(req: ExpressRequest): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const stop = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
    };
    const onData = (chunk: Uint8Array) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) return void chunks.push(chunk);
      stop();
      req.resume();
      resolve(null);
    };
    const onEnd = () => {
      stop();
      resolve(bytesToUtf8(concatBytes(...chunks)));
    };
    const onError = (error: Error) => {
      stop();
      reject(error);
    };
    const onClose = () => onError(new Error("The client disconnected"));
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}
