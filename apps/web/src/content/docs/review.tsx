import { Block, Card, Cards, Field, Fields, H2, Note, Step, Steps, Tab, Tabs } from '@/components/docs/kit';
import { withoutReview, withReview } from '@/content/qavvi-option';
import { GITHUB } from '@/content/site-map';
import * as code from '@/content/snippets';
import * as samples from './samples/concepts';

export default <>
  <p>Use the optional integration with <a href="https://www.npmjs.com/package/@qavvi/capsules">@qavvi/capsules</a>, a separate open-source package, to review a <a href="/docs/bridge">Mainnet Bridge Mode</a> payment’s terms before anything is signed. If the review fails, nothing is signed.</p>
  <p>Bridge Mode works the same without it. PQ402 doesn’t maintain or audit @qavvi/capsules.</p>

  <H2 id="add">Add a review</H2>
  <p>You need SDK 0.7.0 or later and Node.js 22.13 or later.</p>
  <Block title="Terminal" lang="bash" code={code.qavviInstall} />
  <p>Pass <code>createQavviBridgeReview()</code> as <code>review</code>. The rest of the payment stays the same.</p>
  <Tabs label="Bridge Mode payment with and without a review">
    <Tab name="With a review" title="pay.ts" code={withReview} />
    <Tab name="Without a review" title="pay.ts" code={withoutReview} />
  </Tabs>
  <Note title="The transfer doesn’t change"><p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. A review doesn’t make the transfer quantum-safe. Bridge Mode is in beta and hasn’t had an independent audit.</p></Note>

  <H2 id="evidence">Keep the evidence</H2>
  <p><code>onReview</code> gives you the signed review before the wallet signs. Save its <code>evidence</code>, because you need it to prove later which review a receipt names.</p>
  <Block title="pay-reviewed.ts" code={code.qavvi} />
  <Fields title="createQavviBridgeReview options">
    <Field name="onReview" type="function">Called with each review that passed. If it throws, nothing is signed. The review holds:
      <Fields>
        <Field name="evidence" type="unknown">Qavvi’s signed review. It holds the payment in clear text, so keep it private and out of logs.</Field>
        <Field name="inspection" type="BridgeInspection">Every instruction of the exact transaction, as PQ402 decoded it, and its digests.</Field>
        <Field name="verdict" type="QavviVerdict">What goes into the authorization and the receipt.</Field>
        <Field name="expiresAt" type="number">When the review expires, in Unix milliseconds. An expired review is refused.</Field>
      </Fields>
    </Field>
  </Fields>

  <H2 id="how-it-works">How it works</H2>
  <Steps>
    <Step title="PQ402 reads the transaction"><p>PQ402’s code decodes every instruction of the transaction, including the fee settings and the memo, and compares it with the terms.</p></Step>
    <Step title="Qavvi reviews the terms"><p>Qavvi’s Intel TDX worker reviews the payer, recipient, amount and blockhash, and signs the review with ML-DSA-65. The review names the hash of your authorization’s fields, so it fits only that payment.</p></Step>
    <Step title="The authorization names the review"><p>The ML-DSA-65 authorization holds the review’s digest. The receipt repeats it.</p></Step>
    <Step title="The wallet signs"><p>PQ402 compares the transaction again after your wallet has signed it. If any byte changed, nothing is sent.</p></Step>
  </Steps>
  <p>A <a href="/docs/checkout">split payment</a> gets one review for each recipient.</p>

  <H2 id="scope">What the review covers</H2>
  <ul>
    <li><strong>The terms, not the signed transaction.</strong> Qavvi accepts only a bare transfer, so it reviews a stand-in with the same terms and never sees the transaction your wallet signs. PQ402’s own code checks that one.</li>
    <li><strong>One exact transaction.</strong> From SDK 0.8.0, the authorization’s fields include the digest of the exact transaction, and PQ402 refuses any other bytes. To bind a payment without a review, set <a href="/docs/bridge#bind">bindTransaction</a>. Browser wallets that add their own instructions don’t work with a bound transaction.</li>
    <li><strong>What is sent.</strong> The payment’s terms go to qavvi.xyz, encrypted for the worker.</li>
    <li><strong>If the review fails.</strong> Nothing is signed. The same applies when Qavvi can’t be reached.</li>
    <li><strong>Who you trust.</strong> The package runs in the same process as your wallet key, and it checks the worker for you.</li>
  </ul>

  <H2 id="receipt">What the receipt records</H2>
  <p>From SDK 0.9.0, the receipt holds <code>qavviVerdict</code> next to the review’s digest, as the payer’s client reported them.</p>
  <Fields>
    <Field name="qavviCapsuleReview" type="string">The digest of the review’s evidence.</Field>
    <Field name="qavviVerdict.verdictId" type="string">The review’s ID.</Field>
    <Field name="qavviVerdict.policyHash" type="string">The hash of the policy that was enforced: these wallets and at most this amount. Anyone can compute it again from the receipt.</Field>
    <Field name="qavviVerdict.txDigest" type="string">The digest of the exact transaction.</Field>
    <Field name="qavviVerdict.reviewedAt" type="string">When the worker signed the review, by its own clock.</Field>
  </Fields>
  <p><code>checkQavviVerdict</code>, <code>pq402 verify</code> and the <a href="/verify">Receipt Verifier</a> compare the verdict with the payment offline.</p>
  <Note kind="warning" title="PQ402 doesn’t check the review itself"><p>The facilitator copies the digest and checks only that the verdict fits the payment. It never sees the review, so it can’t tell whether Qavvi made it. Someone with their own client could put invented values there. Ask the payer for the evidence if it matters.</p></Note>

  <H2 id="verify">Verify a review later</H2>
  <p>With the evidence, <code>verifyQavviReviewBinding</code> confirms that the authorization and receipt name this review, and that the transaction is the authorized one.</p>
  <Block title="check-review.ts" code={samples.checkReview} />
  <p>It doesn’t check Qavvi’s own signature. <code>verifySolanaReview</code> from @qavvi/capsules does that.</p>

  <H2 id="agents">Require it for an agent</H2>
  <p>The <a href="/docs/agents#review">agent tools</a> take the same <code>review</code> for Mainnet. From SDK 0.12.0, they check all your spending limits first.</p>

  <H2 id="require">Require a review as a seller</H2>
  <p>Set <code>requireQavviCapsule</code> on a Mainnet checkout, or <code>requireQavvi</code> in <code>withPQ402</code>. With <code>requireQavvi</code>, PQ402’s client signs nothing without a review. A checkout refuses a payment without one with <code>qavvi_review_required</code> before it sends the transfer, so nothing is charged.</p>
  <p>This isn’t a protection against the buyer. PQ402 checks that a review is named, not that it happened. With a paywall, another client can ignore the terms and send the transfer anyway. It is refused after the money has reached you, and you may owe a refund.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href={`${GITHUB}/tree/main/examples/qavvi-capsule-bridge`} title="Full example">Run a reviewed Bridge Mode payment from the repository.</Card>
    <Card href="/docs/bridge" title="Mainnet Bridge Mode">See how the payment settles and how to recover one.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check a receipt’s signature and terms offline.</Card>
  </Cards>
</>;
