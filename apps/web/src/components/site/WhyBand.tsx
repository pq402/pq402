import { ByNetwork } from './ByNetwork';
import site from './site.module.css';
import { StackCarousel } from './StackCarousel';
import css from './WhyBand.module.css';

/** One dot is one byte, and both drawings share a scale. Sizes: src/content/schemes.ts, checked in test/home.test.ts. */
const COLUMNS = 110;
const schemes = [
  { id: 'ed25519', name: 'Ed25519', bytes: 64, across: 32, text: 'Every Mainnet wallet signs with it today. A large enough quantum computer could break it.' },
  { id: 'mldsa44', name: 'ML-DSA-44', bytes: 2420, across: COLUMNS, text: 'The NIST standard Solana 3.0 adds, designed to resist quantum attacks.' },
];

export function WhyBand() {
  return (
    <section id="why" aria-labelledby="why-title" className={`${site.band} ${site.dark} ${css.band}`}>
      <div className={site.container}>
        <p className={css.label}>Works with</p>
        <StackCarousel />
        <div className={`${site.centered} ${css.head}`} data-rise>
          <h2 id="why-title" className={`${site.h2} ${site.large}`}><span>Today’s wallets</span> <span>weren’t built for quantum</span></h2>
          <p className={site.sub}>Post-quantum means designed to resist quantum computers. PQ402 signs authorizations and receipts that way today.</p>
        </div>
        <ul className={css.schemes} data-rise-each>
          {schemes.map(({ id, name, bytes, across, text }) => (
            <li key={id} className={css[id]}>
              <svg viewBox={`0 0 ${COLUMNS * 10} ${(bytes / across) * 10}`} aria-hidden>
                <pattern id={`byte-${id}`} width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="3.8" fill="currentColor" /></pattern>
                <rect width={across * 10} height={(bytes / across) * 10} fill={`url(#byte-${id})`} />
              </svg>
              <div>
                <h3>{name}</h3>
                <p className={css.size}><b>{bytes.toLocaleString('en-US')}</b> bytes a signature</p>
                <p className={css.text}>{text}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className={css.note}>One dot is one byte. <ByNetwork up="Solana targets February 2027 for post-quantum signatures on Mainnet, and PQ402 already runs them on the test network." ended="Solana targets February 2027 for post-quantum signatures on Mainnet. PQ402 has already settled payments with them on Solana’s test network, which has ended." /> <a href="/quantum">Read the security model</a></p>
      </div>
    </section>
  );
}
