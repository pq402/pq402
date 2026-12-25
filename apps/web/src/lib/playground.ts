const BASE = 'https://pq402.com/api/v1';
export const endpoints = {
  status: { method: 'GET', about: 'Edgenet health, the facilitator’s address and balance, and whether replay protection is answering.' },
  supported: { method: 'GET', about: 'The schemes, networks and signer keys this facilitator accepts.' },
  verify: { method: 'POST', about: 'Checks a signed payment without taking it. The payment stays unspent.' },
  settle: { method: 'POST', about: 'Checks the payment, adds the second signature and settles it on Edgenet. Send the same one twice and the second is refused.' },
} as const;
export type EndpointName = keyof typeof endpoints;

/** Single quotes are closed, escaped and reopened, so the command is safe to paste whatever the body holds. */
const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
export function toCurl(name: EndpointName, body: string): string {
  if (endpoints[name].method === 'GET') return `curl ${BASE}/${name}`;
  return `curl -X POST ${BASE}/${name} \\\n  -H 'content-type: application/json' \\\n  --data ${shellQuote(body.trim() || '{}')}`;
}
