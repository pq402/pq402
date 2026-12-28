import type { Metadata } from 'next';
import { site } from '@/config/site';
import { docHref, type DocMeta } from '@/content/docs/nav';
import { pageMetadata } from './metadata';

/** A documentation page's tags, with the documentation's social card. */
export function docMetadata(page: DocMeta): Metadata {
  const title = `${page.title} | ${site.name} Docs`, { description } = page, url = docHref(page.slug), base = pageMetadata('docs');
  return { title, description, alternates: { canonical: url, types: { 'text/markdown': `${url}.md` } }, openGraph: { ...base.openGraph, url, title, description }, twitter: { ...base.twitter, title, description } };
}
