import { attackScript } from '@/lib/rob-agent/attack-script';
import { readConfig } from '@/lib/rob-agent/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The script on /rob, as a file. */
export function GET() {
  const config = readConfig();
  if (!config) return new Response('Not found', { status: 404 });
  return new Response(attackScript(config), { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
}
