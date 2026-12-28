import { site } from '@/config/site';
import { docHref, docPages } from '@/content/docs/nav';
import { docContent } from '@/content/docs/pages';
import { markdown } from '@/lib/docs';

/** /docs/<page>.md, through a rewrite in next.config.ts. */
export const dynamic = 'force-static';
export const dynamicParams = false;
export const generateStaticParams = () => docPages.map((p) => ({ slug: p.slug.split('/') }));
export async function GET(_: Request, { params }: { params: Promise<{ slug: string[] }> }) {
  const slug = (await params).slug.join('/'), page = docPages.find((p) => p.slug === slug);
  if (!page) return new Response('Not found', { status: 404 });
  return new Response(`# ${page.title}\n\n${page.description}\n\nSource: ${site.url}${docHref(slug)}\n\n${markdown(docContent[slug]!)}\n`, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
}
