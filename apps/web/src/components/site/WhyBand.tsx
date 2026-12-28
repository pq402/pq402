import site from './site.module.css';
import css from './WhyBand.module.css';

/** One dot is one byte, and both drawings share a scale. Sizes: src/content/schemes.ts, checked in test/home.test.ts. */
const COLUMNS = 110;
const schemes = [
  { id: 'ed25519', name: 'Ed25519', bytes: 64, across: 32, text: 'Every Mainnet wallet signs with it today. A large enough quantum computer could work out the secret key from the public one.' },
  { id: 'mldsa44', name: 'ML-DSA-44', bytes: 2420, across: COLUMNS, text: 'The NIST standard that Solana 3.0 adds, designed to resist quantum attacks. Agents on PQ402 already sign with it on Edgenet.' },
];

export function WhyBand() {
  return (
    <section id="why" aria-labelledby="why-title" className={`${site.band} ${site.dark}`}>
      <div className={site.container}>
        <div className={site.split} data-rise>
          <h2 id="why-title" className={site.h2}><span>Solana is moving to</span> <span>post-quantum signatures</span></h2>
          <p className={site.sub}>An agent’s wallet is only as safe as the signature behind it. PQ402 lets you build with the new ones now.</p>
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
        <p className={css.note}>One dot is one byte. Solana targets February 2027 for ML-DSA on Mainnet. <a href="/quantum">Read the security model</a></p>
      </div>
    </section>
  );
}
