import * as sdk from '@pq402xyz/sdk';
import { Code } from '@/components/Code';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { checkPayment } from '@/components/proof/check-payment.mjs';
import { ProofCheck } from '@/components/proof/ProofCheck';
import { ProofSignatures } from '@/components/proof/ProofSignatures';
import { Unbroken } from '@/components/ui';
import { COMMAND, facts, FILE, record, SCRIPT, signatures } from '@/content/proof';
import { pageMetadata } from '@/lib/metadata';
import { ByNetwork } from '@/components/site/ByNetwork';

export const metadata = pageMetadata('proof');

const names = checkPayment(record, sdk).map(({ id, name }) => ({ id, name }));

export default function Page() {
  return (
    <>
      <PageIntro page="proof" render="receipt" title={"A Solana payment with post-\u2060quantum signatures"} eyebrow="Payment Proof">On {facts.day}, a buyer paid {facts.amount} test SOL for one API call over x402. The buyer and the fee payer both signed with ML-DSA-44 on the Solana test network.</PageIntro>
      <Sections>
        <Row title="What was paid" intro="PQ402 ran both sides of this payment. The buyer was a script with a new wallet, and it called the live API at pq402.com.">
          <dl className={css.rows}>
            <div><dt>Date</dt><dd>{facts.day}, {facts.time}</dd></div>
            <div><dt>Paid for</dt><dd>{facts.resource.name}, one call to <code>{facts.resource.url}</code></dd></div>
            <div><dt>Amount</dt><dd>{facts.amount} test SOL, which has no value</dd></div>
            <div><dt>Buyer</dt><dd data-mono>{facts.buyer}</dd></div>
            <div><dt>Paid to</dt><dd><code>{facts.payTo}</code><br />PQ402’s account, which also paid the network fee of {facts.fee} test SOL</dd></div>
            <div><dt>Transaction ID</dt><dd data-mono>{facts.transaction}</dd></div>
            <div><dt>Slot</dt><dd>{facts.slot}. The network reported it finalized at {facts.finalizedBy}.</dd></div>
          </dl>
        </Row>

        <Row id="check" title="Check the payment" intro="Your browser downloads the saved file and checks it with the SDK. Change one byte to see the checks fail.">
          <ProofCheck file={FILE} names={names} />
        </Row>

        <Row title="Who signed what" intro="Two signatures are in the transaction. The third is on the delivery receipt.">
          <ProofSignatures items={signatures} />
        </Row>

        <Row id="run" title="Run the check yourself" intro="The script needs Node.js 20.19 or later. Once the files are downloaded, it works without a connection.">
          <Code label="In an empty folder">{COMMAND}</Code>
          <Prose>
            <p>To see it fail, run <code>node check.mjs --change-one-byte</code>.</p>
            <p>The file holds the raw transaction, its signatures and public keys, the 402 terms, the API’s answer with the receipt, and the network’s answers as PQ402 fetched them.</p>
          </Prose>
          <div className={css.actions}>
            <a className={css.button} href={FILE} download="payment.json">Download payment.json</a>
            <a className={css.button} data-quiet href={SCRIPT} download="check.mjs">Download check.mjs</a>
          </div>
        </Row>

        <Row id="limits" title="What the file can’t prove">
          <Prose>
            <ul>
              <li><strong>That the network finalized the payment.</strong> The signatures show what each side agreed to. Finality was up to the network’s validators, and the file has only a saved copy of their server’s answer.</li>
              <li><strong>The exact time.</strong> The date comes from the network’s answer and from PQ402’s receipt.</li>
              <li><strong>What the API returned.</strong> The receipt names the URL and the payment. It doesn’t cover the content of the answer.</li>
            </ul>
            <p><ByNetwork up="The Solana test network is temporary. When it ends, this transaction can no longer be looked up there." ended="The Solana test network has ended, so this transaction can no longer be looked up there." /> The saved file can still be checked offline. Test SOL has no value.</p>
            <p><Unbroken>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</Unbroken></p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
