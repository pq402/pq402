import { Block, Card, Cards, Field, Fields, H2, Note, Table } from '@/components/docs/kit';
import { CHAT_LIMITS, MAINNET_TOOLS, TOOLS, type ToolName } from '@/lib/agent-chat-rules';
import { formatSol } from '@/lib/agent-policy-rules';
import { formatAmount, MAINNET, MAINNET_NOTICE } from '@/lib/pay-client';

const prices = (name: ToolName) => [
  formatAmount(String(MAINNET_TOOLS[name].price.SOL), 'SOL', MAINNET),
  `${formatSol(TOOLS[name].lamports)} test SOL`,
];

export default <>
  <p>Ask an agent a question at <a href="/agent">pq402.com/agent</a> and watch it buy the answer. The agent asks for live Solana data, the payment settles, and PQ402 signs a post-quantum receipt with ML-DSA-65.</p>
  <p>On Mainnet you pay in SOL from your own wallet, and approve every payment there. To try it free, use the Solana test network, whose SOL has no value. The chat is in beta.</p>

  <H2 id="mainnet">Pay on Mainnet</H2>
  <ol>
    <li><strong>You connect a wallet.</strong> Set the most the agent may ask for. Over your limit, nothing is signed.</li>
    <li><strong>The agent asks.</strong> It names what it wants to buy and the price. It can’t move money, because it has no key to your wallet.</li>
    <li><strong>Your browser authorizes.</strong> A key made in the tab signs the payment authorization with ML-DSA-65.</li>
    <li><strong>You approve in your wallet.</strong> The wallet signs the transfer with Ed25519, and Solana settles it. If you decline, nothing is paid.</li>
    <li><strong>PQ402 signs the receipt.</strong> Once Mainnet finalizes the transfer, the data arrives with an ML-DSA-65 receipt, and the agent answers.</li>
  </ol>
  <Note kind="warning" title="Real money"><p>{MAINNET_NOTICE} Payments are final. Your wallet also pays Solana’s network fee.</p></Note>
  <p>The network stays the same for a whole conversation. To change it, start a new one.</p>

  <H2 id="flow">Try it on the test network</H2>
  <ol>
    <li><strong>Your browser makes the keys.</strong> The agent gets an ML-DSA-44 key. An ML-DSA-65 owner key signs the budget and is then erased. Neither secret key leaves the tab.</li>
    <li><strong>The agent picks a tool.</strong> The server runs one turn of the model and returns the calls it asks for. It can’t pay, because it has no key.</li>
    <li><strong>Your browser pays.</strong> It gets the price as an HTTP 402 answer, signs the payment and sends it with the budget.</li>
    <li><strong>PQ402 enforces the budget.</strong> It checks the budget’s signature, the limit for each payment and the total before it co-signs. The model can’t raise any of them.</li>
    <li><strong>The agent answers.</strong> The data it bought goes back to the model, which words the reply.</li>
  </ol>

  <H2 id="tools">What the agent can buy</H2>
  <Table label="Tools and prices" head={['Tool', 'What it returns', 'Mainnet', 'Test network']} rows={[
    [<code key="t">check_wallet</code>, 'The quantum exposure, balance and activity of a Mainnet address', ...prices('check_wallet')],
    [<code key="t">read_solana</code>, 'Mainnet’s slot, epoch progress and recent priority fees', ...prices('read_solana')],
  ]} />
  <p>Both read live data. The address you ask about signs nothing.</p>

  <H2 id="presets">Preset tasks</H2>
  <p>A preset task makes one of these purchases without a model. The payment, its limits and the receipt are the same. PQ402’s own code writes the answer, and nothing goes to Anthropic. When no model is set up, or the day’s limit is used, preset tasks still run.</p>

  <H2 id="limits">Limits</H2>
  <ul>
    <li>A message can have {CHAT_LIMITS.text} characters, and a conversation {CHAT_LIMITS.messages} messages.</li>
    <li>A conversation is deleted {CHAT_LIMITS.ttlSeconds / 60} minutes after it was last used.</li>
    <li>Messages are limited for each visitor. The model’s cost is limited for each day, in total and for each visitor.</li>
    <li>If a payment’s result is unknown, neither the page nor the model tries it again. On Mainnet, the agent can’t buy the same thing again in that conversation.</li>
  </ul>
  <Note kind="warning" title="Answers can be wrong"><p>A model words the answers. Check anything that matters against the data under the payment. The receipt proves the payment, not the answer.</p></Note>
  <p>Messages, and the data the agent buys, go to Anthropic’s Claude API. The <a href="/privacy#agent-chat">privacy page</a> lists what is sent and how long it’s kept. Never type a seed phrase or secret key.</p>

  <H2 id="self-host">Turn it on for your own server</H2>
  <p>The chat is off until the server has a key for the Claude API. Add these to the settings in <code>apps/web/.env.local</code> or your host.</p>
  <Block title=".env.local" lang="bash" code={'ANTHROPIC_API_KEY=\nPQ402_AGENT_MODEL=claude-opus-5-6\nPQ402_AGENT_DAILY_USD=5\nPQ402_AGENT_VISITOR_DAILY_USD=0.25'} />
  <Fields>
    <Field name="ANTHROPIC_API_KEY" type="secret" required>From the <a href="https://platform.claude.com">Claude Console</a>. It stays on the server. Without it, only preset tasks run.</Field>
    <Field name="PQ402_AGENT_MODEL" type="default claude-opus-5-6">The Claude model that answers. A smaller model costs less.</Field>
    <Field name="PQ402_AGENT_DAILY_USD" type="default 5">The most the chat may spend on the model in one UTC day. After that, only preset tasks run until midnight UTC. A call that fails on Anthropic’s side is counted at an estimate, so the bill can be higher.</Field>
    <Field name="PQ402_AGENT_VISITOR_DAILY_USD" type="default a twentieth of the daily limit">The most one visitor may cost in that day. It’s checked before each call to the model, so the last call can go slightly over.</Field>
  </Fields>
  <p>You pay Anthropic for what your visitors use, so set a spending limit in the Console too. With more than one server, connect the Redis store: it holds the conversations and the day’s total.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/agent" title="Talk to the agent">Set a budget and ask it something.</Card>
    <Card href="/docs/agents" title="Agent payments">Give your own agent a wallet and a spending limit.</Card>
    <Card href="/docs/mcp" title="MCP server">Let Claude or Cursor pay for a URL.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check a receipt’s signature yourself.</Card>
  </Cards>
</>;
