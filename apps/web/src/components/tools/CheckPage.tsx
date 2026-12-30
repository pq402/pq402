import type { SolPrice } from '@/lib/sol-price';
import { PageIntro, Prose, Row, Sections } from '../Page';
import css from '../page.module.css';
import { CheckTool } from './CheckTool';

/** The whole of /check and /check/<address>. `wallet` must already be valid. `badLink` means the link's address wasn't. `price` isn't awaited, so a slow one never holds the page up. */
export function CheckPage({ wallet, badLink, price }: { wallet?: string; badLink?: boolean; price: Promise<SolPrice | null> }) {
  return (
    <>
      <PageIntro page="check" render="key" eyebrow="Tool">Grade any Solana wallet from A to F. Paste an address, or up to 25 at once, to see whether its public key is on Mainnet and how much SOL it holds. You don’t connect a wallet or sign anything.</PageIntro>
      <Sections>
        <CheckTool key={wallet} wallet={wallet} badLink={badLink} price={price} />
        <Row title="Why almost every wallet is exposed">
          <Prose>
            <p>An ordinary Solana address is its Ed25519 public key. A large enough quantum computer could turn it into the secret key that controls the wallet. No such machine is publicly known to exist. An exposed key is a long-term risk and doesn’t mean that your wallet has been compromised.</p>
          </Prose>
          <dl className={css.rows}>
            <div><dt>On Solana</dt><dd>The address is the key. It’s public once the address appears on-chain, even if the wallet has only ever received funds.</dd></div>
            <div><dt>On some other blockchains</dt><dd>The address is a hash of the key. The key stays hidden until the first signature.</dd></div>
          </dl>
        </Row>
        <Row title="Prepare for Solana 3.0">
          <dl className={css.rows}>
            <div><dt>Today</dt><dd>Find out which of your wallets hold the most SOL on an exposed key, and who controls each one. Your funds can stay where they are: Mainnet doesn’t accept post-quantum signatures yet, and a new ordinary wallet would be exposed in the same way.</dd></div>
            <div><dt>Until Solana 3.0</dt><dd>Solana targets February 2027. Until then, you can practice post-quantum signing on the test network or in the local simulator.</dd></div>
            <div><dt>At any time</dt><dd>Ignore anyone offering to “migrate” your wallet. PQ402 will never ask for your seed phrase or secret key.</dd></div>
          </dl>
          <Prose><p>The Quantum Risk Score is a static heuristic check of public data and doesn’t replace a security audit. Read how post-quantum signatures protect a payment in the <a href="/quantum">Security Model</a>.</p></Prose>
        </Row>
      </Sections>
    </>
  );
}
