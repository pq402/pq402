import { Block, Card, Cards, Field, Fields, H2, H3, Note } from '@/components/docs/kit';
import * as code from '@/content/snippets';

const manual = `const checkout = window.PQ402Checkout.open("pl_YOUR_LINK_ID", {
  onSuccess(receipt) {
    console.log("Paid", receipt.id);
  },
  onClose() {
    console.log("Closed");
  },
});

// Later, if you need to. It asks the buyer first while a payment is being confirmed.
checkout?.close();`;
const csp = `Content-Security-Policy: script-src 'self' https://pq402.com; frame-src https://pq402.com`;
const cspReact = `Content-Security-Policy: frame-src https://pq402.com`;

export default <>
  <p>Keep buyers on your page while they pay. One script or one React component opens the hosted checkout in a dialog. It works with <a href="/docs/checkout">checkout links and sessions</a>. The script has no dependencies, sets no cookies and doesn’t track anyone.</p>

  <H2 id="script">Add it to any website</H2>
  <p>Load the script, then put your link’s ID on a button.</p>
  <Block title="index.html" code={code.sellEmbed} />
  <p>Any element with <code>data-pq402-link</code> works, also one that you add to the page later. Use a <code>&lt;button&gt;</code> or a link, so that it works from a keyboard. For one order, use the ID of a <a href="/docs/checkout#sessions">checkout session</a>, <code>cs_…</code>, in the same attribute.</p>
  <Note kind="warning" title="Don’t deliver from the browser"><p>Whoever uses the browser can forge the success event. Use it only to update the page. Deliver when your server gets the <a href="/docs/webhooks">signed webhook</a> or has verified the receipt.</p></Note>

  <H2 id="open">Open it from your own code</H2>
  <Block title="checkout.js" code={manual} />
  <p>Only one checkout can be open at a time. While another one is open, <code>open</code> returns <code>null</code>. It also returns <code>null</code> in a browser that can’t show the dialog, and sends that buyer to the checkout page instead. A malformed ID throws a <code>TypeError</code>.</p>

  <H2 id="events">Events</H2>
  <p>The clicked element gets both events, and both bubble, so you can listen on <code>document</code>.</p>
  <Fields>
    <Field name="pq402:success" type="CustomEvent">The checkout reported a payment. It fires once for each opening. <code>event.detail</code> has the receipt’s <code>id</code>, the <code>order</code> and the signed <code>receipt</code>.</Field>
    <Field name="pq402:close" type="CustomEvent">The dialog closed, whether or not the buyer paid.</Field>
  </Fields>
  <p>A checkout that you open with <code>PQ402Checkout.open</code> calls <code>onSuccess</code> and <code>onClose</code> instead, and sends no events.</p>
  <p>To cancel an opening, call <code>event.preventDefault()</code> in an earlier click handler. Disabled buttons and clicks that open a new tab are left to the browser.</p>

  <H2 id="react">React</H2>
  <p>The React button opens the same dialog without loading a script from another site. It needs React 18 or later.</p>
  <Block title="Terminal" lang="bash" code={code.install} />
  <Block title="buy-button.tsx" code={code.sellReact} />
  <p>The button comes unstyled, supports server rendering and accepts every standard button attribute except <code>type</code>, which is always <code>button</code>.</p>
  <Fields title="Props">
    <Field name="linkId" type="string" required>The ID of a link, <code>pl_…</code>, or of a session, <code>cs_…</code>.</Field>
    <Field name="onSuccess" type="(receipt) => void">Runs once, when the checkout reports a payment. For the interface only.</Field>
    <Field name="onClose" type="() => void">Runs when the dialog closes.</Field>
    <Field name="onClick" type="(event) => void">Runs before the dialog opens. Call <code>event.preventDefault()</code> to keep it closed.</Field>
    <Field name="origin" type="string">Where the checkout is served. The default is <code>https://pq402.com</code>. It has to be HTTPS, or HTTP on localhost.</Field>
    <Field name="children" type="ReactNode">The button’s content. The default is <code>Pay</code>.</Field>
  </Fields>
  <p>For a trigger of your own, call <code>openCheckout(linkId, options)</code> from <code>@pq402xyz/sdk/react</code>. It takes <code>origin</code>, <code>onSuccess</code> and <code>onClose</code>.</p>

  <H2 id="csp">Content security policy</H2>
  <p>If your site sends a content security policy, allow <code>https://pq402.com</code>.</p>
  <H3 id="csp-script">With embed.js</H3>
  <Block title="Response header" lang="text" wrap code={csp} />
  <p>A nonce on the script tag works in place of the <code>script-src</code> entry. You don’t need <code>unsafe-inline</code> or a <code>style-src</code> entry for the dialog. The inline listener in the example above needs a nonce or a file of its own.</p>
  <H3 id="csp-react">With React</H3>
  <Block title="Response header" lang="text" wrap code={cspReact} />
  <p>Add these to the policy you already have. Only the embedded checkout can be framed by other sites. Every other page of pq402.com refuses it.</p>

  <H2 id="mainnet">Mainnet payments open a window</H2>
  <p>On Mainnet, a payment with a browser wallet continues in a new window on pq402.com. A site around a frame could cover what the frame shows, so the checkout never asks a wallet for real money inside one. When the buyer has paid, the dialog fetches the receipt, checks it and reports success as usual.</p>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. PQ402 is in beta and hasn’t been independently audited.</p>

  <H2 id="behavior">What buyers see</H2>
  <ul>
    <li>Escape and the close button close the dialog. While a payment is being confirmed, it asks first, because the payment may still go through.</li>
    <li>If the checkout doesn’t load within 12 seconds, the dialog suggests a new tab. A link for that is always at the top.</li>
    <li>A session’s <code>successUrl</code> and a link’s <code>redirectUrl</code> appear as a link after payment. The dialog never moves your page by itself.</li>
    <li>The dialog fills the screen on phones and follows the system’s reduced-motion setting.</li>
  </ul>

  <H2 id="troubleshooting">Troubleshooting</H2>
  <ul>
    <li><strong>The script does nothing.</strong> Load it with a plain <code>&lt;script src&gt;</code> tag over HTTPS, not as a module. The console says so if it can’t start.</li>
    <li><strong>The dialog stays empty.</strong> Check <code>frame-src</code> in your content security policy.</li>
    <li><strong>The buyer sees an error in the dialog.</strong> Open the same checkout at <code>https://pq402.com/pay/&lt;id&gt;</code>. A paused link or an expired session says so there too.</li>
  </ul>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/webhooks" title="Deliver orders">Verify the signed event on your server.</Card>
    <Card href="/docs/checkout" title="Set up the checkout">Add splits, promo codes and instant delivery.</Card>
  </Cards>
</>;
