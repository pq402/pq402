import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import { Unbroken } from '@/components/ui';
import { tokenShown } from '@/config/token';
import { updatedFor } from '@/content/rob-privacy';
import { EMAIL, GITHUB } from '@/content/site-map';
import { pageMetadata } from '@/lib/metadata';
import { readConfig } from '@/lib/rob-agent/config';

export const metadata = pageMetadata('terms');

export default function Page() {
  const game = readConfig(), updated = updatedFor(game);
  return (
    <>
      <PageIntro page="terms" eyebrow="Legal">The terms for using pq402.com and its hosted API. Last updated {updated ?? <>28&nbsp;December&nbsp;2026</>}.</PageIntro>
      <Sections>
        <Row title="Beta software">
          <Prose>
            <p>PQ402 is beta software. It has not had an independent security audit. Don’t use it with funds you can’t afford to lose.</p>
            <p>Test SOL is test money with no value. The Solana test network can be reset at any time, which erases its wallets, balances and transactions.</p>
          </Prose>
        </Row>
        <Row title="Bridge Mode uses real money">
          <Prose>
            <p><Unbroken>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</Unbroken> Bridge Mode doesn’t make a Mainnet wallet or transfer quantum-safe.</p>
            <p>Payments go straight from the buyer to the seller. PQ402 never holds them, can’t reverse them and gives no refunds. The seller alone is responsible for what was paid for. A receipt says that a payment was finalized, not that anything was delivered.</p>
          </Prose>
        </Row>
        <Row id="agent-chat" title="Agent chat">
          <Prose>
            <p>The <a href="/agent">agent’s</a> replies are written by an AI model, Anthropic’s Claude. They can be wrong or incomplete. Check them before you rely on them. A receipt proves a payment, not that an answer is right.</p>
            <p>On Mainnet, the agent’s purchases cost real money. It can only ask: each payment goes from your wallet to PQ402 after you approve it there, and it’s final. Check the amount in your wallet before you approve. If a payment’s result is unknown, don’t pay for the same thing again. On the test network the agent spends only test SOL, which has no value. Its replies are not financial, investment, legal or tax advice.</p>
            <p>Don’t send it anything secret, illegal or meant to make it misbehave. We limit how much each visitor can use it, and can turn it off at any time.</p>
          </Prose>
        </Row>
        <Row id="pay" title="Checkout Links">
          <Prose>
            <p>Checkout Links (PQ402 Pay) is software for creating checkouts and checking payments. PQ402 is not a party to a sale. It holds no money, takes no protocol fee in beta and can’t reverse or refund a payment. Ask the seller for a refund.</p>
            <ul>
              <li><strong>Sellers</strong> are responsible for what they sell, how they describe it, refunds, taxes, customer data and following the law. They also honor any agent credit they sell.</li>
              <li><strong>Buyers</strong> should check who they are paying. Anyone can create a checkout, and PQ402 doesn’t verify sellers. A page on pq402.com is not a recommendation.</li>
              <li><strong>Merchant tokens.</strong> Whoever has yours can read your payments and pause your links. Keep it secret. We can’t recover a lost one.</li>
              <li><strong>Not allowed:</strong> fraud, pretending to be someone else, illegal goods or services, and collecting passwords, seed phrases, card numbers or other sensitive data through a checkout. We may remove checkouts that do this. Payments that were already made stay on the network.</li>
            </ul>
            <p>To report a checkout, write to <a href={`mailto:${EMAIL}`}>{EMAIL}</a> with its link.</p>
          </Prose>
        </Row>
        <Row title="Provided as is">
          <Prose>
            <p>The site, tools and API are provided as they are, without warranties of any kind. They can change, fail or stop without notice. To the extent the law allows, PQ402 is not liable for losses that come from using them.</p>
          </Prose>
        </Row>
        <Row title="Your keys and your checks">
          <Prose>
            <p>You are responsible for any keys you generate and for backing them up. We don’t hold them and can’t recover them.{game && <> Our server makes the ordinary wallet in the <a href="/rob">game</a> and has its key. Never send real funds to any wallet or address on that page.</>}</p>
            <p>An <a href="/check">exposure report</a> describes public blockchain data at one moment. It isn’t a security audit, and it doesn’t tell you whether a wallet has been compromised.</p>
          </Prose>
        </Row>
        <Row title="Open-source SDK">
          <Prose>
            <p>The SDK and the code for this site are open source under the <a href={`${GITHUB}/blob/main/LICENSE`}>MIT License</a>. That license governs your use of the code. These terms cover the hosted site and API.</p>
          </Prose>
        </Row>
        <Row title="No financial advice">
          <Prose>
            <p>Nothing here is financial, investment, legal or tax advice, or an offer to buy or sell anything.{tokenShown() && <> Crypto tokens can lose all their value. The only official $PQPAY address is the one on the <a href="/token">token page</a>.</>}</p>
          </Prose>
        </Row>
        <Row title="Fair use and contact">
          <Prose>
            <p>Don’t use the service to break the law, attack or overload it or anyone else, or get around its request limits. We may block traffic that does.</p>
            {game && <p>There is one exception to the rule against attacks, the <a href="/rob">game</a>. You may attack the vault listed as “Vault” under “The addresses” on that page, and the program that guards it. You may send payments to the listed shop, but not attack it. The shop is another vault of ours, and the reserve that refills the wallet we pay network fees from. You may do all this only with transactions on Solana Devnet, and you may use the four keys we published there. The shop and our other vaults on the same program aren’t targets, so you may not attack them, even if you find a way that would work. If the page says that attacks are closed, this permission has ended.</p>}
            {game && <p>Everything else stays off limits too: vaults of other people, our other wallets, our website, the game’s server, our computers and accounts, our providers, Devnet itself, and other visitors and their wallets. The “Rob both” button is fine: our server makes that ordinary wallet and empties it itself. Don’t trick or threaten anyone to get a key, and don’t flood anything with requests or transactions. Our request limits apply to the game too. Paying the network fee yourself, as the page offers, doesn’t break them.</p>}
            {game && <p>The game uses test SOL, which has no value. There is no prize. We can pause or end it at any time.</p>}
            <p>If these terms change, we’ll update the date at the top. Questions: <a href={`mailto:${EMAIL}`}>{EMAIL}</a>.</p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
