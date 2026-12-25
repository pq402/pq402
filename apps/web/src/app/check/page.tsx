import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { CheckTool } from '@/components/tools/CheckTool';
import { parseAddress } from '@/lib/exposure';
import { pageMetadata, reportMetadata } from '@/lib/metadata';

type Props = { searchParams: Promise<{ wallet?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props) {
  const address = parseAddress((await searchParams).wallet);
  return address ? reportMetadata(address) : pageMetadata('check');
}

export default async function Page({ searchParams }: Props) {
  const { wallet } = await searchParams;
  const address = parseAddress(wallet);
  return (
    <>
      <PageIntro page="check" eyebrow="Tool">Paste a Solana Mainnet address to see whether its Ed25519 public key is visible to a future quantum attacker. Read-only: no wallet connection, no signature.</PageIntro>
      <Sections>
        <CheckTool key={address} wallet={address ?? undefined} badLink={Boolean(wallet) && !address} />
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
