import { StarCard } from '@/components/GitHubStar';
import { OldDocAnchors, SearchButton } from '@/components/docs/client';
import css from '@/components/docs/docs.module.css';
import home from '@/components/docs/home.module.css';
import { Block, Tab, Tabs } from '@/components/docs/kit';
import { DotArt, type Matrix } from '@/components/dot-matrix';
import { cylinders } from '@/components/dot-matrix/art/cylinders';
import { flag } from '@/components/dot-matrix/art/flag';
import { plus } from '@/components/dot-matrix/art/plus';
import { sliders } from '@/components/dot-matrix/art/sliders';
import { docGroups, docHref } from '@/content/docs/nav';
import * as code from '@/content/snippets';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('docs');

const paths: { ground: 'paper' | 'pink' | 'dark'; art: Matrix; title: string; text: string; href: string; more: [string, string][] }[] = [
  { ground: 'pink', art: sliders, title: 'Sell with a checkout', text: 'Share a link or embed a checkout. Payments go straight to your wallet.', href: '/docs/checkout', more: [['Embed and React', '/docs/embed'], ['Webhooks', '/docs/webhooks']] },
  { ground: 'paper', art: flag, title: 'Charge for an API', text: 'Put a price on any Next.js, Hono or Express route with three lines of code.', href: '/docs/paywalls', more: [['Access by receipt', '/docs/receipt-access'], ['Mainnet Bridge Mode', '/docs/bridge']] },
  { ground: 'dark', art: plus, title: 'Let an agent pay', text: 'Give an agent its own wallet, a spending limit and one tool that pays.', href: '/docs/agents', more: [['MCP server', '/docs/mcp'], ['Sessions and credits', '/docs/sessions']] },
];
const machine: [string, string, string][] = [
  ['llms.txt', '/llms.txt', 'A guide to PQ402 written for coding agents.'],
  ['openapi.json', '/openapi.json', 'Every route, field and error, in OpenAPI 3.1.'],
  ['pq402.json', '/.well-known/pq402.json', 'The version, networks and public keys.'],
  ['Any page as Markdown', '/docs/quickstart.md', 'Add .md to the address of any page here.'],
];

export default function Page() {
  return (
    <div className={`${css.page} ${home.home}`} data-wide>
      <article>
        <header className={home.hero}>
          <div>
            <p className={home.eyebrow}>Documentation</p>
            <h1>Build with PQ402</h1>
            <p className={home.lead}>Accept payments, charge for API requests and give AI agents a way to pay, with post-quantum signatures on Solana.</p>
            <SearchButton large />
            <p className={home.actions}><a href="/docs/quickstart">Start the quickstart</a><a href="/docs/api">API reference</a></p>
          </div>
          <div className={home.art} aria-hidden><DotArt rows={cylinders} pitch={12} pulse /></div>
        </header>

        <section aria-labelledby="first">
          <div className={home.split}>
            <div>
              <h2 id="first">One package for both sides</h2>
              <p><code>@pq402xyz/sdk</code> pays for requests, charges for them and verifies the receipts. Start on the Solana test network with test SOL, with no account and no API key.</p>
              <Block title="Terminal" lang="bash" code={code.install} />
              <p>For a guided version, follow the <a href="/docs/quickstart">quickstart</a>. To see an agent buy something, open <a href="/agent">pq402.com/agent</a> and pay from your wallet or with free test SOL.</p>
            </div>
            <Tabs label="First examples">
              <Tab name="Pay" title="pay.mts" code={code.pay} />
              <Tab name="Charge" title="app/api/report/route.ts" code={code.tabNext} />
              <Tab name="Sell" title="create-link.mts" code={code.sellLink} />
            </Tabs>
          </div>
        </section>

        <section id="build" aria-labelledby="build-title">
          <h2 id="build-title">Start with what you’re building</h2>
          <ul className={home.paths} data-rise-each>
            {paths.map((p) => (
              <li key={p.href} data-ground={p.ground}>
                <DotArt rows={p.art} pitch={12} pulse />
                <div><h3><a href={p.href}>{p.title}</a></h3><p>{p.text}</p><p className={home.more}>{p.more.map(([label, href]) => <a key={href} href={href}>{label}</a>)}</p></div>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="all">
          <h2 id="all">All pages</h2>
          <div className={home.index}>
            {docGroups.map((g) => <div key={g.title}><h3>{g.title}</h3><ul>{g.pages.map((p) => <li key={p.slug}><a href={docHref(p.slug)}>{p.title}</a></li>)}</ul></div>)}
          </div>
        </section>

        <section aria-labelledby="agents-read">
          <h2 id="agents-read">Made for coding agents too</h2>
          <ul className={home.machine}>{machine.map(([name, href, text]) => <li key={href}><a href={href} target="_blank" rel="noopener noreferrer">{name}</a><span>{text}</span></li>)}</ul>
        </section>
        <StarCard>The SDK, MCP server, Rust crate and this site are open source under the MIT license.</StarCard>
        <p className={home.notice}>PQ402 is beta software and hasn’t had an independent audit. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p>
      </article>
      <OldDocAnchors />
    </div>
  );
}
