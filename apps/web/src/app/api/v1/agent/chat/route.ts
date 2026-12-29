import { chat, chatError, chatStatus, type Answer } from "@/lib/agent-chat";
import { json, optionsResponse } from "@/lib/cors";
import { publicOrigin } from "@/lib/public-origin";
import { agentChatRateLimiter, clientIp, networkOf } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY_BYTES = 96 * 1024;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function GET(request: Request) {
  return json(await chatStatus(), 200, { "Cache-Control": "no-store" }, request);
}

export async function POST(request: Request) {
  const send = ({ status, body }: Answer) =>
    json(body, status, { "Cache-Control": "no-store", ...("retryAfterSeconds" in body && { "Retry-After": String(body.retryAfterSeconds) }) }, request);
  const ip = clientIp(request);
  const limited = agentChatRateLimiter.check(networkOf(ip));
  if (!limited.allowed) return send(chatError("rate_limited", limited.retryAfterSeconds));
  if (!sameOrigin(request)) return send(chatError("invalid_request"));
  const text = await readBody(request).catch(() => "");
  if (text === null) return send(chatError("body_too_large"));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return send(chatError("invalid_json"));
  }
  return send(await chat(body, ip));
}

/** Each answer costs PQ402 money, so another site's page can't ask for one. Browsers send Origin with every POST. A proxy can change Host, so the address that is set counts too. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host") ?? new URL(request.url).host;
  try {
    return origin !== null && (new URL(origin).host === host || origin === publicOrigin());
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
