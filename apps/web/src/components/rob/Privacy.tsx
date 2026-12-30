import { GAME } from '@/content/rob-privacy';
import { Prose, Row } from '../Page';

/** The part of /privacy about /rob. The page shows it only where the game is: with ROB_AGENT_CONFIG. */
export function RobPrivacy() {
  return (
    <Row id="rob" title="The game: rob this agent">
      <Prose>
        <p>The <a href="/rob">game</a> runs on a server of its own, hosted by {GAME.host}. Your browser contacts it as soon as you open the page, and again about every ten seconds while the page is visible. The game uses test SOL on Solana Devnet. It needs no account and no wallet of yours.</p>
        <ul>
          <li><strong>Public.</strong> An attack that reaches a block is a transaction on Devnet, where anyone can read it. If we pay the fee, it shows our fee wallet and no wallet of yours. The page lists the latest attempts.</li>
          <li><strong>Kept by us.</strong> We keep the attacks we paid for, for seven days. We keep a list of every transaction that names the vault, for good, so that the count stays right if Devnet drops old ones. It holds the transaction’s ID, time, result and amounts, what was tried and whether we paid the fee. With the ID, anyone can look up the wallet that paid. The list includes attacks sent without our server.</li>
          <li><strong>Limits for each visitor.</strong> The server sees your IP address with each request but doesn’t store it. {GAME.host}, which hosts it, sees it too. Our server stores a scrambled value made from it, and one for the network around it, using a key that changes every day. While we have that day’s key, we could work out which address a value came from. With these values we count your requests, attacks and wallets{GAME.chat && ', and chat messages'}. These counts are deleted within about three days. While an attack we pay for is on its way, the values are stored beside it. That link is deleted once it’s in a block, or about an hour after it has failed to get there. The first request after midnight UTC deletes the key of the day before.</li>
          <li><strong>If you pay the fee yourself.</strong> Your browser makes a test wallet, and its key isn’t sent to us. The attack goes from your browser to the Solana node you choose. That node can see your IP address, and the wallet’s address is public. The node that attack.mjs uses can see your IP address too, if you run that script. If you reload the page before the chain has answered, your browser asks the page’s default node about the attack instead. Don’t send real funds to that wallet.</li>
          <li><strong>The ordinary wallet.</strong> Our server makes it, puts test SOL in it and empties it. We delete it from the server after about a week, with its key, unless test SOL is still in it or we can’t read its balance. The page gives you a copy of the key, so never send anything to that wallet.</li>
          <li><strong>In your browser.</strong> Session storage keeps the ways you’ve tried and how many payments to the shop you made today, until you close the tab. It also keeps the ID of an attack or an ordinary wallet that is still under way, so that a reload can go on with it. Local storage keeps one thing, and only if the vault was robbed: the vault’s address and a block number. That way every tab in this browser knows that the attacks are closed. It’s deleted if our server finds later that it wasn’t a robbery. Otherwise it stays until you clear it.</li>
          {GAME.chat && <li><strong>Chatting with the game’s agent.</strong> Your messages go to our server and from there to Anthropic, whose Claude model writes the replies. Anthropic gets the conversation and the results of the agent’s payments, but not your IP address. It keeps them as described <a href="#agent-chat">above</a>. We delete a chat about an hour after you last used it, and it isn’t in our backups. If you give the agent an address and it sends a payment, that address and the amount are public on Devnet. Don’t type a seed phrase, a secret key or personal details.</li>}
          <li><strong>Backups.</strong> {GAME.host} keeps daily copies of the server’s disk for {GAME.hostCopyDays} days. About once a week, and before updates, we also make a copy of our own, and delete it after about 28 days. So what we delete from the server can stay in a copy for longer. The copies hold no key for the scrambled values{GAME.chat && ' and no chats'}.</li>
        </ul>
        <p>To send transactions and read the network, our server uses {GAME.nodes}. {GAME.nodes} gets the transactions, but not your IP address.</p>
      </Prose>
    </Row>
  );
}
