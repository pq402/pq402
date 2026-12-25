import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { CARD, checkCard } from "@/lib/check-card";
import { lookupExposure } from "@/lib/check-lookup";
import { parseAddress, type Exposure } from "@/lib/exposure";
import { cardRateLimiter, clientIp, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Copies of the site's own fonts. Vercel doesn't keep the links pnpm makes in node_modules, so files there aren't found at run time.
// Each path is written out in full, so the build bundles these files and nothing else.
const FILES = [
  { name: "Geist", weight: 400, load: () => readFile(join(process.cwd(), "assets/card-fonts/geist-latin-400-normal.woff")) },
  { name: "Geist Mono", weight: 400, load: () => readFile(join(process.cwd(), "assets/card-fonts/geist-mono-latin-400-normal.woff")) },
  { name: "Host Grotesk", weight: 300, load: () => readFile(join(process.cwd(), "assets/card-fonts/host-grotesk-latin-300-normal.woff")) },
  { name: "Host Grotesk", weight: 700, load: () => readFile(join(process.cwd(), "assets/card-fonts/host-grotesk-latin-700-normal.woff")) },
] as const;
const loadFonts = () => Promise.all(FILES.map(async ({ name, weight, load }) => ({ name, weight, style: "normal" as const, data: await load() })));
let loading: ReturnType<typeof loadFonts> | undefined;

/** A failed or refused lookup is null, and the card then says "Not confirmed". It never guesses a result. */
async function read(address: string, history: boolean): Promise<Exposure | null> {
  try {
    const result = await lookupExposure(address, history);
    return "verdict" in result && result.verdict !== "unconfirmed" ? result : null;
  } catch {
    return null;
  }
}

/** The picture X shows for a shared check: the shortened address and what Mainnet says now. */
export async function GET(request: Request) {
  const address = parseAddress(new URL(request.url).searchParams.get("wallet"));
  if (!address) return Response.json({ error: "invalid_address" }, { status: 400 });
  const mine = cardRateLimiter.check(clientIp(request));
  if (!mine.allowed) {
    const { body, headers } = rateLimitExceeded(mine.retryAfterSeconds);
    return Response.json(body, { status: 429, headers });
  }
  // The account alone settles most addresses. Only one Mainnet has no account for needs its history.
  const result = (await read(address, false)) ?? (await read(address, true));
  const fonts = await (loading ??= loadFonts().catch((error: unknown) => { loading = undefined; throw error; }));
  return new ImageResponse(checkCard(address, result?.verdict ?? "unconfirmed", result?.checkedAt ?? null), {
    ...CARD,
    fonts,
    headers: {
      "Cache-Control": result ? "public, max-age=300, s-maxage=300" : "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
