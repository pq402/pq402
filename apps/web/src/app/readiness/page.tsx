import { eye } from '@/components/dot-matrix/art/eye';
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
      <PageIntro page="readiness" art={eye} eyebrow="Tool">Find the code that Solana 3.0 will change. Scan any public GitHub repository for lines that assume today’s transaction sizes, versions and signatures, and see what to do about each one. Scores are static heuristic checks, not a security audit.</PageIntro>
      <Sections>
        <ReadinessTool reports={baseline.reports} />
        <StarCard>The scanner and all its rules are open source under the MIT license.</StarCard>
        <Row id="method" title="How it works" intro={<>The scanner reads code as text and never runs it. The same commit and rules always give the same score. Run <code>pq402 scan</code> to use it on your own computer.</>}>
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
            <h3>Scan every pull request</h3>
            <p>The GitHub Action runs the same scanner in your workflow and writes the findings to the job summary. Set <code>fail-under</code> to fail the job when the score drops below your limit. <a href="https://github.com/pq402/pq402/blob/main/docs/READINESS-SCAN.md#github-action">Add the GitHub Action</a>.</p>
            <h3>How to read a score</h3>
            <ul>
              <li><strong>It covers Solana 3.0 compatibility.</strong> It doesn’t measure a project’s quality or security. The rules read text without its types, so review each finding before you change code.</li>
              <li><strong>100 means that the rules found nothing.</strong> It doesn’t prove that a project is ready, so test your transactions on the test network too.</li>
              <li><strong>Some findings wait for Solana.</strong> Solana Mainnet doesn’t run TransactionV2 yet, its rules can still change, and libraries have to support it first.</li>
              <li><strong>Each score is for one commit at one time.</strong> Scan again after the code changes. Files that a project leaves out of GitHub’s archives aren’t read.</li>
            </ul>
            <p>Third-party projects in the index aren’t affiliated with PQ402. To question a finding, <a href="https://github.com/pq402/pq402/issues">open an issue on GitHub</a>. Every rule and its source is in the <a href="https://github.com/pq402/pq402/blob/main/docs/READINESS-SCAN.md">scan documentation</a>.</p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
