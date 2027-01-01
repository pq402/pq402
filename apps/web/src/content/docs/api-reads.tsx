import { Card, Cards, H2 } from '@/components/docs/kit';
import { operation } from './openapi';

export default <>
  <p>Read-only endpoints that are free to call. They look at public data on Solana Mainnet and GitHub, sign nothing and move no money.</p>
  {operation('POST', '/check', { title: 'Check whether a Mainnet address exposes its key', limit: 'shared with batch checks. All visitors together have 120 a minute, on each server', notes: <p>An ordinary Solana address is its Ed25519 public key. A wallet counts as exposed whether or not it has ever signed.</p> })}
  {operation('POST', '/check/batch', { limit: 'shared with single checks. A batch counts as several' })}
  {operation('POST', '/mcp/check', { title: 'Give an AI app free checks, over MCP', limit: 'and wallet checks also share the limits of single checks', variants: { answer: ['the result', 'a JSON-RPC error'] }, notes: <><p>Add <code>https://pq402.com/api/v1/mcp/check</code> to an AI app that connects to remote MCP servers over Streamable HTTP. It needs no key or account. The tool <code>check_wallet</code> answers like <code>/check</code>, and <code>check_receipt</code> checks who signed a PQ402 receipt.</p><p>The address or receipt is sent to pq402.com. To check a receipt without sending it, use the <a href="/docs/mcp">MCP server</a> on your own computer. A receipt’s fields can hold words that a seller chose, so treat them as data.</p></> })}
  {operation('GET', '/mcp/check', { title: 'The free checks have no stream' })}
  {operation('DELETE', '/mcp/check', { title: 'The free checks keep no session' })}
  {operation('POST', '/readiness/scan', { limit: 'and fewer new scans, as described above' })}
  {operation('GET', '/readiness/badge')}
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/check" title="Quantum Risk Score">Grade a wallet in your browser.</Card>
    <Card href="/readiness" title="Solana 3.0 Readiness">See scanned repositories and scan your own.</Card>
    <Card href="/docs/cli" title="Command line">Run the same scan on a local clone.</Card>
  </Cards>
</>;
