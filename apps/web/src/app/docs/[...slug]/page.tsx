import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CopyPage, Toc } from '@/components/docs/client';
import css from '@/components/docs/docs.module.css';
import { Note } from '@/components/docs/kit';
import { ByNetwork } from '@/components/site/ByNetwork';
import { docHref, docPages } from '@/content/docs/nav';
import { docContent } from '@/content/docs/pages';
import { GITHUB } from '@/content/site-map';
import { headings, usesTestNetwork } from '@/lib/docs';
import { docMetadata } from '@/lib/docs-metadata';

type Params = { params: Promise<{ slug: string[] }> };
export const dynamicParams = false;
export const generateStaticParams = () => docPages.map((p) => ({ slug: p.slug.split('/') }));
const find = async ({ params }: Params) => { const slug = (await params).slug.join('/'); return docPages.findIndex((p) => p.slug === slug); };

export async function generateMetadata(input: Params): Promise<Metadata> {
  const page = docPages[await find(input)];
  return page ? docMetadata(page) : {};
}

export default async function Page(input: Params) {
  const at = await find(input), page = docPages[at];
  if (!page) notFound();
  const content = docContent[page.slug]!, items = headings(content), previous = docPages[at - 1], next = docPages[at + 1];
  return (
    <div className={css.page} data-wide={page.wide || undefined}>
      <article className={css.article}>
        <header><p>{page.group}</p><h1>{page.title}</h1><p className={css.lead}>{page.description}</p><CopyPage slug={page.slug} /></header>
        {/* The column on the right has this list too, on wide screens only. Exactly one of the two is ever displayed. */}
        {items.length > 1 && <details className={css.contents}><summary>On this page</summary><nav aria-label="On this page"><Toc items={items} /></nav></details>}
        <div className={css.body}>{usesTestNetwork(content) && <ByNetwork up={null} ended={<Note kind="warning" title="The Solana test network has ended"><p>Steps on this page that use test SOL or the test network no longer work on pq402.com. Use the <a href="/docs/local">local simulator</a> to test payments. Mainnet Bridge Mode isn’t affected.</p></Note>} />}{content}</div>
        <footer className={css.after}>
          <nav aria-label="Previous and next page">
            {previous ? <a href={docHref(previous.slug)} rel="prev"><small>Previous</small>{previous.title}</a> : <a href="/docs" rel="prev"><small>Previous</small>Overview</a>}
            {next && <a href={docHref(next.slug)} rel="next"><small>Next</small>{next.title}</a>}
          </nav>
          <p>Something wrong or missing? <a href={`${GITHUB}/issues`}>Open an issue on GitHub</a>.</p>
        </footer>
      </article>
      {!page.wide && items.length > 1 && <aside className={css.toc} aria-label="On this page"><p>On this page</p><Toc items={items} /></aside>}
    </div>
  );
}
