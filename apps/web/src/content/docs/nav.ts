/** The documentation's pages, in reading order. The sidebar, previous and next links, search, sitemap and Markdown versions all come from here. */
export type DocMeta = { slug: string; title: string; description: string; wide?: boolean };
export type DocGroup = { title: string; pages: DocMeta[] };
const page = (slug: string, title: string, description: string, wide?: boolean): DocMeta => ({ slug, title, description, ...(wide && { wide }) });

export const docGroups: DocGroup[] = [
  { title: 'Get started', pages: [
    page('quickstart', 'Quickstart', 'Make a real post-quantum payment on the test network in about ten lines of TypeScript.'),
    page('how-it-works', 'How PQ402 works', 'What happens between a request, an HTTP 402 answer, a signed payment and a receipt.'),
    page('networks', 'Networks', 'Where payments settle: Mainnet Bridge Mode, the test network and the local simulator.'),
    page('go-live', 'Go-live checklist', 'What to check before you accept real SOL or USDC.'),
  ] },
  { title: 'Accept payments', pages: [
    page('checkout', 'Checkout links and sessions', 'Share a link anyone can pay, or create a checkout for one order.'),
    page('embed', 'Embed and React', 'Open the checkout in a dialog on your own site.'),
    page('webhooks', 'Webhooks', 'Verify signed payment events and deliver each order once.'),
    page('paywalls', 'API paywalls', 'Charge for each request to a Next.js, Hono or Express route.'),
    page('receipt-access', 'Access by receipt', 'Let a buyer come back to what they paid for, with no account.'),
    page('bridge', 'Mainnet Bridge Mode', 'Take SOL and USDC on Solana Mainnet with signed authorizations and receipts.'),
    page('review', 'Optional payment review', 'Review a Mainnet payment’s terms before signing, with an optional integration.'),
  ] },
  { title: 'AI agents', pages: [
    page('agent-chat', 'Run an agent', 'Ask an agent a question, give it a budget and watch it pay for the answer.'),
    page('agents', 'Agent payments', 'Give an agent its own wallet, a spending limit and one tool that pays.'),
    page('mcp', 'MCP server', 'Let Claude, Cursor or any MCP client pay for a URL and verify the receipt.'),
    page('agent-skill', 'Agent Skill', 'Teach a coding agent to pay, charge and verify receipts with one SKILL.md file.'),
    page('sessions', 'Sessions and credits', 'Pay one deposit, then sign a voucher for each call.'),
    page('encryption', 'Encrypted responses', 'Encrypt a paid answer to the buyer with ML-KEM-768.'),
  ] },
  { title: 'Build and test', pages: [
    page('local', 'Local simulator', 'Build and test offline against a simulated ledger.'),
    page('receipts', 'Verify receipts', 'Check a receipt’s ML-DSA-65 signature in TypeScript, Rust or the command line.'),
    page('cli', 'Command line', 'Every pq402 command, option and exit code.'),
    page('sdk', 'SDK reference', 'The entry points and main functions of @pq402xyz/sdk.'),
    page('tools', 'Browser tools', 'Try each part of PQ402 in your browser, with no account.'),
  ] },
  { title: 'API reference', pages: [
    page('api', 'Introduction', 'Base URL, authentication, rate limits and how every endpoint answers.'),
    page('api/facilitator', 'Facilitator', 'Verify and settle payments, and read the service’s status.', true),
    page('api/pay', 'PQ402 Pay', 'Checkout links, sessions, receipts, the dashboard and webhooks.', true),
    page('api/sessions', 'Sessions', 'Open, use and close a prepaid session, over HTTP or MCP.', true),
    page('api/paid', 'Paid and demo APIs', 'Endpoints that charge test SOL, and the faucet to fund a wallet.', true),
    page('api/reads', 'Checks and scans', 'Grade Mainnet addresses and scan public repositories.', true),
    page('errors', 'Errors', 'Every error code, what caused it and what to do next.'),
  ] },
  { title: 'Resources', pages: [
    page('comparison', 'PQ402 and x402', 'How PQ402 relates to x402.'),
    page('roadmap', 'Roadmap', 'What works today, what is planned and what depends on Solana.'),
  ] },
];
export const docPages = docGroups.flatMap((group) => group.pages.map((p) => ({ ...p, group: group.title })));
export const docHref = (slug: string) => `/docs/${slug}`;

/** Sections of the old one-page documentation. Published packages link to them, so they have to keep working. */
export const oldDocAnchors: Record<string, string> = {
  '#tools': 'tools', '#build': '', '#mcp': 'mcp', '#pay': 'checkout', '#pay-link': 'checkout', '#pay-session': 'checkout#sessions', '#pay-webhook': 'webhooks', '#pay-embed': 'embed', '#pay-react': 'embed#react',
  '#pay-credits': 'sessions#credits', '#pay-buy': 'checkout#pay', '#quickstart': 'quickstart', '#snippets': 'paywalls', '#next': 'paywalls', '#hono': 'paywalls', '#express': 'paywalls', '#drop-in': 'paywalls',
  '#ai-agents': 'agents', '#ml-kem': 'encryption', '#sessions': 'sessions', '#webhooks': 'webhooks', '#charge': 'paywalls', '#receipts': 'receipt-access', '#agents': 'agents', '#local': 'local', '#api': 'api', '#errors': 'errors',
  '#bridge': 'bridge', '#qavvi': 'review', '#compare': 'comparison', '#roadmap': 'roadmap',
};
