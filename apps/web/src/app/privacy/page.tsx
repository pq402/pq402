import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import { RobPrivacy } from '@/components/rob/Privacy';
import { GAME, updatedFor } from '@/content/rob-privacy';
import { EMAIL } from '@/content/site-map';
import { pageMetadata } from '@/lib/metadata';
import { readConfig } from '@/lib/rob-agent/config';

export const metadata = pageMetadata('privacy');

export default function Page() {
  // The game and the sentences about it go live together.
  const game = readConfig(), updated = updatedFor(game);
  return (
    <>
      <PageIntro page="privacy" eyebrow="Legal">What pq402.com handles, where it goes and how long it stays. Last updated {updated ?? <>28&nbsp;December&nbsp;2026</>}.</PageIntro>
      <Sections>
        <Row title="The short version">
          <Prose>
            <ul>
              <li>No accounts and no sign-up. You connect a wallet only if you choose to pay a <a href="#pay">checkout</a> or the <a href="#agent-chat">agent’s purchases</a> with it.</li>
              <li>No analytics, advertising or tracking cookies.</li>
              <li>We don’t keep a database of the wallet addresses you check for free. Results are cached for up to five minutes, without the address. If you buy an audit on Mainnet, we keep the address <a href="#agent-chat">with the purchase</a>.</li>
              <li>We never ask for a seed phrase or secret key. Don’t enter one here.</li>
            </ul>
          </Prose>
        </Row>
        <Row title="Checking a wallet">
          <Prose>
            <p>When you use the <a href="/check">exposure checker</a>, the address goes to our server. The server looks up its public record through Helius or Solana’s public Mainnet server. These lookups are read-only: they can’t move funds or change anything.</p>
            <p>To make repeat checks faster, the result is cached for up to five minutes in our server’s memory and in a Redis database. It’s stored under a scrambled key made from the address and a secret on our server. The address itself isn’t stored with it.</p>
            <p>A batch check sends up to 25 addresses in one request, in its body, and looks each one up the same way. We don’t store, cache or log these addresses, and they don’t go in a link. The report you download is made in your browser. The command <code>pq402 audit</code> sends the same request.</p>
            <p>To estimate a balance in dollars, our server asks Coinbase for the price of SOL. That request says nothing about you or the address.</p>
            <p>Each report has its own link, which contains the full address. It appears in your address bar and browser history after a check. If you reload, copy or share it, the link reaches our host, whose request logs can include it. Anyone you share it with, including X, can read the address and look it up. The preview picture shows a shortened address, the result, the grade, the SOL balance, the number of transactions and whether the wallet has signed one. Our host can keep the picture for five minutes, and X can keep its own copy. We ask search engines not to list these links.</p>
          </Prose>
        </Row>
        <Row title="Wallets and test transactions">
          <Prose>
            <p>The <a href="/wallet">wallet generator</a> and the demo create keys in your browser. Secret keys and seeds are not sent to us. If you fund a wallet or send a transaction, its public address and the transaction are.{game && <> The ordinary wallet in the <a href="/rob">game</a> is different: our server makes it, and has its key.</>}</p>
            <p>{game ? <>Test payments settle on a public Solana test network, where anyone can read them. The <a href="#rob">game</a> uses another one, Solana Devnet, and has its own section below.</> : 'Test transactions settle on a public Solana test network, where anyone can read them.'} To stop a payment being used twice, we store its transaction ID in a Redis database for 24 hours. With it we keep what we need to return a lost receipt: a hash of the payment’s terms, the time, a random ID of this use, and the receipt’s signature and time. The hash covers the price, the recipient and the address of what was bought, but doesn’t show them. If the receipt had to be signed again, this lasts 24 hours from then.</p>
            <p>If a seller uses our API for a Bridge Mode payment on Mainnet, the seller sends us the buyer’s authorization and transaction signature. We look up that public transaction through Helius, and store its signature in Redis for seven days to stop it being used twice. For as long, we keep what we need to return a lost receipt: a hash of the payment’s terms, the time, the receipt’s signature in a hidden form, and the paying wallet, the amount and hashes of the transaction, which are public on Mainnet. If the receipt had to be signed again, they last seven days from then. We don’t keep the authorization, or the address of what was bought. To get a receipt again, someone has to send us the whole payment.</p>
            <p>The <a href="/directory">paid APIs</a> work the same way. If you ask one about a Mainnet address, the address is sent in the body of the request and looked up as described above.</p>
            <p>For <a href="/agent">agent spending limits</a>, our server receives the certificate, which holds the owner’s and agent’s public keys and the limits. We don’t store it. We keep its hash, how much of the cap is used and the IDs of its payments in Redis, until an hour after it expires.</p>
            <p>For a <a href="/agent#session">prepaid session</a>, we keep these in Redis until eight days after it expires: its public key, the address that paid, the deposit, the total spent, hashes of recent vouchers and the refund. We also keep the answer to your last call, until you close the session. Your secret keys stay in your browser or program. The <a href="/sandbox">sandbox</a> keeps its temporary session key and deposit in your browser’s local storage until the refund, so that your next visit can finish one that was cut off.</p>
            <p>If you ask a paid API to encrypt its answer, we receive your public key and use it once. We can read the answer, because we make it.</p>
            <p>The <a href="/status#feed">live feed</a> lists the last 25 payments settled through our API, on the test network and Mainnet. It shows each one’s public transaction ID, network, asset, size and time. It doesn’t show the payer, recipient, amount or what was bought, though anyone can look the first three up on the public network. An entry is deleted once 25 newer ones arrive.</p>
            <p>The demo can keep its latest receipt in your browser’s session storage, to open it in the verifier. It’s removed when the verifier reads it or you close the tab.</p>
            <p>The <a href="/verify">verifier</a> checks receipts in your browser. A receipt you paste or upload isn’t sent to us. A link with a receipt in it is different: the receipt names the payer, the recipient, the amount and what was bought, and our host receives it when the link is opened. “Verify” in the live feed makes such a link only for payments made on that page.</p>
          </Prose>
        </Row>
        <Row id="agent-chat" title="Chatting with the agent">
          <Prose>
            <p>When you send a message to the <a href="/agent">agent</a>, it goes to our server and from there to Anthropic, whose Claude model writes the reply.</p>
            <ul>
              <li><strong>Sent to Anthropic.</strong> Your message, the earlier messages in the conversation, and the results of the agent’s payments: the price, the asset, whether it was paid and the data it bought. If you ask about a wallet, that includes its address, balance and activity. We don’t send your IP address or the address of the wallet you pay with, unless you type it in the chat.</li>
              <li><strong>Kept by us.</strong> The conversation, under a random ID in our Redis database, until 30 minutes after you last used it. We also keep the model’s total cost for each day. To limit use, we count each visitor’s messages for an hour and what they cost us for about a day, under a hash of the IP address.</li>
              <li><strong>Kept by Anthropic.</strong> Anthropic deletes API conversations within 30 days, and can keep one for up to two years if its safety systems flag it. It doesn’t train its models on them without permission. See <a href="https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data">Anthropic’s retention policy</a>.</li>
              <li><strong>Never sent.</strong> The secret keys your browser makes for the agent, the budget and the payment authorization. They don’t leave the tab. Your wallet’s keys stay in your wallet.</li>
            </ul>
            <p><strong>On Mainnet, your wallet’s address and each payment are public.</strong> Anyone can see the amount, the asset, the time and that you paid PQ402, for good. The transaction also holds a hash of the payment authorization. Your browser sends our server the signed transaction and the authorization. We send the transaction to Mainnet through Helius or Solana’s public server. If the agent looks up an address, that address is part of the request’s link, so our host’s request logs can include it.</p>
            <p>For a Mainnet purchase, we keep these in Redis:</p>
            <ul>
              <li><strong>The result, for 365 days,</strong> so that the same payment can get it again. For a wallet audit, that includes the address you looked up, its balance and its activity. The result is stored just before the payment is sent, so it stays even if the payment then fails.</li>
              <li><strong>The receipt, for good.</strong> It names the paying and receiving wallets, the amount, the asset, the transaction, the time and what was bought. For a wallet audit, that includes the address you looked up. Anyone who has the receipt’s ID can read it. We don’t list the ID publicly.</li>
              <li><strong>The payment’s records, for good.</strong> They hold the transaction ID, the receipt’s ID, the paying wallet, the amount and a hash of the authorization. Until the payment is settled, they also hold the signed transaction and the request’s link. If it fails, they are deleted after 7 days. A payment refused before it was sent leaves only its transaction ID and the reason, for an hour.</li>
              <li><strong>A visitor count, for about a minute,</strong> under a hash of the IP address.</li>
            </ul>
            <p>The public <a href="/pay/dashboard">dashboard</a> shows these payments for our receiving wallet, with the amount, time, paying wallet and transaction. It leaves out the address you looked up.</p>
            <p><strong>In your browser.</strong> Local storage keeps one record for each payment that was sent and isn’t resolved yet, so that you can still claim it after closing the tab. It holds the time, the tool, the address you looked up, the amount, the terms, your wallet’s address, the signed transaction and its ID, the ML-DSA-65 authorization and our receipt key. It holds no secret key. It’s deleted once you claim the payment, or once it’s confirmed unpaid or expired. Otherwise it goes at your first visit after 365 days.</p>
            <p>Preset tasks don’t use Claude, and nothing from them goes to Anthropic. On the test network, the agent’s payments are public transactions, and the budget is handled like any other <a href="/agent">spending limit</a>, as described above. Don’t type a seed phrase, a secret key or personal details into the chat.</p>
          </Prose>
        </Row>
        <Row id="pay" title="Payment links and checkouts">
          <Prose>
            <p><a href="/pay">Checkout Links</a> stores checkouts and payments in a Redis database. The seller decides what to ask you for, and is responsible for what they do with it.</p>
            <ul>
              <li><strong>Public.</strong> Anyone with a checkout’s link can read what the seller wrote in it, the price and the receiving wallets. Anyone with a receipt’s link can read the order, the paying wallet, the transaction and the time. Receipts are permanent, so that they can always be checked. We ask search engines not to list either.</li>
              <li><strong>By wallet.</strong> The <a href="/pay/dashboard">dashboard</a> shows anyone the payment links of a receiving wallet with their titles, and its payments with amount, time, paying wallet and transaction. It leaves out invoices, receipts, customer details and order IDs.</li>
              <li><strong>Private to the seller.</strong> Your email address and reference, if the seller asks for them. The seller gets them with their merchant token and, if they set one up, in a webhook to their server. We delete our copy 90 days after the payment, or within three days if you don’t pay. The receipt holds only a salted hash, which shows nothing by itself.</li>
              <li><strong>Instant access.</strong> What a seller stores for buyers is encrypted in our database, and our server has the key. It goes out only encrypted to a key that the buyer’s browser made. That key stays in the browser’s storage and isn’t sent to us.</li>
              <li><strong>Seller’s records.</strong> The seller’s own order ID, promo codes and webhook address stay with a paid checkout for good. The merchant token is stored only as a hash, so we can’t show it again.</li>
              <li><strong>Unpaid.</strong> A link that nobody pays or opens for a year is deleted. An unpaid checkout session is deleted after 30 days.</li>
            </ul>
            <p>A Mainnet payment goes to our server as a signed transaction. We check it, store it and send it to Mainnet through Helius or Solana’s public server. To limit how many checkouts one visitor creates and how many promo codes they try, we keep a hash of the IP address for up to an hour.</p>
            <p>If you pay in the browser, it keeps the payment and its receipt on your device until you close the tab, so a reload can’t make you pay twice. If you turn on a review by the optional @qavvi/capsules, or the seller requires one, your browser sends the payment’s terms to qavvi.xyz, encrypted for its worker, and Qavvi can see your IP address. The public receipt then holds the review’s ID, policy hash and time.</p>
          </Prose>
        </Row>
        <Row title="Readiness scans">
          <Prose>
            <p>When you scan a repository on <a href="/readiness">/readiness</a>, its name goes to our server, which downloads that public code from GitHub. GitHub sees our server, not you. The code is read in memory, never run, and dropped after the scan. Don’t enter the name of a private repository: we can’t read it, and the name would still reach GitHub.</p>
            <p>We keep the report in a Redis database for 6 hours, and the repository’s name with its latest score and the time for 30 days, for its badge. None of it says who asked. Anyone can see that score by asking for the badge.</p>
          </Prose>
        </Row>
        {game && <RobPrivacy />}
        <Row title="Your IP address">
          <Prose>
            <p>{game ? 'Our main server' : 'Our server'} holds IP addresses in memory for a short time to limit how many requests each visitor can make. To limit readiness scans, it also counts them in Redis for up to 10 minutes, under a scrambled value made from your address and a secret on our server. {game ? <>The <a href="#rob">game</a> has a server of its own, with its own limits. Vercel hosts the site and {GAME.host} hosts the game’s server. Both may process IP addresses and request logs to run and protect them. Some tools connect your browser straight to a Solana test network,</> : 'Vercel hosts the site and may process IP addresses and request logs to run and protect it. Some tools connect your browser straight to the test network,'} which can also see your IP address. The optional Qavvi guard in the sandbox connects it to qavvi.xyz.</p>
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
