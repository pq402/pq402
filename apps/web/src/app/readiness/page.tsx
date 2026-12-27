import { StarCard } from '@/components/GitHubStar';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import { ReadinessTool } from '@/components/tools/ReadinessTool';
import css from '@/components/page.module.css';
import { baseline } from '@/content/readiness';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('readiness');

const SCORE = [['High', 20, 5, 40], ['Medium', 10, 2, 20], ['Low', 4, 1, 8], ['Info', 0, 0, 0]] as const;

export default function Page() {
  return (
    <>
      <PageIntro page="readiness" eyebrow="Tool">Which public repositories have code that Solana’s larger transactions, TransactionV2 (0x82) or post-quantum signatures will break? These are static heuristic checks at one commit, not security audits.</PageIntro>
      <Sections>
        <ReadinessTool reports={baseline.reports} />
        <StarCard>The scanner and all its rules are open source under the MIT license.</StarCard>
        <Row id="method" title="How it works" intro={<>Every score comes from the engine of <code>pq402 scan</code>, which reads code as text. The same commit and rules always give the same score.</>}>
          <Prose>
            <h3>What the rules look for</h3>
            <ul>
              <li><strong>Size limits.</strong> Transactions capped at 1,232 bytes, the legacy limit, or at 4,096 bytes.</li>
              <li><strong>Version limits.</strong> Reads that stop at transaction version 0 or 1, and parsers that don’t know TransactionV2 (<code>0x82</code>, SIMD-0759).</li>
              <li><strong>Ed25519 assumptions.</strong> Signatures of exactly 64 bytes, checks that accept only Ed25519, and on-curve checks that refuse ML-DSA-44 wallets.</li>
              <li><strong>Libraries.</strong> <code>@x402/svm</code>, which has no version 2 or ML-DSA-44 support.</li>
            </ul>
            <h3>How the score is made</h3>
            <p>It starts at 100. Each rule with a finding takes points off once, then a little more for each further file, up to a maximum. Findings in tests, stories, fixtures and benchmarks don’t count.</p>
            <table className={css.table}>
              <thead><tr><th scope="col">Severity</th><th scope="col" data-num>First file</th><th scope="col" data-num>Each further</th><th scope="col" data-num>At most</th></tr></thead>
              <tbody>{SCORE.map(([name, ...points]) => <tr key={name}><td>{name}</td>{points.map((n, i) => <td key={i} data-num>{n}</td>)}</tr>)}</tbody>
            </table>
            <h3>What it doesn’t say</h3>
            <ul>
              <li><strong>It isn’t a security audit.</strong> The rules are ours. They read text, not types, so they can miss things and can be wrong.</li>
              <li><strong>100 doesn’t prove that a project is ready</strong>, and a low score says nothing about its quality or security.</li>
              <li><strong>Some findings can’t be fixed yet.</strong> Solana Mainnet doesn’t run TransactionV2, its rules can still change, and libraries have to support it first.</li>
              <li><strong>A score is for one commit at one time.</strong> The project may have changed since. Files that a project leaves out of GitHub’s archives aren’t read.</li>
            </ul>
            <p>The projects in the index aren’t affiliated with PQ402, apart from <code>pq402/pq402</code>, which is our own. Is a finding wrong? <a href="https://github.com/pq402/pq402/issues">Tell us on GitHub</a>. Every rule and its source is in the <a href="https://github.com/pq402/pq402/blob/main/docs/READINESS-SCAN.md">scan documentation</a>.</p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
