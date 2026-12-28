import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The agent skill, straight from skills/pq402/SKILL.md in the repository. Read once, when the site is built. */
export const dynamic = 'force-static';
export const GET = () =>
  new Response(readFileSync(join(process.cwd(), '../../skills/pq402/SKILL.md'), 'utf8'), { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
