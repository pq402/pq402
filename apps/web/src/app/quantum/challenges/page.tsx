import { Figures } from '@/components/Benchmarks';
import { ChallengeTable } from '@/components/ChallengeTable';
import { padlock } from '@/components/dot-matrix/art/padlock';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { asOf, falconSaving, highlights, libraryScore, links, number, programs, scoreOf } from '@/content/challenges';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('challenges');

const Program = ({ of: { address, href } }: { of: { address: string; href: string } }) => <div><dt>Test program</dt><dd data-mono className={css.link}><a href={href}>{address}</a></dd></div>;

export default function Page() {
  return (
    <>
      <PageIntro page="challenges" art={padlock} title="All ten quantum challenges passed" eyebrow="Solana Quantum Readiness Challenges">Solana’s challenges test working code that uses post-quantum signatures. PQ402 completed the set on {asOf}, on Solana’s test network.</PageIntro>
      <Figures id="glance" data={highlights} lead />
      <Sections>
        <Row title="What the challenges are">
          <Prose>
            <p>The <a href={links.home}>Quantum Readiness Challenges</a> are ten building tasks published by Solana. They start with one transaction and end with a token and a program controlled by post-quantum keys. An automated judge tests each program or transaction before it records a pass.</p>
            <p>Eight of the ten also have a leaderboard. Seven rank entries by compute units, and Challenge 7 ranks them by transaction size.</p>
          </Prose>
        </Row>

        <Row id="results" title="Our result in each challenge" intro={<>Scores and ranks as of {asOf}. Ranks change as others enter. The <a href={links.boards}>live leaderboards</a> show the current ones.</>}>
          <ChallengeTable />
        </Row>

        <Row id="falcon" title={`A Falcon-512 transfer for ${falconSaving}% less compute`} intro="Falcon-512 has the smallest signatures of the lattice schemes in the challenges. Solana has no built-in check for it, so a program does the work.">
          <dl className={css.rows}>
            <div><dt>Published library</dt><dd className={css.link}>{number(libraryScore)} CU, with <a href={links.library}>solana-falcon512</a> 0.2.1</dd></div>
            <div><dt>PQ402’s verifier</dt><dd>{number(scoreOf(4).value)} CU</dd></div>
            <div><dt>What was measured</dt><dd>The whole transfer instruction in Challenge 4, including the signature check. The score is the highest of three runs, each with a new key.</dd></div>
            <Program of={programs.falcon} />
          </dl>
          <Prose>
            <p>Our first entry used the published library, and the second used a verifier we wrote for the challenge. Both unpack the public key once, when it is registered. Ours stores a larger form of the key, 5,120 bytes compared with 1,024, and runs the check in generated assembly. Every later signature then costs less to check.</p>
            <p>The trade-off is a larger program: 344 KB, compared with 115 KB.</p>
          </Prose>
        </Row>

        <Row id="slh-dsa" title="An on-chain verifier for SLH-DSA" intro="SLH-DSA relies only on hash functions, so it doesn’t depend on the lattice problems behind ML-DSA and Falcon.">
          <dl className={css.rows}>
            <div><dt>Scheme</dt><dd className={css.link}>SLH-DSA-SHA2-128s, from <a href={links.fips205}>NIST FIPS 205</a></dd></div>
            <div><dt>Signature size</dt><dd>7,856 bytes. A v1 transaction holds 4,096 bytes.</dd></div>
            <div><dt>PQ402’s verifier</dt><dd>{number(scoreOf(9).value)} CU, adjusted by the judge to a signature of standard length</dd></div>
            <div><dt>Challenge’s own verifier</dt><dd>About 370,000 CU, according to its specification</dd></div>
            <Program of={programs.slhDsa} />
          </dl>
          <Prose>
            <p>The signature is uploaded in parts to an account that the program owns. One instruction then checks all of it, which takes about 2,100 SHA-256 hashes. Our verifier, also generated assembly, arranges the inputs so that each hash costs fewer compute units.</p>
          </Prose>
        </Row>

        <Row title="What these results cover">
          <Prose>
            <ul>
              <li><strong>Test network.</strong> Both programs run on devnet, the Solana test network that the challenges use. They hold no real money.</li>
              <li><strong>Unaudited.</strong> Neither program has had an independent review. Don’t use it to protect anything of value.</li>
              <li><strong>Independent of Solana.</strong> A pass means the judge’s checks succeeded. It isn’t an audit or an endorsement of PQ402 by Solana.</li>
              <li><strong>Separate from payments.</strong> PQ402 payments don’t use these two programs. The <a href="/quantum">Security Model</a> lists what PQ402 signs and with which keys.</li>
            </ul>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
