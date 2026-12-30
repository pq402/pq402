import { DotArt } from '@/components/dot-matrix';
import { question } from '@/components/dot-matrix/art/question';
import css from './FaqBand.module.css';
import { FaqList, type FaqItem } from './FaqList';
import site from './site.module.css';

/** Sources for every answer: CLAIMS.md and content/compare.ts. Recheck the second one with each release of @x402/svm. */
const items: FaqItem[] = [
  {
    question: 'What’s post-quantum on Mainnet today?', icon: 'M12 3l8 3v6c0 4.5-3.3 7.5-8 9-4.7-1.5-8-4.5-8-9V6ZM8.5 12l2.5 2.5 4.5-5',
    answer: 'The payment authorization and the archival receipt, both signed with ML-DSA-65. The transfer itself settles with Ed25519, Solana’s standard signature. Transfers that also carry an ML-DSA-44 signature run on Solana’s test network with test SOL.',
    ended: 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. PQ402 also settled transfers signed with ML-DSA-44 on Solana’s test network, which has ended.',
  },
  {
    question: 'If Ed25519 breaks, what does the ML-DSA signature protect?', icon: 'M6 3.5h12v17l-3-2-3 2-3-2-3 2ZM9.5 8h5M9.5 11.5h5',
    answer: 'The record, not the funds. Ed25519 still controls the money in a Mainnet wallet. No known quantum attack can forge the authorizations and receipts already signed with ML-DSA-65.',
  },
  {
    question: 'Solana is adding post-quantum signatures. Why use PQ402?', icon: 'M12 4v16M4 12h16',
    answer: 'Solana’s upgrade changes how a transaction is signed. PQ402 adds the HTTP 402 flow, spending limits, paywalls and signed receipts around it.',
  },
  {
    question: 'How does PQ402 differ from other post-quantum x402 projects?', icon: 'M4.5 5h6v14h-6ZM13.5 5h6v14h-6Z',
    answer: 'Several projects combine x402 with ML-DSA, many of them on other chains. PQ402 settles native ML-DSA-44 payments on Solana’s test network and takes SOL and USDC on Mainnet. Its SDK, MCP server and Rust verifier are open source.',
    ended: 'Several projects combine x402 with ML-DSA, many of them on other chains. PQ402 takes SOL and USDC on Mainnet, and it settled native ML-DSA-44 payments on Solana’s test network before that ended. Its SDK, MCP server and Rust verifier are open source.',
  },
  {
    question: 'Who enforces an agent’s spending limit?', icon: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 4.5h4v5h-4ZM7 14.5h4v5H7Z',
    answer: 'On the test network, PQ402 checks the limit you signed and won’t co-sign a payment above it. On Mainnet, the agent page refuses before anything is signed, and your wallet asks you to approve each payment. Neither limit is on-chain.',
    ended: 'The agent page refuses a payment above your limit before anything is signed, and your wallet asks you to approve each one. The limit isn’t on-chain.',
  },
  {
    question: 'How does PQ402 differ from standard x402?', icon: 'M4 8h15M15.5 4.5 19 8l-3.5 3.5M20 16H5M8.5 12.5 5 16l3.5 3.5',
    answer: 'As of version 2.35.0, @x402/svm accepts transaction versions 0 and 1 and signs with Ed25519. PQ402 runs TransactionV2 (0x82) on the test network, where two 3,734-byte ML-DSA-44 signers fit the 8,192-byte limit. Sellers who self-host a paywall can also take standard x402 payments in USDC from ordinary wallets. Those use Ed25519 and have no ML-DSA authorization and no receipt. They haven’t been tested with real money yet.',
    ended: 'As of version 2.35.0, @x402/svm accepts transaction versions 0 and 1 and signs with Ed25519. PQ402 also builds and verifies TransactionV2 (0x82), where two 3,734-byte ML-DSA-44 signers fit the 8,192-byte limit. Sellers who self-host a paywall can also take standard x402 payments in USDC from ordinary wallets. Those use Ed25519 and have no ML-DSA authorization and no receipt. They haven’t been tested with real money yet.',
  },
  {
    question: 'What does the Qavvi integration do?', icon: 'M8.5 3.5v5M15.5 3.5v5M5.5 8.5h13v3a6.5 6.5 0 0 1-13 0ZM12 18v3',
    answer: 'Qavvi is a separate project. The optional integration with @qavvi/capsules reviews a Mainnet Bridge payment’s terms before signing. The ML-DSA-65 authorization and receipt then hold the review’s digest.',
  },
  {
    question: 'Can we self-host the facilitator?', icon: 'M4 4.5h16v6H4ZM4 13.5h16v6H4ZM7.5 7.5h.01M7.5 16.5h.01M12 7.5h4.5M12 16.5h4.5',
    answer: 'Yes. The TypeScript SDK, MCP server and pq402-wire Rust crate are MIT licensed on GitHub, npm and crates.io.',
  },
  {
    question: 'Is PQ402 audited?', icon: 'M6 3.5h8.5l4 4v13H6ZM9 11h6.5M9 14.5h6.5M9 7.5h2.5',
    answer: 'Not yet. PQ402 is unaudited beta software, including Mainnet Bridge mode. Use the test network for native post-quantum payments.',
    ended: 'Not yet. PQ402 is unaudited beta software, including Mainnet Bridge mode. Build and test in the local simulator, where money has no value.',
  },
  {
    question: 'How do we start charging agents?', icon: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15',
    answer: 'Install @pq402xyz/sdk to gate any HTTP route, or create a checkout link on pq402.com/pay.',
  },
];

export function FaqBand() {
  return (
    <section id="faq" className={`${site.band} ${site.pale}`}>
      <div className={`${site.container} ${css.grid}`}>
        <div className={css.intro}>
          <h2 className={`${site.h2} ${css.title}`}><span>What builders</span> <span>ask us first</span></h2>
          <p className={site.sub}><span>Settlement, receipts</span> <span>and self-hosting.</span></p>
          <a href="/docs" className={site.button}>Read the docs</a>
          <div className={css.art} data-drift><DotArt rows={question} pitch={7} /></div>
        </div>
        <FaqList items={items} />
      </div>
    </section>
  );
}
