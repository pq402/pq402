import { Card, Cards, H2, H3, Note } from '@/components/docs/kit';
import { objectFields, operation } from './openapi';

const opening = 'shared by opening a session and asking for terms over MCP';
const calling = 'shared by calls over HTTP and MCP';

export default <>
  <p>Pay one deposit, sign a voucher for each call, then close the session to get the rest back. Sessions run only on the test network, with test SOL, which has no value. The SDK’s <code>createSessionClient</code> signs and retries for you: see <a href="/docs/sessions">Sessions and credits</a>.</p>
  <Note title="Who enforces the limit"><p>Vouchers are off-chain ML-DSA-65 claims, settled against the session’s deposit. PQ402’s facilitator holds the deposit and enforces the cap. No on-chain program does. Deposit only what the session needs, and close it when you’re done.</p></Note>
  {operation('POST', '/sessions/open', { limit: opening, variants: { body: ['ask for the terms', 'open the session'] } })}
  {operation('POST', '/sessions/call', { limit: calling, variants: { 'answer.result': ['edgenet/slot', 'txv2/size', 'mldsa44/address'] } })}
  {operation('POST', '/sessions/close')}
  {operation('POST', '/mcp', { limit: calling, variants: { answer: ['the result', 'a JSON-RPC error'] }, notes: <p>The tools are <code>edgenet_slot</code>, <code>txv2_size</code> and <code>mldsa44_address</code>, at the prices of the session endpoints. The open and close steps stay on HTTP. A refused voucher is a result with <code>isError: true</code> and one of the <a href="/docs/errors">session codes</a>. Browsers can call this endpoint only from pq402.com and localhost. For an MCP server that pays any URL from your own computer, see <a href="/docs/mcp">MCP server</a>.</p> })}
  {operation('GET', '/mcp', { title: 'MCP streams aren’t supported', notes: <p>The server never opens a stream, so <code>GET</code> is refused.</p> })}
  {operation('DELETE', '/mcp', { title: 'MCP sessions don’t need closing', notes: <p>The MCP server keeps no session, so there is nothing to delete. To end a prepaid session, use <a href="#close-session"><code>/sessions/close</code></a>.</p> })}
  <H2 id="session-object">The session object</H2>
  {objectFields('Session')}
  <H2 id="session-terms">Session terms</H2>
  <p>The limits and prices in <code>accepts[0].extra.session</code>, when you ask for the terms of a deposit.</p>
  {objectFields('SessionTerms')}
  <H2 id="signed-messages">Signed messages</H2>
  <p>Each message has <code>fields</code> and an ML-DSA-65 <code>signature</code> over them. Missing and unknown fields are refused. The session’s own key signs the first three. The facilitator’s receipt key signs the closing statement, which also has a <code>publicKey</code>. <a href="https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#session-messages">PROTOCOL.md</a> defines the signed bytes.</p>
  <H3 id="open-request">Open request</H3>
  {objectFields('SessionOpen', { of: 'fields', request: true })}
  <H3 id="voucher">Voucher</H3>
  {objectFields('SessionVoucher', { of: 'fields', request: true })}
  <H3 id="close-request">Close request</H3>
  {objectFields('SessionClose', { of: 'fields', request: true })}
  <H3 id="closing-statement">Closing statement</H3>
  {objectFields('SessionStatement', { of: 'fields' })}
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/sessions" title="Sessions guide">Open, use and close a session with the SDK.</Card>
    <Card href="/sandbox" title="Agent Sandbox">Watch one program pay another over MCP.</Card>
    <Card href="/docs/errors" title="Errors">See why a deposit or a voucher was refused.</Card>
  </Cards>
</>;
