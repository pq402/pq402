import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { headers } from 'next/headers';
import { ImageResponse } from 'next/og';
import { cardRateLimiter, clientIp } from '@/lib/rate-limit';
import { addressFromPath, lookupForCard, reportCard } from '@/lib/report-card';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

// Copies of the site's own fonts. Vercel doesn't keep the links pnpm makes in node_modules, so files there aren't found at run time.
// Each path is written out in full, so the build bundles these files and nothing else.
const FILES = [
  { name: 'Geist', weight: 300, load: () => readFile(join(process.cwd(), 'assets/card-fonts/geist-latin-300-normal.woff')) },
  { name: 'Geist', weight: 500, load: () => readFile(join(process.cwd(), 'assets/card-fonts/geist-latin-500-normal.woff')) },
  { name: 'Geist', weight: 400, load: () => readFile(join(process.cwd(), 'assets/card-fonts/geist-latin-400-normal.woff')) },
  { name: 'Geist Mono', weight: 400, load: () => readFile(join(process.cwd(), 'assets/card-fonts/geist-mono-latin-400-normal.woff')) },
  { name: 'Host Grotesk', weight: 700, load: () => readFile(join(process.cwd(), 'assets/card-fonts/host-grotesk-latin-700-normal.woff')) },
] as const;
const loadFonts = () => Promise.all(FILES.map(async ({ name, weight, load }) => ({ name, weight, style: 'normal' as const, data: await load() })));
let loading: ReturnType<typeof loadFonts> | undefined;

/**
 * The picture X shows for a shared report. Always an image with status 200: crawlers drop anything else.
 * A bad address, a refused visitor and a failed or slow lookup each get a card that states no result. A result without its balance isn't cached, because the next read may have it.
 */
export default async function Image({ params }: { params: Promise<{ address: string }> }) {
  const address = addressFromPath((await params).address);
  const allowed = address && cardRateLimiter.check(clientIp({ headers: await headers() } as Request)).allowed;
  const result = allowed ? await lookupForCard(address) : null;
  const fonts = await (loading ??= loadFonts().catch((error: unknown) => { loading = undefined; throw error; }));
  return new ImageResponse(reportCard(address, result), {
    ...size,
    fonts,
    headers: {
      'Cache-Control': result?.chain ? 'public, max-age=300, s-maxage=300' : 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}
