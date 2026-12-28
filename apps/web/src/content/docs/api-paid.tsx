import { Card, Cards, H2 } from '@/components/docs/kit';
import { objectFields, operation } from './openapi';

const shared = 'shared by all the paid APIs';
const mainnet = 'shared by both paid APIs on Mainnet';

export default <>
  <p>Endpoints that answer HTTP 402 and charge for each call. Most take test SOL, which has no value, so you can try a client before you build your own API. The two under <code>/paid/mainnet</code> take real SOL. Fund a wallet with the faucet, then pay for the demo.</p>
  {operation('POST', '/demo/faucet')}
  {operation('GET', '/demo/protected')}
  {operation('POST', '/demo/protected', { variants: { body: ['a payment', 'the payment alone'] }, notes: <p>With the SDK, this is one call to <code>pay</code>. See the <a href="/docs/quickstart">Quickstart</a>.</p> })}
  {operation('GET', '/paid/quantum-audit', { limit: shared })}
  {operation('POST', '/paid/quantum-audit', { limit: shared })}
  {operation('GET', '/paid/txv2-inspect', { limit: shared })}
  {operation('POST', '/paid/txv2-inspect', { limit: shared, notes: <p>The example shows the first four entries of <code>fields</code>.</p> })}
  {operation('GET', '/paid/solana-snapshot', { limit: shared })}
  {operation('POST', '/paid/solana-snapshot', { limit: shared })}
  {operation('GET', '/paid/mainnet/quantum-audit', { limit: mainnet, variants: { answer: ['with status', 'with a payment'] } })}
  {operation('POST', '/paid/mainnet/quantum-audit', { limit: mainnet, notes: <p>With the SDK, this is one call to <code>bridgeFetch</code>. See <a href="/docs/bridge">Mainnet Bridge Mode</a>.</p> })}
  {operation('GET', '/paid/mainnet/solana-snapshot', { limit: mainnet, variants: { answer: ['with status', 'with a payment'], 'answer.result': ['with both networks', 'without the test network'] } })}
  {operation('POST', '/paid/mainnet/solana-snapshot', { limit: mainnet, variants: { 'answer.result': ['with both networks', 'without the test network'] } })}
  {operation('POST', '/agent-policy/execute')}
  {operation('GET', '/agent/chat')}
  {operation('POST', '/agent/chat', { variants: { body: ['a message', 'results'] }, notes: <p>The <a href="/docs/agent-chat">agent chat guide</a> explains the whole exchange.</p> })}
  <H2 id="delegation-certificate">The delegation certificate</H2>
  <p>The owner signs it with ML-DSA-65. It names one agent key and what that key may spend. Create one in <a href="/agent">Run an Agent</a>.</p>
  {objectFields('DelegationCertificate', { request: true })}
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/directory" title="Paid APIs">Call the paid APIs from your browser.</Card>
    <Card href="/docs/encryption" title="Encrypted responses">Get a paid answer that only your key can open.</Card>
    <Card href="/docs/agents" title="Agent payments">Set spending limits in your own code.</Card>
  </Cards>
</>;
