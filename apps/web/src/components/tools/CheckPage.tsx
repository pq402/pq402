import type { SolPrice } from '@/lib/sol-price';
import { PageIntro, Prose, Row, Sections } from '../Page';
import css from '../page.module.css';
import { CheckTool } from './CheckTool';

/** The whole of /check and /check/<address>. `wallet` must already be valid. `badLink` means the link's address wasn't. `price` isn't awaited, so a slow one never holds the page up. */
export function CheckPage({ wallet, badLink, price }: { wallet?: string; badLink?: boolean; price: Promise<SolPrice | null> }) {
  return (
    <>
      <PageIntro page="check" render="key" eyebrow="Tool">Paste a Solana Mainnet address, or up to 25 at once, to get its Quantum Risk Score, A to F: whether its Ed25519 public key is public, and how much SOL that key holds.</PageIntro>
      <Sections>
        <CheckTool key={wallet} wallet={wallet} badLink={badLink} price={price} />
        <Row title="Why almost every wallet is exposed">
          <Prose>
            <p>An ordinary Solana address is its Ed25519 public key. A large enough quantum computer could turn that public key into the secret key. No such machine is publicly known to exist, so an exposed key is a long-term risk, not a sign that your wallet has been compromised.</p>
          </Prose>
          <dl className={css.rows}>
            <div><dt>On Solana</dt><dd>The address is the key. It’s public once the address appears on-chain, even if the wallet has only ever received funds.</dd></div>
            <div><dt>On some other blockchains</dt><dd>The address is a hash of the key. The key stays hidden until the first signature.</dd></div>
          </dl>
        </Row>
        <Row title="What you can do">
          <dl className={css.rows}>
            <div><dt>Today</dt><dd>Nothing needs to move. Mainnet doesn’t support post-quantum signatures yet, and a new ordinary wallet would be exposed in the same way.</dd></div>
            <div><dt>Until Solana 3.0</dt><dd>It’s targeted for February 2027. Until then you can try quantum-safe signing on Edgenet, with test SOL.</dd></div>
            <div><dt>At any time</dt><dd>Ignore anyone offering to “migrate” your wallet. PQ402 will never ask for your seed phrase or secret key.</dd></div>
          </dl>
          <Prose><p>Read more in the <a href="/quantum">security model</a>.</p></Prose>
        </Row>
      </Sections>
    </>
  );
}
