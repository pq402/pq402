import { Card, Cards, H2 } from '@/components/docs/kit';
import { GITHUB, MCP_NPM, pages } from '@/content/site-map';

type Page = (typeof pages)[keyof typeof pages];
const tool = (page: Page, text: string) => <Card key={page.path} href={page.path} title={page.title}>{text}</Card>;

export default <>
  <p>Each tool opens in your browser and needs no account. Payments in these tools use test SOL on Solana’s temporary test network and stop when it ends, except for checkouts that a seller has set up for Mainnet, and for <a href="/agent">Run an Agent</a> if you choose Mainnet. Those use real money.</p>

  <H2 id="payments">Sell and get paid</H2>
  <Cards>
    {tool(pages.pay, 'Create a link that people and AI agents can pay.')}
    {tool(pages.payDashboard, 'See your links, payments and webhook deliveries.')}
  </Cards>

  <H2 id="agents">Agents and paid APIs</H2>
  <Cards>
    {tool(pages.agent, 'Give an AI agent a spending limit and a task. Pay with SOL from your own wallet on Mainnet, or with test SOL while the test network runs.')}
    {tool(pages.limits, 'Set an agent’s spending rules and watch test payments go through or get blocked.')}
    {tool(pages.sandbox, 'Watch one program pay another for a tool call over MCP.')}
    {tool(pages.directory, 'Call three APIs that charge by the request.')}
  </Cards>

  <H2 id="checks">Check and verify</H2>
  <Cards>
    {tool(pages.verify, 'Check the signature on a PQ402 receipt.')}
    {tool(pages.proof, 'Check the saved signatures and receipt of one test network payment.')}
    {tool(pages.check, 'Grade a Solana wallet by its exposed public key and balance.')}
    {tool(pages.readiness, 'Scan a GitHub repository for code that Solana 3.0 will change. Static heuristic checks, not a security audit.')}
  </Cards>

  <H2 id="developers">Build and inspect</H2>
  <Cards>
    {tool(pages.wallet, 'Create an ML-DSA-44 wallet in your browser.')}
    {tool(pages.playground, 'Send live requests to the PQ402 API.')}
    {tool(pages.inspector, 'Read a TransactionV2 byte by byte.')}
    {tool(pages.status, 'See live settlement status and recent payments.')}
    {tool(pages.quantum, 'Read what PQ402 signs and who holds the keys.')}
    {tool(pages.challenges, 'See PQ402’s results in Solana’s ten post-quantum challenges.')}
  </Cards>

  <H2 id="elsewhere">Elsewhere</H2>
  <Cards>
    <Card href={MCP_NPM} title="MCP Server">Install @pq402xyz/mcp from npm.</Card>
    <Card href={`${GITHUB}/releases`} title="GitHub Releases">Read what changed in each version.</Card>
    <Card href={`${GITHUB}/issues`} title="Issue Tracker">Report a bug or ask for a feature.</Card>
    <Card href="https://402index.io" title="402 Index">Browse a public directory of HTTP 402 services.</Card>
  </Cards>
</>;
