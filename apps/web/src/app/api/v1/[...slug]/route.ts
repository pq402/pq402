import { json, optionsResponse } from "@/lib/cors";

/** Any path under /api/v1 that no other route answers. Callers expect JSON, so they don't get the site's 404 page. */
function unknownEndpoint(request: Request) {
  return json({ error: "NOT_FOUND", message: "Unknown API endpoint" }, 404, { "Cache-Control": "no-store" }, request);
}

export { unknownEndpoint as GET, unknownEndpoint as POST, unknownEndpoint as PUT, unknownEndpoint as PATCH, unknownEndpoint as DELETE };

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}
