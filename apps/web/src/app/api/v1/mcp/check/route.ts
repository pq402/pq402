import { json, optionsResponse } from "@/lib/cors";
import { handleCheckMcp } from "@/lib/mcp-check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export function POST(request: Request) {
  return handleCheckMcp(request);
}

/** There is no stream to open and no MCP session to end. */
const notAllowed = (request: Request) =>
  json({ jsonrpc: "2.0", error: { code: -32600, message: "The MCP endpoint takes only POST." } }, 405, { Allow: "POST, OPTIONS", "Cache-Control": "no-store" }, request);
export { notAllowed as GET, notAllowed as DELETE };
