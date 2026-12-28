import { Block, Card, Cards, H2, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import { GITHUB } from '@/content/site-map';

const install = (folder: string) => `curl -fsSL --create-dirs -o ${folder}/pq402/SKILL.md https://pq402.com/skill.md`;

export default <>
  <p>The PQ402 skill teaches a coding agent to pay an HTTP 402 answer, charge for a route and verify receipts with the SDK. It is one <code>SKILL.md</code> file, in the open <a href="https://agentskills.io/specification">Agent Skills format</a>. Copy it into your agent’s skills folder, then ask for what you want to build.</p>
  <p>You need Node.js 20.19 or later for the code it writes. PQ402 is in beta and unaudited.</p>

  <H2 id="install">Install the skill</H2>
  <p>The command downloads one text file and runs nothing. You can read it first at <a href="/skill.md">pq402.com/skill.md</a>.</p>
  <Tabs label="Coding agent">
    <Tab name="Claude Code" title="Terminal, for all your projects" lang="bash" code={install('~/.claude/skills')}>
      <p>To share the skill with your team, run this in the project’s root folder and commit the file.</p>
      <Block title="Terminal, for one project" lang="bash" code={install('.claude/skills')} />
      <p>Type <code>/pq402</code> to load the skill, or let Claude load it when a task needs it. If it isn’t listed, run <code>/reload-skills</code>.</p>
    </Tab>
    <Tab name="Codex" title="Terminal, for all your projects" lang="bash" code={install('~/.agents/skills')}>
      <p>To share the skill with your team, run this in the repository’s root folder and commit the file.</p>
      <Block title="Terminal, for one repository" lang="bash" code={install('.agents/skills')} />
      <p>Type <code>$</code> and pick <code>pq402</code> to load the skill, or let Codex choose it. If it isn’t listed, restart Codex.</p>
    </Tab>
    <Tab name="Other agents" title="Terminal, in your agent’s skills folder" lang="bash" code={install('.')}>
      <p>An agent that reads <code>SKILL.md</code> files looks for them in a skills folder, which its documentation names. Keep the folder name <code>pq402</code>, because it has to match the skill’s name.</p>
      <p>If your agent has no skills folder, give it the address <code>https://pq402.com/skill.md</code> and ask it to read the file first.</p>
    </Tab>
  </Tabs>
  <p>Run the same command again to update. It replaces the file, so keep notes of your own somewhere else.</p>

  <H2 id="ask">Ask your agent</H2>
  <p>These run on the test network with test SOL, or offline in the <a href="/docs/local">local simulator</a>.</p>
  <Block title="Pay" lang="text" wrap code="Pay for https://pq402.com/api/v1/demo/protected with test SOL. Pay at most 1,000 lamports, then verify the receipt." />
  <Block title="Charge" lang="text" wrap code="Charge 0.001 test SOL for GET /api/report in this Next.js app, and test it in the local simulator." />
  <Block title="Set a budget" lang="text" wrap code="Write a script that signs a spending limit of 0.01 test SOL for my agent, and one that buys the current epoch with it." />

  <H2 id="contents">What the skill covers</H2>
  <Table label="What the skill covers" head={['Task', 'What the agent uses', 'Guide']} rows={[
    ['Pay an HTTP 402 answer', <><code>pq402 pay</code> or <code>createPq402Fetch</code></>, <a key="g" href="/docs/agents">Agent payments</a>],
    ['Charge for a route', <code key="u">withPQ402</code>, <a key="g" href="/docs/paywalls">API paywalls</a>],
    ['Give an agent a signed budget', 'An ML-DSA-65 certificate that PQ402’s server checks', <a key="g" href="/docs/agents#policy">Owner-signed spending limits</a>],
    ['Verify a receipt', <code key="u">verifyReceipt</code>, <a key="g" href="/docs/receipts">Verify receipts</a>],
    ['Pay without code', <code key="u">@pq402xyz/mcp</code>, <a key="g" href="/docs/mcp">MCP server</a>],
    ['Pay or charge on Mainnet', <code key="u">bridgeFetch</code>, <a key="g" href="/docs/bridge">Mainnet Bridge Mode</a>],
  ]} />

  <H2 id="safety">Safety rules in the skill</H2>
  <ul>
    <li><strong>A limit comes first.</strong> The agent sets the most it may pay before each payment.</li>
    <li><strong>An unknown result is never retried.</strong> The payment may have gone through, so the agent looks up its transaction ID.</li>
    <li><strong>Keys stay out of prompts and repositories.</strong> The agent reads them from the environment or a private file.</li>
    <li><strong>You approve each Mainnet payment.</strong> The agent shows the address, recipient, amount and limit, and waits for your yes.</li>
  </ul>
  <Note kind="warning" title="A skill is guidance"><p>A model can still make a mistake. Set limits in code, and keep only what the agent may spend in its wallet.</p></Note>
  <p>The skill uses the test network unless you ask for real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/agent" title="Run an agent">Sign a budget in your browser and watch an agent pay within it.</Card>
    <Card href="/docs/mcp" title="MCP server">Give Claude, Cursor or another client tools that pay with test SOL.</Card>
    <Card href="/docs/sdk" title="SDK reference">Every entry point and main function of @pq402xyz/sdk.</Card>
    <Card href={`${GITHUB}/blob/main/skills/pq402/SKILL.md`} title="Source on GitHub">Read the skill’s history or suggest a change.</Card>
  </Cards>
</>;
