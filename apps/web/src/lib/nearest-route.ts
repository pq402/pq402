import { pages } from '@/content/site-map';

/** Other names people type, without the slash. */
const aliases: Record<string, string> = {
  home: '/', index: '/', pricing: '/#pricing', price: '/#pricing', plans: '/#pricing', faq: '/#faq', demo: '/playground#demo',
  checkout: '/pay', checkouts: '/pay', payments: '/pay', payment: '/pay', links: '/pay', invoice: '/pay', dashboard: '/pay/dashboard', login: '/pay/dashboard',
  agents: '/agent', sessions: '/agent', mcp: '/docs/mcp', apis: '/directory', paywall: '/docs/paywalls', paywalls: '/docs/paywalls',
  'wallet-check': '/check', 'check-wallet': '/check', checker: '/check', grade: '/check', score: '/check', risk: '/check',
  scan: '/readiness', scanner: '/readiness', ready: '/readiness', repo: '/readiness', repository: '/readiness',
  receipts: '/verify', receipt: '/verify', verifier: '/verify', inspect: '/inspector', play: '/playground',
  api: '/docs/api', reference: '/docs/api', doc: '/docs', documentation: '/docs', sdk: '/docs', guide: '/docs', quickstart: '/docs/quickstart', bridge: '/docs/bridge',
  security: '/quantum', health: '/status', uptime: '/status', legal: '/terms', tos: '/terms',
};

const routes: [name: string, href: string][] = [...Object.values(pages).map(({ path }): [string, string] => [path.slice(1), path]), ...Object.entries(aliases)];

/** Edits to turn one word into the other. Two swapped letters count as one. */
function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i || j));
  for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) {
    const same = a[i - 1] === b[j - 1];
    let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + (same ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
    rows[i]![j] = best;
  }
  return rows[a.length]![b.length]!;
}

function closest(name: string): string | null {
  // Short words are all close to each other, so they get less room.
  let room = Math.min(Math.floor(name.length / 4), 2) + 1, found: string | null = null;
  for (const [known, href] of routes) {
    const edits = distance(name, known);
    if (edits < room) { room = edits; found = href; }
  }
  return found;
}

/** The page a wrong address most likely meant, or null. A longer address falls back to its first parts. */
export function nearestRoute(path: string): string | null {
  const parts = path.slice(0, 200).toLowerCase().replace(/[?#].*$/, '').replace(/\.(html?|php)$/, '').replaceAll('_', '-').split('/').filter(Boolean);
  for (let n = parts.length; n; n -= 1) {
    const found = closest(parts.slice(0, n).join('/'));
    if (found) return found;
  }
  return null;
}
