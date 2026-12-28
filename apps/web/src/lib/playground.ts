const BASE = 'https://pq402.com/api/v1';
export const endpoints = {
  status: { method: 'GET', about: 'Returns the test network’s health, the facilitator’s address and balance, and the state of replay protection.' },
  supported: { method: 'GET', about: 'Lists the schemes, networks and signer keys that PQ402 accepts.' },
  verify: { method: 'POST', about: 'Verifies a signed payment without settling it. You can still spend it.' },
  settle: { method: 'POST', about: 'Verifies the payment, co-signs it and settles it on the test network. Send the same payment again to see replay protection refuse it.' },
} as const;
export type EndpointName = keyof typeof endpoints;

/** Single quotes are closed, escaped and reopened, so the command is safe to paste whatever the body holds. */
const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
export function toCurl(name: EndpointName, body: string): string {
  if (endpoints[name].method === 'GET') return `curl ${BASE}/${name}`;
  return `curl -X POST ${BASE}/${name} \\\n  -H 'content-type: application/json' \\\n  --data ${shellQuote(body.trim() || '{}')}`;
}
