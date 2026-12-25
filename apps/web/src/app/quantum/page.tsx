import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { BudgetBar } from '@/components/Budget';
import { SchemeTable } from '@/components/SchemeTable';
import { CurveDiagram, LatticeDiagram } from '@/components/Diagrams';
import { TrustTable } from '@/components/TrustTable';
import { Timeline, type Milestone } from '@/components/Timeline';
import { trust } from '@/content/compare';
import { schemeTable } from '@/content/schemes';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('quantum');
const SIMD = 'https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md';
const SIZE = 'https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md';
const UPGRADE = 'https://solana.com/upgrades/post-quantum-transaction-signing';
const TIMELINE = 'https://solana.com/news/solana-accelerates-post-quantum-roadmap-to-february-including-consensus';

const roadmap: Milestone[] = [
  { state: 'done', when: 'August 2024', title: 'NIST standardizes ML-DSA', body: 'Published as FIPS 204' },
  { state: 'done', when: '17 December 2026', title: 'TransactionV2 accepted', body: 'SIMD-0759, merged for implementation in Solana 3.0' },
  { state: 'live', when: 'Since 17 December 2026', title: 'ML-DSA-44 signing on Edgenet', body: 'A temporary test network. PQ402 settles here' },
  { state: 'expected', when: 'January 2027', title: '8,192-byte transactions on Mainnet', body: 'SIMD-0742. Already running on Edgenet' },
  { state: 'expected', when: 'February 2027', title: 'ML-DSA-44 signing on Mainnet', body: 'Solana 3.0. Its feature gate isn’t assigned yet' },
];

const scope = [
  ['Edgenet transaction', 'ML-DSA-44, both signers', 'Yes'],
  ['Transaction ID', 'BLAKE3', 'Yes'],
  ['Delivery receipt', 'ML-DSA-65', 'Yes'],
  ['Bridge Mode authorization', 'ML-DSA-65', 'Yes'],
  ['Bridge Mode receipt', 'ML-DSA-65', 'Yes'],
  ['Mainnet transfer in Bridge Mode', 'Ed25519', 'No'],
];

export default function Page() {
  return (
    <>
      <PageIntro page="quantum" eyebrow="Security model">A large enough quantum computer could forge the signatures Solana uses today. Here is why, what changes, and what PQ402 does and doesn’t protect.</PageIntro>
      <Sections>
        <Row title="The short version">
          <Prose>
            <p>Owning a Solana wallet means being able to sign for it. The network checks the signature and nothing else. Today’s signatures are safe because working backwards from a public address to its secret key would take an ordinary computer longer than anyone can wait.</p>
            <p>A big enough quantum computer has a shortcut. No such machine is publicly known to exist. But changing the signatures under a live network takes years, so the work has to start before the machine does.</p>
          </Prose>
        </Row>

        <Row title="Why Ed25519 breaks" intro="The weakness is in the maths, not in Solana’s code.">
          <div className={css.pair} data-on>
            <figure><CurveDiagram /><figcaption>Ed25519. The public key is a point on a curve, and Shor’s algorithm works back to the secret.</figcaption></figure>
            <figure><LatticeDiagram /><figcaption>ML-DSA. Finding the nearest point in a lattice with hundreds of dimensions has no known quantum shortcut.</figcaption></figure>
          </div>
          <Prose>
            <p>Ed25519 rests on the elliptic-curve discrete logarithm problem. Shor’s algorithm solves it efficiently on a fault-tolerant quantum computer, turning a public key into its secret key.</p>
            <p>An ordinary Solana wallet address <em>is</em> its Ed25519 public key, so there is nothing left to discover. Every wallet’s key is already public, used or not.</p>
            <p>ML-DSA is built on lattice problems, with no efficient quantum attack known. NIST standardized it in 2024 as <a href="https://csrc.nist.gov/pubs/fips/204/final">FIPS 204</a>. “Quantum-safe” here means designed to resist known quantum attacks. Nobody can prove that a better one won’t be found.</p>
          </Prose>
        </Row>

        <Row id="schemes" title="Signature schemes compared" intro="What each one protects, what it costs in bytes, and where PQ402 uses it.">
          <SchemeTable />
          <Prose>
            <p>{schemeTable.note}</p>
            <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p>
          </Prose>
        </Row>

        <Row id="txv2" title="How SIMD-0759 and TxV2 respond" intro="A new transaction format that can carry more than one kind of signature.">
          <BudgetBar />
          <Prose>
            <ul>
              <li><strong>Typed signatures.</strong> Each one starts with a byte naming its scheme. ML-DSA-44 is <code>0x01</code>, the first post-quantum option.</li>
              <li><strong>Hashed addresses.</strong> An ML-DSA-44 key is 1,312 bytes, too long to be an address. The address is a 32-byte SHA-256 hash that commits to the scheme and the key.</li>
              <li><strong>The key travels along.</strong> A 2,420-byte signature carries its 1,312-byte public key and two marker bytes. That makes 3,734 bytes for one signer, against 65 for Ed25519 in the same format.</li>
              <li><strong>A post-quantum fee payer.</strong> Without one, a forged Ed25519 fee payer could still block or drain the account paying for a quantum-safe wallet’s transactions.</li>
            </ul>
            <p>Two such signers need 7,468 bytes. That fits under Edgenet’s 8,192-byte limit but not under the 4,096 bytes it replaces. See it to scale in the <a href="/inspector">inspector</a>.</p>
          </Prose>
        </Row>

        <Row id="roadmap" title="Solana 3.0 roadmap" intro="Solana’s targets, not promises. Checked on 25 December 2026.">
          <Timeline items={roadmap} />
          <Prose>
            <p><a href={SIMD}>SIMD-0759</a> was merged on 17 December 2026, which means it is accepted for implementation. It ships in Solana 3.0, supported by Agave v5.0 and Firedancer v27.01. No release includes it yet, and its Mainnet feature gate is still to be assigned. Solana’s <a href={UPGRADE}>page on post-quantum signing</a> has the current status.</p>
            <p>PQ402’s two-signer transaction also needs the <a href={SIZE}>8,192-byte limit</a> of SIMD-0742. Solana’s <a href={TIMELINE}>latest timeline</a> puts that in January 2027 and post-quantum signatures in February. Both depend on core developers activating them.</p>
            <p>The upgrade won’t convert existing wallets. Owners will need to move their funds to a new post-quantum address once Mainnet supports one.</p>
          </Prose>
        </Row>

        <Row title="What PQ402 covers" intro="Only Edgenet transactions use post-quantum signatures throughout.">
          <div className={css.tableWrap}>
            <table className={css.table}>
              <thead><tr><th scope="col">Part</th><th scope="col">Protected by</th><th scope="col" data-num>Quantum-safe</th></tr></thead>
              <tbody>{scope.map(([part, by, safe]) => <tr key={part}><td>{part}</td><td>{by}</td><td data-num>{safe}</td></tr>)}</tbody>
            </table>
          </div>
          <Prose>
            <p>Outside this list: a stolen seed can still be spent, whatever the signature scheme. The web connection to pq402.com and the validators running Edgenet use their own cryptography, which PQ402 doesn’t control.</p>
          </Prose>
        </Row>

        <Row id="trust" title="Who holds keys, and who sees what" intro="Your private keys stay with you in every mode.">
          <TrustTable />
          <Prose><p>{trust.note} The <a href="/privacy">privacy page</a> covers what the website handles.</p></Prose>
        </Row>

        <Row id="replay" title="One payment, used once" intro="Replay protection that refuses when it isn’t sure.">
          <Prose>
            <p>A strong signature doesn’t stop someone sending the same valid payment to several servers at once, hoping each one delivers. PQ402 closes that gap in three steps.</p>
            <ul>
              <li><strong>Reserve.</strong> Before anything is broadcast, the transaction ID is claimed in a shared Redis database. The claim is a single step, so only one request can win it.</li>
              <li><strong>Check the chain.</strong> If Edgenet already knows the transaction, the payment is refused.</li>
              <li><strong>Settle, then deliver.</strong> The facilitator co-signs one exact transfer and nothing else. The receipt comes after confirmation.</li>
            </ul>
            <p>If Redis can’t be reached, the facilitator settles nothing. This is called failing closed: a buyer may have to wait, but a payment is never accepted twice because a safeguard was down. You can see whether it’s answering on the <a href="/status">status page</a>.</p>
            <h3>On Mainnet</h3>
            <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. In Bridge Mode, the claim uses the signature of the finalized Mainnet transaction, and its memo has to name the buyer’s authorization. Someone who only saw the transfer can’t use it.</p>
            <p>Before the wallet signs, you can also have the terms reviewed by <a href="/docs#qavvi">@qavvi/capsules</a>, a separate open-source package. That is optional, and doesn’t make the transfer quantum-safe.</p>
            <h3>Known limit</h3>
            <p>If confirmation takes too long, a payment can land after the server has given up. The buyer gets the transaction ID with the error, and should look it up before paying again.</p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
