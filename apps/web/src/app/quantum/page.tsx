import { vault } from '@/components/dot-matrix/art/vault';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { Benchmarks } from '@/components/Benchmarks';
import { BudgetBar } from '@/components/Budget';
import { SchemeTable } from '@/components/SchemeTable';
import { CurveDiagram, LatticeDiagram } from '@/components/Diagrams';
import { TrustTable } from '@/components/TrustTable';
import { Timeline, type Milestone } from '@/components/Timeline';
import { Unbroken } from '@/components/ui';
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
  { state: 'done', when: '17 December 2026', title: 'TransactionV2 proposal merged', body: 'SIMD-0759, planned for Solana 3.0' },
  { state: 'done', when: 'December 2026', title: 'First ML-DSA-44 signing on a public test network', body: 'PQ402 settled native post-quantum payments there' },
  { state: 'expected', when: 'January 2027', title: '8,192-byte transactions on Mainnet', body: 'SIMD-0742, a draft. Already used on the test network' },
  { state: 'expected', when: 'February 2027', title: 'ML-DSA-44 signing on Mainnet', body: 'Solana 3.0. The feature gate is still to be assigned' },
];

const scope = [
  ['Test network transaction', 'ML-DSA-44, both signers', 'Yes'],
  ['Transaction ID', 'BLAKE3', 'Yes'],
  ['Delivery receipt', 'ML-DSA-65', 'Yes'],
  ['Bridge Mode authorization', 'ML-DSA-65', 'Yes'],
  ['Bridge Mode receipt', 'ML-DSA-65', 'Yes'],
  ['Mainnet transfer in Bridge Mode', 'Ed25519', 'No'],
];

export default function Page() {
  return (
    <>
      <PageIntro page="quantum" art={vault} title={"What PQ402 signs with post-\u2060quantum keys"} eyebrow="Security Model">Solana is moving to post-quantum signatures. PQ402 already signs with ML-DSA, and your private keys stay with you.</PageIntro>
      <Sections>
        <Row title="How Solana’s signatures are changing">
          <Prose>
            <p>A signature is the only thing Solana asks for before it moves money from a wallet. Mainnet uses Ed25519 signatures, which today’s computers can’t forge. A large enough quantum computer could, by working out the secret key from the public one. No such machine is publicly known to exist.</p>
            <p>Solana 3.0 adds ML-DSA, a signature standard designed to resist quantum attacks. Solana first ran the new signatures on a public test network in December 2026, and targets February 2027 for Mainnet. PQ402 lets you build and test with the new signatures now.</p>
          </Prose>
        </Row>

        <Row title="Why Ed25519 needs replacing" intro="Quantum computers threaten the mathematics behind every elliptic-curve signature, on Solana and elsewhere.">
          <div className={css.pair} data-on>
            <figure><CurveDiagram /><figcaption>Ed25519. The public key is a point on a curve, and Shor’s algorithm works back to the secret.</figcaption></figure>
            <figure><LatticeDiagram /><figcaption>ML-DSA. Finding the nearest point in a lattice with about a thousand dimensions has no known quantum shortcut.</figcaption></figure>
          </div>
          <Prose>
            <p>Ed25519 rests on the elliptic-curve discrete logarithm problem. Shor’s algorithm solves it efficiently on a fault-tolerant quantum computer, turning a public key into its secret key.</p>
            <p>An ordinary Solana address is its Ed25519 public key. The key becomes public on Mainnet the first time the address appears in a transaction, even if it only receives. An address that Mainnet has never seen hasn’t been revealed there, although sharing the address elsewhere also shares the key. <a href="/check">Wallet Check</a> shows which applies to yours.</p>
            <p>ML-DSA is built on lattice problems, which have no known efficient quantum attack. NIST standardized it in 2024 as <a href="https://csrc.nist.gov/pubs/fips/204/final">FIPS 204</a>. On this page, “post-quantum” means designed to resist the quantum attacks known today.</p>
          </Prose>
        </Row>

        <Row id="schemes" title="Signature schemes compared" intro="How large each signature is, and where Solana and PQ402 use it.">
          <SchemeTable />
          <Prose>
            <p>{schemeTable.note}</p>
          </Prose>
        </Row>

        <Row id="txv2" title="How TransactionV2 carries ML-DSA" intro="SIMD-0759 defines a transaction format that can carry more than one kind of signature.">
          <BudgetBar />
          <Prose>
            <ul>
              <li><strong>Typed signatures.</strong> Each one starts with a byte naming its scheme. ML-DSA-44 is <code>0x01</code>, the first post-quantum option.</li>
              <li><strong>Hashed addresses.</strong> An ML-DSA-44 key is 1,312 bytes, too long to be an address. The address is a 32-byte SHA-256 hash that commits to the scheme and the key.</li>
              <li><strong>Keys sent with signatures.</strong> A 2,420-byte signature travels with its 1,312-byte public key and two marker bytes. One signer takes 3,734 bytes, compared with 65 for Ed25519 in the same format.</li>
              <li><strong>A post-quantum fee payer.</strong> The account that pays the network fee can sign with ML-DSA too. With an Ed25519 fee payer, an attacker who forged its signature could drain that account or block the transaction.</li>
            </ul>
            <p>Two ML-DSA-44 signers need 7,468 bytes, which fits the test network’s 8,192-byte limit. Mainnet’s limit is 4,096 bytes today. Open a transaction in the <a href="/inspector">Transaction Inspector</a> to see each part to scale.</p>
          </Prose>
        </Row>

        <Row id="roadmap" title="Solana 3.0 roadmap" intro="Solana’s published target dates, as of 25 December 2026.">
          <Timeline items={roadmap} />
          <Prose>
            <p><a href={SIMD}>SIMD-0759</a> was merged on 17 December 2026. Solana calls it accepted for implementation in Solana 3.0, while the proposal’s own status is still “Idea”. Support is planned in Agave v5.0 and Firedancer v27.01. It isn’t in a release yet, and its Mainnet feature gate is still to be assigned. Solana’s <a href={UPGRADE}>page on post-quantum signing</a> has the current status.</p>
            <p>A PQ402 payment has two ML-DSA-44 signers, so it also needs the <a href={SIZE}>8,192-byte limit</a> of SIMD-0742, which is still a draft. Solana’s <a href={TIMELINE}>latest timeline</a> puts that in January 2027 and post-quantum signatures in February. Both dates depend on Solana’s core developers activating the features.</p>
            <p>Existing wallets keep their Ed25519 keys after the upgrade. To use post-quantum signatures, owners will move their funds to a new address once Mainnet supports one.</p>
          </Prose>
        </Row>

        <Row title="What PQ402 signs today" intro="PQ402 signs with ML-DSA on every network. Off Mainnet, on Solana’s test network while it runs and in the local simulator, that includes the transfer itself.">
          <div className={css.tableWrap}>
            <table className={css.table}>
              <thead><tr><th scope="col">Part</th><th scope="col">Algorithm</th><th scope="col" data-num>Post-quantum</th></tr></thead>
              <tbody>{scope.map(([part, by, safe]) => <tr key={part}><td>{part}</td><td>{by}</td><td data-num>{safe}</td></tr>)}</tbody>
            </table>
          </div>
          <Prose>
            <p><Unbroken>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</Unbroken></p>
            <p>The web connection to pq402.com and the test network’s validators use their own cryptography. No signature scheme protects a stolen seed, so keep yours private.</p>
            <p>PQ402 has also passed all ten of <a href="/quantum/challenges">Solana’s Quantum Readiness Challenges</a>, on the test network.</p>
          </Prose>
        </Row>

        <Row id="trust" title="Who holds the keys" intro="Your private keys stay with you in every mode. PQ402 signs only with its own.">
          <TrustTable />
          <Prose><p>{trust.note} The <a href="/privacy">privacy page</a> lists what the website processes.</p></Prose>
        </Row>

        <Row id="replay" title="How each payment is used once" intro="Replay protection reserves every payment before it settles.">
          <Prose>
            <p>A buyer could send one valid payment to several servers at the same time and try to collect from each. PQ402 prevents this in three steps.</p>
            <ul>
              <li><strong>Reserve.</strong> Before anything is broadcast, the transaction ID is claimed in a shared Redis database. The claim is atomic, so only one request can hold it.</li>
              <li><strong>Check the chain.</strong> If the test network already knows the transaction, the payment is refused.</li>
              <li><strong>Settle, then deliver.</strong> The facilitator co-signs only the exact transfer that was agreed. It issues the receipt after confirmation.</li>
            </ul>
            <p>If Redis can’t be reached, the facilitator refuses new payments until it is back. The <a href="/status">Status page</a> shows whether replay protection is running.</p>
            <h3>On Mainnet</h3>
            <p>In Mainnet Bridge Mode, PQ402 claims the signature of the finalized Mainnet transaction. The transaction’s memo must name the buyer’s authorization, so someone who copies the transfer from the chain can’t use it.</p>
            <p>To have a payment’s terms reviewed before the wallet signs, use the <a href="/docs/review">optional integration with @qavvi/capsules</a>.</p>
            <h3>If confirmation times out</h3>
            <p>A payment can still land after the server stops waiting. The error includes the transaction ID. Look it up before paying again.</p>
          </Prose>
        </Row>
      </Sections>
      <Benchmarks />
    </>
  );
}
