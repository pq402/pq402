import { Block, Card, Cards, Field, Fields, H2, H3, Note, Table } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import * as code from '@/content/snippets';

export default <>
  <p>A buyer can ask for a paid answer that only one key can open. The buyer sends an ML-KEM-768 public key (FIPS 203) with the request. The seller encrypts the answer to it with AES-256-GCM and binds it to the payment’s receipt. Someone who records the traffic today can’t read the answer later by breaking the TLS key exchange with a quantum computer.</p>

  <H2 id="buyer">Buy an encrypted answer</H2>
  <p>PQ402’s <a href="/directory">paid APIs</a> support this, with test SOL while Solana’s test network runs. Send the key in the <code>X-PQ402-KEM-Public-Key</code> header. The answer has <code>encrypted</code> in place of <code>result</code>. You need SDK 0.7.0 or later.</p>
  <Block title="encrypted.mts" code={code.tabKem} />
  <ul>
    <li><strong>Verify the receipt first.</strong> It shows that pq402.com confirmed a payment. It doesn’t show who encrypted the answer: anyone who knows your public key can encrypt to it, and the envelope isn’t signed. HTTPS is what shows that the answer came from the seller. Save the receipt key once and compare it, rather than trusting a new one each time.</li>
    <li><strong>Check that the receipt is for your payment.</strong> The code above checks only who signed it. To check the payment too, pay with <code>preparePayment</code> and <code>sendPayment</code>, as in <a href="/docs/how-it-works#run-it">these steps</a>, and go on only if <code>receiptProblem</code> is null.</li>
    <li><strong>Use a new key for each request,</strong> then delete it. If one key serves many requests and leaks, all of their answers can be read.</li>
    <li><strong>Send the payment in the body,</strong> as the client does. In a header it takes more than 20,000 characters, which is over the Node.js default limit.</li>
  </ul>

  <H2 id="seller">Encrypt your own answers</H2>
  <p>Any paywall can do the same. Read the buyer’s key from the header and pass it to <code>encryptPaidResponse</code> with the receipt’s <code>hash</code>. This Next.js route answers in plain text if the buyer sends no key.</p>
  <Block title="app/api/report/route.ts" code={sample.encryptSell} />
  <p>Check the key before the paywall runs, as this route does. Your handler runs after the payment has settled, and a malformed key there would cost the buyer money. PQ402’s own APIs refuse one with <code>invalid_kem_public_key</code> before they charge.</p>

  <H2 id="sessions">Encrypt session calls</H2>
  <p>In a <a href="/docs/sessions">session</a>, set <code>encrypt: true</code>. The SDK makes a new key for the call, and the signed voucher covers it, so nobody on the way can swap it. The answer is bound to the voucher’s hash instead of a receipt. You need SDK 0.8.0 or later.</p>
  <Block title="encrypted-call.ts" code={sample.sessionEncrypted} />

  <H2 id="protects">What it protects</H2>
  <Table label="What encryption covers" head={['Part', 'Encrypted?']} rows={[
    ['The answer: the result field of PQ402’s APIs, or whatever you encrypt', 'Yes'],
    ['The request and its URL, headers and input', 'No, HTTPS only'],
    ['The payment and the receipt', 'No, HTTPS only. Payments are public on the network'],
    ['Refusals and errors', 'No, HTTPS only'],
    ['The length and time of the answer', 'No'],
  ]} />
  <Note kind="warning" title="The seller can read the answer">
    <p>The server that makes the answer sees all of it. Encryption protects it on the way, including from proxies and logs. For sessions, PQ402’s server also keeps the last answer until the session closes. In a browser, you also trust the page that decrypts.</p>
  </Note>

  <H2 id="envelope">The envelope</H2>
  <Block title="encrypted.json" code={sample.envelopeJson} />
  <p>The AES key comes from HKDF-SHA256 over the ML-KEM shared secret, and is bound to the ciphertext and the public key. The receipt’s hash is authenticated with the content, so an envelope can’t be moved to another receipt. The <a href="https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#encrypted-responses">protocol document</a> has the exact bytes for other implementations.</p>

  <H2 id="reference">Functions</H2>
  <Fields>
    <Field name="generateKemKeypair(seed?)">Makes a key pair: a 1,184-byte public key and a 2,400-byte secret key. A 64-byte <code>seed</code> gives the same pair every time.</Field>
    <Field name="decodeKemPublicKey(value)">Reads and checks the header’s base64 value. Throws if it isn’t a valid key.</Field>
    <Field name="encryptPaidResponse({ publicKey, receiptId, body })">For the seller. <code>body</code> is text or bytes, up to 16 MiB. Returns the envelope.</Field>
    <Field name="decryptPaidResponse({ secretKey, receiptId, envelope })">For the buyer. Pass the <code>hash</code> of the receipt you verified, not the ID in the envelope. Returns bytes.</Field>
  </Fields>
  <H3 id="errors">Errors</H3>
  <p>These functions throw a <code>ResponseEncryptionError</code> with a <code>code</code>.</p>
  <Table label="Encryption errors" head={['Code', 'What to check']} rows={[
    [<code key="1">invalid_kem_public_key</code>, 'The key isn’t 1,184 bytes in standard base64, or isn’t a valid ML-KEM-768 key.'],
    [<code key="2">invalid_kem_secret_key</code>, 'The secret key isn’t 2,400 bytes, or is damaged.'],
    [<code key="3">invalid_kem_seed</code>, 'The seed isn’t 64 bytes.'],
    [<code key="4">invalid_receipt_id</code>, 'The receipt ID isn’t 64 lowercase hex characters.'],
    [<code key="5">invalid_body</code>, 'The body isn’t text or bytes.'],
    [<code key="6">body_too_large</code>, 'The body is larger than 16 MiB.'],
    [<code key="7">invalid_envelope</code>, 'A field is missing, unknown or malformed.'],
    [<code key="8">receipt_mismatch</code>, 'The envelope names another receipt.'],
    [<code key="9">decryption_failed</code>, 'The key is wrong, or the envelope was changed.'],
    [<code key="10">webcrypto_unavailable</code>, 'In a browser, the page isn’t on HTTPS or localhost.'],
  ]} />

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/directory" title="Try it in your browser">Call a paid API with encryption on.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Pin the key and check who signed.</Card>
    <Card href="/docs/paywalls" title="API paywalls">Charge for a route in Next.js, Hono or Express.</Card>
    <Card href="/quantum" title="Security model">What PQ402 signs and who holds the keys.</Card>
  </Cards>
</>;
