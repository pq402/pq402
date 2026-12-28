import { docPages } from '@/content/docs/nav';
import { docContent } from '@/content/docs/pages';
import { searchEntries } from '@/lib/docs';

export const dynamic = 'force-static';
export const GET = () => Response.json(docPages.flatMap((page) => searchEntries(page, docContent[page.slug]!)));
