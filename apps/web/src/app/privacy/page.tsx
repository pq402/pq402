import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import { EMAIL } from '@/content/site-map';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('privacy');

export default function Page() {
  return (
    <>
      <PageIntro page="privacy" eyebrow="Legal">What pq402.com handles, where it goes and how long it stays. Last updated 25 December 2026.</PageIntro>
      <Sections>
        <Row title="The short version">
          <Prose>
            <ul>
              <li>No accounts, no wallet connection and no sign-up.</li>
              <li>No analytics, advertising or tracking cookies.</li>
              <li>We don’t keep a database of the wallet addresses you check. Results are cached for up to five minutes, without the address.</li>
              <li>We never ask for a seed phrase or secret key. Don’t enter one here.</li>
            </ul>
          </Prose>
        </Row>
        <Row title="Checking a wallet">
          <Prose>
            <p>When you use the <a href="/check">exposure checker</a>, the address goes to our server. The server looks up its public record through Helius or Solana’s public Mainnet server. These lookups are read-only: they can’t move funds or change anything.</p>
            <p>To make repeat checks faster, the result is cached for up to five minutes in our server’s memory and in a Redis database. It’s stored under a scrambled key made from the address and a secret on our server. The address itself isn’t stored with it.</p>
            <p>An ordinary check doesn’t put the address in the page’s link. “Share on X” does: the link in the post contains the full address, so X, and anyone who sees or opens it, can read the address and look it up. Our host’s request logs can include it too. The post’s preview picture shows a shortened address and the result, never the balance. We ask search engines not to list these links.</p>
          </Prose>
        </Row>
        <Row title="Wallets and test transactions">
          <Prose>
            <p>The <a href="/wallet">wallet generator</a> and the demo create keys in your browser. Secret keys and seeds are not sent to us. If you fund a wallet or send a transaction, its public address and the transaction are.</p>
            <p>Transactions settle on Solana Edgenet, a public test network, where anyone can read them. To stop a payment being used twice, we store its transaction ID in a Redis database for 24 hours.</p>
            <p>If a seller uses our API for a Bridge Mode payment on Mainnet, the seller sends us the buyer’s authorization and transaction signature. We look up that public transaction through Helius, and store its signature in Redis for 48 hours to stop it being used twice.</p>
            <p>The <a href="/status#feed">live feed</a> lists the last 25 payments settled through our API, on Edgenet and Mainnet. It shows each one’s public transaction ID, network, asset, size and time. It doesn’t show the payer, recipient, amount or what was bought, though anyone can look the first three up on the public network. An entry is deleted once 25 newer ones arrive.</p>
            <p>The demo can keep its latest receipt in your browser’s session storage, to open it in the verifier. It’s removed when the verifier reads it or you close the tab.</p>
          </Prose>
        </Row>
        <Row title="Your IP address">
          <Prose>
            <p>Our server holds IP addresses in memory for a short time to limit how many requests each visitor can make. Vercel hosts the site and may process IP addresses and request logs to run and protect it. Some tools connect your browser straight to Edgenet, which can also see your IP address.</p>
          </Prose>
        </Row>
        <Row title="Other sites and contact">
          <Prose>
            <p>X, GitHub, npm and other sites we link to have their own privacy policies. If you email us, we receive your address and message, and use them to reply.</p>
            <p>If this page changes, we’ll update the date at the top. Questions: <a href={`mailto:${EMAIL}`}>{EMAIL}</a>.</p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
