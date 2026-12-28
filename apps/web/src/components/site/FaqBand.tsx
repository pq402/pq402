import { DotArt } from '@/components/dot-matrix';
import { question } from '@/components/dot-matrix/art/question';
import css from './FaqBand.module.css';
import { FaqList } from './FaqList';
import site from './site.module.css';

/** Sources for every answer: CLAIMS.md and content/compare.ts. Recheck the second one with each release of @x402/svm. */
const items = [
  {
    question: 'Are Mainnet transfers quantum-safe today?', icon: 'M12 3l8 3v6c0 4.5-3.3 7.5-8 9-4.7-1.5-8-4.5-8-9V6ZM8.5 12l2.5 2.5 4.5-5',
    answer: 'No. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Native dual ML-DSA-44 TransactionV2 (0x82) settlement runs live on Solana Edgenet.',
  },
  {
    question: 'How does PQ402 differ from standard x402?', icon: 'M4 8h15M15.5 4.5 19 8l-3.5 3.5M20 16H5M8.5 12.5 5 16l3.5 3.5',
    answer: 'As of version 2.35.0, @x402/svm accepts transaction versions 0 and 1 and signs with Ed25519. PQ402 implements TransactionV2 (0x82) on Edgenet, so two 3,734-byte ML-DSA-44 signers fit inside the 8,192-byte wire limit.',
  },
  {
    question: 'How does the optional Qavvi integration work?', icon: 'M8.5 3.5v5M15.5 3.5v5M5.5 8.5h13v3a6.5 6.5 0 0 1-13 0ZM12 18v3',
    answer: 'Qavvi is a separate project. With the optional integration with @qavvi/capsules, a payer can have a Mainnet Bridge payment’s terms reviewed before signing. The ML-DSA-65 authorization and receipt then hold the review’s digest.',
  },
  {
    question: 'Can we self-host the facilitator?', icon: 'M4 4.5h16v6H4ZM4 13.5h16v6H4ZM7.5 7.5h.01M7.5 16.5h.01M12 7.5h4.5M12 16.5h4.5',
    answer: 'Yes. The TypeScript SDK, MCP server, and pq402-wire Rust crate are MIT open source on GitHub, npm, and crates.io.',
  },
  {
    question: 'Is PQ402 audited for production funds?', icon: 'M6 3.5h8.5l4 4v13H6ZM9 11h6.5M9 14.5h6.5M9 7.5h2.5',
    answer: 'Not yet. PQ402 is unaudited beta software. Use Edgenet for native post-quantum testing and treat Mainnet Bridge mode accordingly.',
  },
  {
    question: 'How do we add a paywall or checkout link?', icon: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15',
    answer: 'Install @pq402xyz/sdk to gate any HTTP route, or create a hosted checkout link directly on pq402.com/pay.',
  },
];

export function FaqBand() {
  return (
    <section id="faq" className={`${site.band} ${site.pale}`}>
      <div className={`${site.container} ${css.grid}`}>
        <div className={css.intro}>
          <h2 className={`${site.h2} ${css.title}`}><span>What builders</span> <span>ask us first</span></h2>
          <p className={site.sub}><span>Settlement, receipts and self-hosting.</span> <span>The docs cover the rest.</span></p>
          <a href="/docs" className={site.button}>Read the docs</a>
          <div className={css.art} data-drift><DotArt rows={question} pitch={7} /></div>
        </div>
        <FaqList items={items} />
      </div>
    </section>
  );
}
