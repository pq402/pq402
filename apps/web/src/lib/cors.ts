const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

/** Must match `PQ402_ORIGIN` in `@pq402xyz/sdk`. Kept local so Next.js proxy does not load the SDK barrel. */
const PQ402_ORIGIN = "https://pq402.com";

const BASE_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, PAYMENT-SIGNATURE, X-PAYMENT, PAYMENT-REQUIRED, X-PQ402-KEM-Public-Key, Idempotency-Key, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
  "Access-Control-Expose-Headers":
    "PAYMENT-REQUIRED, PAYMENT-RESPONSE, PAYMENT-SIGNATURE, X-PQ402-RECEIPT, X-PQ402-TRANSACTION, Retry-After",
  Vary: "Origin",
};

/** Official browser origin for the hosted API. */
export const CORS_ORIGIN = PQ402_ORIGIN;

export function resolveAllowOrigin(request?: Request | null): string {
  const origin = request?.headers.get("origin")?.trim() ?? "";
  if (!origin) return "*";
  if (origin === PQ402_ORIGIN || origin === "https://www.pq402.com") return origin;
  if (LOCAL_ORIGIN.test(origin)) return origin;
  // Public facilitator: curl, Node agents, and other browser origins may call /api/v1/*.
  return "*";
}

export function corsHeaders(request?: Request | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveAllowOrigin(request),
    ...BASE_CORS_HEADERS,
  };
}

export const CORS_HEADERS: Record<string, string> = corsHeaders();

export function json(data: unknown, status = 200, extra?: HeadersInit, request?: Request | null): Response {
  const headers = new Headers(extra);
  headers.set("content-type", "application/json");
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  return new Response(JSON.stringify(data), { status, headers });
}

export function withCors(response: Response, request?: Request | null): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function optionsResponse(request?: Request | null): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request),
      "Access-Control-Max-Age": "86400",
    },
  });
}
