import { site } from '@/config/site';
import { docHref, docPages } from '@/content/docs/nav';
import { docContent } from '@/content/docs/pages';
import { markdown, usesTestNetwork } from '@/lib/docs';

/** /docs/<page>.md, through a rewrite in next.config.ts. */
export const dynamic = 'force-static';
/** A file can't switch by itself, so these words are true while the network runs and after it has ended. */
const TEMPORARY = `Solana’s test network is temporary. ${site.url}/status shows whether it is running. If it isn’t, steps that use test SOL don’t work on pq402.com, so use the local simulator: ${site.url}/docs/local\n\n`;
export const dynamicParams = false;
export const generateStaticParams = () => docPages.map((p) => ({ slug: p.slug.split('/') }));
export async function GET(_: Request, { params }: { params: Promise<{ slug: string[] }> }) {
  const slug = (await params).slug.join('/'), page = docPages.find((p) => p.slug === slug);
  if (!page) return new Response('Not found', { status: 404 });
  return new Response(`# ${page.title}\n\n${page.description}\n\nSource: ${site.url}${docHref(slug)}\n\n${usesTestNetwork(docContent[slug]!) ? TEMPORARY : ''}${markdown(docContent[slug]!)}\n`, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
}
