'use client';
import { useId, useMemo, useState, type ReactNode } from 'react';
import type { MainnetAsset, Payment, PayNetwork } from '@/lib/agent-chat-rules';
import { BUDGET_SOURCE, curlCode, docsHref, MAINNET_NOTICE, MAINNET_TAB_SOURCES, mcpConfig, mcpPrompt, priceOf, purchaseOf, sdkCode, sdkFullCode, skillCode, sourceHref, STEPS, TAB_SOURCES, type Source } from '@/lib/build-this';
import { Code } from '../Code';
import { CodeTabs, type CodeTab } from '../CodeTabs';
import { useWide } from './use-wide';
import css from './BuildThis.module.css';

/** The purchase on this page as code for a developer's own project, and the source of each step. Made for the ink panel. `network` and `asset` are for before the first payment. */
export function BuildThis({ payment, network = 'test', asset: next = 'SOL', compact = false }: { payment?: Payment; network?: PayNetwork; asset?: MainnetAsset; compact?: boolean }) {
  const id = useId();
  const [full, setFull] = useState(false);
  const [chosen, setChosen] = useState<boolean | null>(null);
  // Open before the first payment where there is room. After one, its signatures come first.
  const wide = useWide(), open = chosen ?? (wide && !payment);
  const name = payment?.call.name, address = payment?.call.input.address, lamports = payment?.lamports, asset = payment?.asset, amount = payment?.amount;
  const where: PayNetwork = (payment ? payment.network : network) ?? 'test', mainnet = where === 'mainnet';
  // Kept between renders, because the tabs follow the list they are given.
  const tabs = useMemo<CodeTab[]>(() => {
    const purchase = purchaseOf(name && lamports !== undefined ? { call: { name, input: { address } }, lamports, network: where, asset, amount } : undefined, where, next);
    const source = mainnet ? MAINNET_TAB_SOURCES : TAB_SOURCES;
    const what = `${purchase.label}, ${priceOf(purchase)}`;
    return [
      { id: `${id}-sdk`, name: 'SDK', file: mainnet ? 'pay.mts' : 'buy.mts', code: (full ? sdkFullCode : sdkCode)(purchase), notes: <>
        <button type="button" className={css.more} onClick={() => setFull(!full)}>{full ? 'Show short example' : 'Show full example'}</button>
        <Note source={full && !mainnet ? BUDGET_SOURCE : source.sdk}>{mainnet
          ? `Pays with real money: ${what}. It needs your wallet key and an ML-DSA-65 seed in the environment. Payments are final. ${full ? 'This version saves the signed payment, so running it again never pays twice.' : 'The full example also saves the payment, so an interrupted run can be resumed.'}`
          : `Makes this purchase with a new wallet and test SOL: ${what}. ${full ? 'An owner key signs the budget, and PQ402 checks it before it co-signs.' : 'The full example adds the owner-signed budget.'}`}</Note>
      </> },
      { id: `${id}-curl`, name: 'curl', file: 'Terminal', code: curlCode(purchase), notes: <Note source={source.curl}>Returns HTTP 402 with the price and payment terms. It pays nothing.</Note> },
      { id: `${id}-mcp`, name: 'MCP', file: 'MCP client settings', code: mcpConfig(purchase), notes: <>
        <Code label="Ask your agent" wrap>{mcpPrompt(purchase)}</Code>
        <Note source={source.mcp}>{mainnet
          ? 'The MCP server can’t pay on Mainnet. It can check whether a Mainnet wallet exposes its public key and verify Mainnet receipts, both at no cost. It pays only with test SOL. To pay on Mainnet, use the SDK.'
          : purchase.address === null
            ? 'Add the server to Claude, Cursor or another MCP client. It buys the snapshot from the paid API at the same price. The limit applies to each payment.'
            : 'Add the server to Claude, Cursor or another MCP client. Its wallet check costs nothing and returns less than the audit. The limit applies to each payment it makes.'}</Note>
      </> },
      { id: `${id}-skill`, name: 'Skill', file: 'Terminal', code: skillCode, notes: <Note source={source.skill}>Installs the PQ402 skill for Claude Code, so your coding agent knows how to pay, charge and verify receipts.{mainnet && ' It tells the agent to get your approval before every Mainnet payment.'}</Note> },
    ];
  }, [id, name, address, lamports, asset, amount, where, next, mainnet, full]);

  return (
    <section className={css.build} data-compact={compact || undefined} aria-labelledby={`${id}-title`}>
      <button type="button" id={`${id}-title`} className={css.toggle} aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setChosen(!open)}>Use it in your project</button>
      <div id={`${id}-body`} className={css.body} hidden={!open} data-auto={chosen === null || undefined}>
      <CodeTabs label="Ways to build this" tabs={tabs} />
      <p id={`${id}-steps`} className={css.title}>Source for each step</p>
      <ol className={css.steps} aria-labelledby={`${id}-steps`}>
        {STEPS[where].map((step) => (
          <li key={step.file}>
            <span className={css.step}><b>{step.title}</b><small>{step.detail}</small></span>
            <Links source={step} about={step.title} />
          </li>
        ))}
      </ol>
      {mainnet && <p className={css.notice}>{MAINNET_NOTICE}</p>}
      </div>
    </section>
  );
}

const Note = ({ source, children }: { source: Source; children: ReactNode }) => <div className={css.note}><p>{children}</p><Links source={source} /></div>;

const Links = ({ source: { file, docs }, about }: { source: Source; about?: string }) => (
  <span className={css.links}>
    <a href={sourceHref(file)} target="_blank" rel="noopener"><code>{file.split('/').pop()}</code><span className="sr-only">{about && `, ${about}`} on GitHub (opens a new tab)</span></a>
    <a href={docsHref(docs)} target="_blank" rel="noopener">Docs<span className="sr-only">{about && `, ${about}`} (opens a new tab)</span></a>
  </span>
);
