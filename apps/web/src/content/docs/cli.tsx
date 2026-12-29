import { Block, Card, Cards, Field, Fields, H2, H3, Note, Table } from '@/components/docs/kit';

const run = (code: string) => <Block title="Terminal" lang="bash" code={code} />;
const output = (code: string, title = 'Output') => <Block title={title} lang="text" code={code} />;
const json = (code: string) => <Block title="JSON output" lang="json" code={code} />;
const exits = (command: string, rows: [string, string][]) => <Table label={`Exit codes of pq402 ${command}`} head={['Exit code', 'When']} rows={rows.map(([code, when]) => [<code key="c">{code}</code>, when])} />;

export default <>
  <p>The <code>pq402</code> command makes payments, checks receipts, runs a local simulator and scans code. It comes with <code>@pq402xyz/sdk</code> and needs Node.js 20.19 or later. This page describes version 0.11.1.</p>
  {run(`# Run it without installing anything
npx @pq402xyz/sdk pay https://pq402.com/api/v1/demo/protected

# Or add it to a project and use the short name
npm install @pq402xyz/sdk
npx pq402 --help`)}
  <p>Payments from the command line settle in the local simulator, or on Solana’s temporary test network while it runs. Money has no value in either. The command never makes a Mainnet payment. PQ402 is in beta and not independently audited.</p>

  <H2 id="commands">Commands</H2>
  <Table label="Commands" head={['Command', 'What it does', 'Uses the network']} rows={[
    [<a key="a" href="#keygen"><code>keygen</code></a>, 'Creates an ML-DSA-44 wallet for the test network', 'No'],
    [<a key="a" href="#pay"><code>pay</code></a>, 'Requests a URL and pays for it if it asks', 'The URL, the facilitator and the test network'],
    [<a key="a" href="#verify"><code>verify</code></a>, 'Checks a receipt', 'No'],
    [<a key="a" href="#dev"><code>dev</code></a>, 'Runs a local simulator', 'No. Listens on this computer only'],
    [<a key="a" href="#status"><code>status</code></a>, 'Shows whether the facilitator is up', 'The facilitator'],
    [<a key="a" href="#check"><code>check</code></a>, 'Shows whether a Mainnet address exposes its Ed25519 key', 'pq402.com'],
    [<a key="a" href="#audit"><code>audit</code></a>, 'Grades up to 25 Mainnet addresses', 'pq402.com'],
    [<a key="a" href="#scan"><code>scan</code></a>, 'Looks for code that Solana 3.0 will break', 'No'],
  ]} />

  <H2 id="global-options">Global options</H2>
  <Fields>
    <Field name="--help, -h">Shows the list of commands. After a command, as in <code>pq402 pay --help</code>, it shows the help of that command.</Field>
    <Field name="--version">Prints the version, such as <code>0.11.1</code>.</Field>
    <Field name="--json">Prints one JSON object to standard output. <code>keygen</code>, <code>pay</code>, <code>verify</code>, <code>status</code>, <code>check</code> and <code>audit</code> have it. <code>scan</code> uses <code>--format json</code>, and <code>dev</code> has no JSON output.</Field>
    <Field name="--api <url>">The API to call. <code>pay</code>, <code>status</code>, <code>check</code> and <code>audit</code> have it. It must use HTTPS, except on localhost.</Field>
  </Fields>
  <p>An unknown option is an error, so a typing mistake can’t switch a check off. Errors go to standard error and start with the command’s name, such as <code>pq402 pay:</code>. Control characters and invisible characters in text from a server or a scanned file are replaced or escaped before they reach your terminal.</p>

  <H2 id="exit-codes">Exit codes</H2>
  {exits('commands', [
    ['0', 'Success'],
    ['1', 'The check failed, a score is under its limit, or a server gave an error or no answer'],
    ['2', 'Wrong usage, or a file or input that can’t be used'],
    ['3', 'Valid receipt signature, but an unknown signer. Only from verify'],
    ['4', 'Not paid: refused or failed before the payment was sent. Only from pay'],
    ['5', 'Payment sent, but not proven or not followed by a good answer. Only from pay'],
  ])}
  <p>Running <code>pq402</code> with no command prints the help and exits with 2.</p>

  <H2 id="keygen">keygen</H2>
  <p>Creates an ML-DSA-44 wallet and saves it to a file that only you can read. The wallet works on the test network and in the simulator.</p>
  {run('pq402 keygen [--out <file>] [--json]')}
  <Fields title="Options">
    <Field name="--out <file>" type="default: ./pq402-key.json">Where to save the wallet. An existing file is never overwritten.</Field>
    <Field name="--json">Prints the address, the public key in base64 and the file name as JSON. The seed is never printed.</Field>
  </Fields>
  {output(`address   Bawqob5Ggg1VRtMyV2jur9gziddXQGXT2BDsrStpjUZ3
saved to  ./pq402-key.json
Keep this file private. It works on Solana Edgenet and in pq402 dev, not on Mainnet.`)}
  {json(`{
  "address": "Bawqob5Ggg1VRtMyV2jur9gziddXQGXT2BDsrStpjUZ3",
  "publicKey": "9LycVVed8UIVYGP9BTcpoMch…",
  "file": "./pq402-key.json"
}`)}
  <p>The file holds <code>scheme</code>, <code>address</code> and <code>seed</code>. To pay with it, first add test SOL to the address:</p>
  {run(`curl https://pq402.com/api/v1/demo/faucet \\
  -H 'content-type: application/json' -d '{"address":"YOUR_ADDRESS"}'`)}
  <p>For simulated SOL, use <code>http://localhost:4020/api/v1/demo/faucet</code> instead.</p>
  <Note kind="warning" title="The seed is not encrypted"><p>Anyone who has the file can spend from the wallet. Keep it out of version control. Don’t send Mainnet funds to this address: an ML-DSA-44 address can’t spend them there.</p></Note>
  {exits('keygen', [['0', 'The wallet was saved'], ['2', 'The file already exists or can’t be written, or an option is wrong']])}

  <H2 id="pay">pay</H2>
  <p>Requests a URL. If the server answers HTTP 402, the command signs one payment with ML-DSA-44, sends it and checks the receipt. A URL that asks for no payment is fetched as usual.</p>
  <p>For a <a href="/docs/checkout">PQ402 checkout</a>, give its API address, such as <code>https://pq402.com/api/v1/pay/pl_…</code>. Given its page, the command names that address and pays nothing. It also pays nothing if the checkout needs buyer details, unlocks content, sells agent credits or takes real money. Pay those on their page, or with <a href="/docs/sdk#pay-checkout"><code>payCheckout</code></a>.</p>
  {run('pq402 pay <url> [options]')}
  <Fields title="Options">
    <Field name="--max-lamports <n>" type="default: 10000000">The most to pay, as a whole number of lamports. The default is 0.01 SOL. A higher price is refused before anything is signed.</Field>
    <Field name="--key <file>">Pays from a wallet made by <code>pq402 keygen</code>. Without it, a temporary wallet is funded with free SOL and then forgotten.</Field>
    <Field name="--receipt <file>">Saves the receipt as JSON. It never overwrites a file, and the path is checked before you pay. If saving fails anyway, the receipt goes to standard error or, with <code>--json</code>, is in the output.</Field>
    <Field name="-X, --method <method>" type="default: GET">The HTTP method. A payment travels in the request body, so a paid <code>GET</code> is sent as <code>POST</code>.</Field>
    <Field name="-H, --header <header>">Adds a request header, written <code>{'\'Name: value\''}</code>. You can repeat it.</Field>
    <Field name="--json">Prints one JSON object with the body, the payment and the receipt. If the body isn’t UTF-8 text, it is in <code>bodyBase64</code> and <code>body</code> is <code>null</code>.</Field>
    <Field name="--api <url>" type="default: https://pq402.com/api/v1">The seller’s facilitator. Its key has to sign the receipt. When a server on localhost asks for simulated SOL, the default is <code>/api/v1</code> on that same server.</Field>
  </Fields>
  <p>This is a payment to the sample endpoint of <a href="#dev">pq402 dev</a>:</p>
  {run('pq402 pay http://localhost:4020/protected --receipt receipt.json')}
  {output(`No --key given. Funding a temporary wallet with simulated SOL: EGsEZQLDAN8ffJoBr2ySC2e5iip2W4UHRLytx1B7Ugpm
paying       1000 lamports of simulated SOL to Fi5DEZ7PaHfP5i77No5D46EQP2cQdZhJgtk2vuGj72LP
transaction  3bf54469945a6de67f91d47354ec7d5cf52117f47f5098c757fe5b1750de3c74
response  HTTP 200
receipt   valid, signed by the local simulator for this payment
note      simulated: no real network, SOL or value`, 'Standard error')}
  {output('{"ok":true,"resource":"pq402-local-demo","simulated":true,"message":"Simulated payment accepted by pq402 dev. No real network, SOL or value was involved.","transaction":"3bf54469945a6de67f91d47354ec7d5cf52117f47f5098c757fe5b1750de3c74","network":"local-sim"}', 'Standard output')}
  <p>Only the response body goes to standard output, so you can pipe it. With <code>--json</code>, the body is a string in <code>body</code>:</p>
  {json(`{
  "url": "http://localhost:4020/protected",
  "status": 200,
  "payment": {
    "transaction": "bbae85eddb804efe…",
    "payer": "5YQPbprHhB6TfM1f…",
    "payTo": "Fi5DEZ7PaHfP5i77…",
    "amount": "1000",
    "network": "local-sim"
  },
  "receiptValid": true,
  "recovered": false,
  "receipt": {
    "fields": { "transaction": "bbae85eddb804efe…", "amount": "1000", … },
    "signature": "xAnlgYcGjHYq7THG…",
    "publicKey": "bHKzH2nyG3duY/7o…",
    "hash": "980411f83b16963f…"
  },
  "body": "{\\"ok\\":true,…}"
}`)}
  <p>A split payment also has <code>payment.splits</code>. If the server asked for no payment, <code>payment</code> is <code>null</code>, and there is no <code>receiptValid</code>, <code>recovered</code> or <code>receipt</code>. <code>recovered</code> is <code>true</code> if the receipt came from the facilitator because the server’s answer didn’t have it. If the server didn’t answer the payment, <code>status</code> and <code>body</code> are <code>null</code>. If a refusal or another answer without a 2xx status doesn’t end within two minutes, only <code>body</code> is <code>null</code>. An answer with a 2xx status has no time limit once you paid. The terms of a 402 have 30 seconds to finish, and then nothing is paid. With <code>--json</code>, a URL that asks for no payment has two minutes, and a body can have at most 256 MB, or less if JSON has to escape much of it. If you paid for a longer one, <code>body</code> is <code>null</code>, the exit code is 5 and the output still has the receipt.</p>
  {exits('pay', [
    ['0', 'The URL needed no payment and answered with a status under 400, or it was paid, the receipt is valid and the answer is good'],
    ['1', 'The first request got no answer, or an error other than 402. No payment was asked for'],
    ['2', 'Wrong usage, a wallet file that can’t be used, or a receipt path that already exists or can’t be used'],
    ['4', 'Not paid. The price is over the limit, the terms aren’t supported, it is a checkout that this command can’t pay as asked, or something failed before the payment was sent'],
    ['5', 'The payment was sent, but the receipt doesn’t prove it, the server refused it, or the request failed afterwards'],
  ])}
  <Note kind="warning" title="Don’t pay again after exit code 5"><p>A payment is never retried. With exit code 5, it was sent and may have gone through. If the receipt is missing, the command asks the facilitator for it once. It saves the receipt to your <code>--receipt</code> file, or prints it to standard error, or with <code>--json</code> in the output. The message names the transaction: look it up before you pay again. That holds even if the seller’s answer says <code>charged: false</code>, because only the seller says so. After <code>settlement_failed</code> it also names common causes, because the seller’s answer doesn’t have the exact one.</p></Note>

  <H2 id="verify">verify</H2>
  <p>Checks a receipt’s ML-DSA-65 signature, who signed it, and what you require of the payment. It works offline.</p>
  {run('pq402 verify <receipt> [options]')}
  <p><code>{'<receipt>'}</code> is a file, the receipt itself, or <code>-</code> to read standard input. It can be JSON or the base64 value of the <code>X-PQ402-RECEIPT</code> header. If a PQ402 Pay receipt comes with its order, every line of the order is checked too.</p>
  <Fields title="Options">
    <Field name="--key <key>">Trusts this key instead of pq402.com’s: base64, or a file with base64. A facilitator publishes it as <code>receiptPublicKey</code> in <code>/status</code>.</Field>
    <Field name="--json">Prints the result as JSON.</Field>
    <Field name="--offline">Accepted for clarity. The command never uses the network.</Field>
  </Fields>
  <Fields title="Requirements">
    <Field name="--pay-to <address>">This address was paid. With a split payment, the amounts below then count only its share.</Field>
    <Field name="--min-amount <n>">At least this much, in the asset’s smallest unit.</Field>
    <Field name="--amount <n>">Exactly this much, in the asset’s smallest unit.</Field>
    <Field name="--asset <name>"><code>SOL</code> or <code>USDC</code>.</Field>
    <Field name="--network <name>"><code>solana-edgenet-pq</code> or <code>solana-mainnet-bridge</code>.</Field>
    <Field name="--resource <url>">Paid for exactly this URL.</Field>
    <Field name="--order <digest>">Paid for the order with this digest, as 64 lowercase hex characters. Needs <code>--pay-to</code>, and <code>--min-amount</code> or <code>--amount</code>.</Field>
    <Field name="--checkout <id>">Paid for this checkout. Needs <code>--pay-to</code>, an amount, and the order in the input.</Field>
    <Field name="--max-age <seconds>">Settled at most this long ago. Must be above zero.</Field>
  </Fields>
  <p>Without requirements, only the signature and the signer are checked. An empty value, such as an unset shell variable, is an error.</p>
  {run(`pq402 verify receipt.json --pay-to YOUR_SOLANA_ADDRESS --min-amount 1000

# From the header of an answer
echo "$RECEIPT_HEADER" | pq402 verify - --json`)}
  {output(`Valid receipt from the trusted facilitator
transaction  d28d55309d2baeb6…
network      solana-edgenet-pq
payer        PAYER_ADDRESS
paid to      YOUR_SOLANA_ADDRESS
price        1000 lamports
resource     https://pq402.com/api/v1/demo/protected
settled at   2026-12-26T19:00:02.030Z
signer key   f127eaf78b1c22abe815c11d4280ad2aea633c1f628990488edae0f69f766ec5`)}
  {json(`{
  "valid": true,
  "trustedSigner": true,
  "signer": "f127eaf78b1c22abe815c11d4280ad2aea633c1f628990488edae0f69f766ec5",
  "fields": {
    "mode": "solana-edgenet-pq",
    "network": "solana-edgenet-pq",
    "transaction": "d28d55309d2baeb6…",
    "payer": "PAYER_ADDRESS",
    "payTo": "YOUR_SOLANA_ADDRESS",
    "amount": "1000",
    "asset": "SOL",
    "resource": "https://pq402.com/api/v1/demo/protected",
    "settledAt": "2026-12-26T19:00:02.030Z"
  }
}`)}
  <p>A refused receipt has <code>valid: false</code> and a <code>reason</code>, such as <code>insufficient_amount</code>. A receipt that names an optional review by <code>@qavvi/capsules</code> also has <code>qavvi</code>. The command checks that the verdict fits the payment. It doesn’t check Qavvi’s own signature.</p>
  {exits('verify', [
    ['0', 'Valid, signed by the trusted key, and everything you required matches'],
    ['1', 'Invalid, or something you required doesn’t match'],
    ['2', 'Wrong usage, or a receipt that can’t be read'],
    ['3', 'Valid signature, but the signer is unknown'],
  ])}
  <Note kind="warning" title="What a receipt doesn’t prove"><p>A receipt shows that the facilitator saw the payment confirmed. It doesn’t show that the seller delivered anything. Receipts are public, so a valid one doesn’t show that whoever sent it is the payer. A receipt from the simulator says <code>local-sim</code> and proves no real payment. For Mainnet receipts: Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p></Note>

  <H2 id="dev">dev</H2>
  <p>Runs a PQ402 facilitator and a simulated chain on your computer, so you can build and test payments offline. See <a href="/docs/local">Local simulator</a> for how to connect your own server.</p>
  {run('pq402 dev [--port <n>]')}
  <Fields title="Options">
    <Field name="--port <n>" type="default: 4020">The port on localhost, from 0 to 65535. <code>0</code> picks a free one.</Field>
  </Fields>
  {output(`PQ402 local simulator: no real network, SOL or value.

sample       http://localhost:4020/protected
facilitator  http://localhost:4020/api/v1
rpc          http://localhost:4020/rpc

Pay for the sample from another terminal:
  npx @pq402xyz/sdk pay http://localhost:4020/protected

Press Ctrl+C to stop.
settled 1000 lamports of simulated SOL, transaction 3bf54469945a6de67f91d47354ec7d5cf52117f47f5098c757fe5b1750de3c74`)}
  <Table label="Paths of the simulator" head={['Path', 'What it is']} rows={[
    [<code key="c">/protected</code>, 'A sample resource that costs 1,000 lamports of simulated SOL'],
    [<code key="c">/api/v1</code>, 'The facilitator: /status, /supported, /verify and /settle'],
    [<code key="c">/api/v1/demo/faucet</code>, 'Free simulated SOL'],
    [<code key="c">/api/v1/demo/protected</code>, 'The same sample, with the receipt in the body too'],
    [<code key="c">/rpc</code>, 'The chain’s JSON-RPC, with the methods PQ402 uses'],
  ]} />
  <p>To pay your own server, name the simulator:</p>
  {run('pq402 pay http://localhost:3000/report --api http://localhost:4020/api/v1')}
  <p>Signatures, transaction IDs, fees, replay protection and receipts are real code. The network, the SOL and the payments are simulated. There is no consensus, rent, compute limit or other program, and payments confirm at once. Everything is in memory and is forgotten when the simulator stops, and each start makes new facilitator keys.</p>
  {exits('dev', [['0', 'Stopped with Ctrl+C or a termination signal'], ['2', 'The port is in use, or isn’t a number from 0 to 65535']])}

  <H2 id="status">status</H2>
  <p>Shows the live state of the facilitator, which settles payments on the test network and signs their receipts.</p>
  {run('pq402 status [--json] [--api <url>]')}
  <Fields title="Options">
    <Field name="--json">Prints the facilitator’s full answer. The fields are those of <a href="/docs/api/facilitator"><code>GET /status</code></a>.</Field>
    <Field name="--api <url>" type="default: https://pq402.com/api/v1">Asks another facilitator, such as the simulator at <code>http://localhost:4020/api/v1</code>.</Field>
  </Fields>
  {output(`facilitator   healthy (https://pq402.com/api/v1, HTTP 200)
network       Solana edgenet, slot 2095029, version 5.0.0-alpha.2
fee payer     DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV
balance       9.041638 test SOL
replay store  redis, ready
receipt key   f127eaf78b1c22abe815c11d4280ad2aea633c1f628990488edae0f69f766ec5 (built into this CLI)`)}
  <p>“Built into this CLI” means that the live key is the one that <code>pq402 verify</code> trusts by default.</p>
  {exits('status', [['0', 'The facilitator can settle payments'], ['1', 'It can’t, its replay store isn’t ready, or it doesn’t answer'], ['2', 'Wrong usage']])}

  <H2 id="check">check</H2>
  <p>Shows whether a Solana Mainnet address exposes an Ed25519 public key. An ordinary Solana address is its public key, so a wallet counts as exposed whether or not it has ever signed.</p>
  {run('pq402 check <mainnet-address> [--json] [--api <url>]')}
  <Fields title="Options">
    <Field name="--json">Prints the full answer as JSON.</Field>
    <Field name="--api <url>" type="default: https://pq402.com/api/v1">Uses another PQ402 API.</Field>
  </Fields>
  <p>An example for a wallet with 2 SOL:</p>
  {output(`Public key exposed
This address is an Ed25519 public key. A large enough quantum computer could
work out its secret key. None is publicly known to exist.

address       YOUR_MAINNET_ADDRESS
account       wallet
balance       2 SOL
transactions  42
has signed    yes
backup keys   Solana's registry isn't open yet`)}
  {json(`{
  "address": "YOUR_MAINNET_ADDRESS",
  "verdict": "exposed",
  "chain": {
    "lamports": 2000000000,
    "kind": "wallet",
    "history": {
      "transactions": 42,
      "capped": false,
      "signed": true,
      "read": 5,
      "oldestAt": "2025-08-02T18:55:09.000Z",
      "newestAt": "2026-11-09T09:48:01.000Z"
    }
  },
  "backupKey": "not_open",
  "checkedAt": "2026-12-27T12:00:00.000Z"
}`)}
  <Table label="Verdicts" head={['Verdict', 'Meaning']} rows={[
    [<code key="c">exposed</code>, 'The address is an Ed25519 public key that Mainnet has a record of'],
    [<code key="c">unused</code>, 'Mainnet has no record of it. Its first transaction, sent or received, will publish the key'],
    [<code key="c">no_key</code>, 'It isn’t an Ed25519 public key. A program controls it, and the wallets behind it may still be exposed'],
    [<code key="c">not_wallet</code>, 'It isn’t an ordinary wallet. Check the wallet that controls it instead'],
    [<code key="c">unconfirmed</code>, 'It is an Ed25519 public key, but Mainnet’s record couldn’t be read. Try again later'],
  ]} />
  <p><code>backupKey</code> says whether the wallet has recorded post-quantum backup keys in Solana’s key registry: <code>registered</code>, <code>none</code>, <code>unread</code>, or <code>not_open</code> while the registry isn’t on Mainnet. It is <code>null</code> for an address that isn’t an ordinary wallet. Registered keys don’t protect a wallet’s funds today.</p>
  <p>The address is sent to pq402.com, or to <code>--api</code>, which reads its public record from a Mainnet server. Text that isn’t a Solana address is refused before anything is sent. Never paste a seed phrase or secret key.</p>
  {exits('check', [['0', 'Any clear answer, exposed or not'], ['1', 'Mainnet couldn’t be read, the API gave an error, or there were too many checks'], ['2', 'No address, more than one, or something that isn’t a Solana address']])}

  <H2 id="audit">audit</H2>
  <p>Grades up to 25 Mainnet addresses from A to F, by whether each one’s Ed25519 public key is public and how much SOL that key holds. It isn’t a security audit. Use it in scripts and CI.</p>
  {run('pq402 audit <mainnet-address...> [--json] [--api <url>]')}
  <Fields title="Options">
    <Field name="--json">Prints the full answer of the API: <code>results</code>, <code>totals</code>, <code>duplicates</code>, <code>checkedAt</code>, <code>source</code> and <code>rubric</code>.</Field>
    <Field name="--api <url>" type="default: https://pq402.com/api/v1">Uses another PQ402 API.</Field>
  </Fields>
  <p>An example with two addresses:</p>
  {output(`ADDRESS         GRADE  VERDICT             SOL
FIRST_ADDRESS   D      Public key exposed    2
SECOND_ADDRESS  A      Not on-chain yet      0

addresses     2
grades        A 1, D 1
exposed keys  1
exposed SOL   2
checked       2026-12-27T12:00:00.000Z`)}
  <p>One entry of <code>results</code>, for an account that isn’t graded:</p>
  {json(`{
  "address": "So11111111111111111111111111111111111111112",
  "verdict": "not_wallet",
  "grade": null,
  "reasons": [
    { "term": "Account", "detail": "A token mint." },
    { "term": "SOL held", "detail": "1,949.957918343 SOL" },
    { "term": "Result", "detail": "Not graded. This address is a token mint. The score covers ordinary wallets." }
  ],
  "lamports": 1949957918343,
  "kind": "token mint"
}`)}
  <p>Repeated addresses count once. The grades are explained at <a href="/check">pq402.com/check</a>. The addresses are sent to pq402.com, or to <code>--api</code>, under the same rules as for <a href="#check"><code>check</code></a>.</p>
  {exits('audit', [['0', 'Every address was read, whatever the grades'], ['1', 'An address couldn’t be read, the API gave an error, or there were too many checks'], ['2', 'No address, more than 25, or an argument that isn’t a Solana address. Nothing was sent']])}

  <H2 id="scan">scan</H2>
  <p>Reads TypeScript, JavaScript and Rust code for things that don’t work with Solana’s larger transactions, TransactionV2 or ML-DSA-44 wallets. Each finding has a file, a line and what to do. These are static heuristic checks. The command works offline and never runs the code.</p>
  {run('pq402 scan [path] [--format text|markdown|json] [--output <file>] [--fail-under <score>]')}
  <Fields title="Options">
    <Field name="path" type="default: the current directory">A directory or a file.</Field>
    <Field name="--format <name>" type="default: text"><code>text</code>, <code>markdown</code> or <code>json</code>.</Field>
    <Field name="--output <file>">Writes the report to a file instead of standard output. An existing file is replaced.</Field>
    <Field name="--fail-under <score>">A whole number from 0 to 100. Exits with 1 if the score is lower, if the scan is incomplete, or if there is no Solana code.</Field>
  </Fields>
  {output(`Solana 3.0 readiness: 80 of 100
2 files scanned. Findings: 0 high, 2 medium, 0 low, 0 for information.
1 matter on Mainnet now, and 1 once Mainnet activates larger transactions or TransactionV2.

MEDIUM  Transaction size capped at 1,232 bytes  [legacy-size-limit]  Matters now
  Why: 1,232 bytes is the limit of legacy and version 0 transactions only. …
  Do:  Choose the limit by version: 1,232 for legacy and version 0, 4,096 for versions 1 and 2, …
  See: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md
    pay.ts:2  1232
…`)}
  {json(`{
  "format": 1,
  "notice": "The score only measures findings by these rules. …",
  "score": 80,
  "complete": true,
  "scanned": 2,
  "skipped": { "large": 0, "bundled": 0, "unreadable": 0 },
  "counts": { "high": 0, "medium": 2, "low": 0, "info": 0 },
  "when": { "now": 1, "activation": 1 },
  "inTests": 0,
  "suppressed": 0,
  "unknownRules": 0,
  "findings": [
    { "rule": "legacy-size-limit", "severity": "medium", "when": "now", "file": "pay.ts", "line": 2, "found": "1232", "inTest": false },
    …
  ],
  "rules": { "legacy-size-limit": { "title": "Transaction size capped at 1,232 bytes", … }, … }
}`)}
  <H3 id="scan-rules">Rules</H3>
  <Table label="Scan rules" head={['Rule', 'Finds', 'Severity', 'Matters']} rows={([
    ['rpc-block-version-0', 'Block reads stop at transaction version 0', 'high', 'now'],
    ['rpc-version-0', 'Transaction reads stop at version 0', 'medium', 'now'],
    ['rpc-version-1', 'Reads stop at transaction version 1', 'medium', 'after activation'],
    ['legacy-size-limit', 'Transaction size capped at 1,232 bytes', 'medium', 'now'],
    ['v1-size-limit', 'Transaction size capped at 4,096 bytes', 'low', 'after activation'],
    ['version-byte', 'Parser compares with version byte 0x81 only', 'medium', 'after activation'],
    ['signature-length', 'Signature assumed to be 64 bytes', 'medium', 'after activation'],
    ['first-signature-id', 'First signature used as the transaction ID', 'medium', 'after activation'],
    ['curve-check', 'On-curve check may decide who can sign', 'medium', 'after activation'],
    ['ata-owner-curve', 'Token account lookup refuses off-curve owners', 'medium', 'after activation'],
    ['ed25519-verify', 'Signature checked with Ed25519 only', 'medium', 'after activation'],
    ['ed25519-program', 'Relies on the Ed25519 signature program', 'medium', 'after activation'],
    ['wallet-versions', 'Wallet doesn’t list transaction version 2', 'low', 'after activation'],
    ['x402-svm', '@x402/svm has no version 2 or ML-DSA-44', 'medium', 'after activation'],
    ['ed25519-signing', 'Makes or loads Ed25519 keys', 'info', 'after activation'],
  ] as const).map(([rule, finds, severity, when]) => [<code key="c">{rule}</code>, finds, severity, when])} />
  <p>To hide a finding, write a comment with its rule at the end of the line, or alone on the line above:</p>
  <Block title="pay.ts" code={'const MAX_LEGACY_BYTES = 1232; // pq402-scan-ignore legacy-size-limit'} />
  <H3 id="scan-score">Score and limits</H3>
  <p>The score starts at 100. Each rule takes off points for the files it finds something in, up to a limit: 20 for the first file and 5 for each further one, at most 40, if the severity is high. For medium it is 10, 2 and at most 20, and for low 4, 1 and at most 8. Findings for information and findings in tests take nothing off.</p>
  <p>The scan skips directories whose name starts with a dot, <code>node_modules</code>, <code>target</code>, <code>dist</code>, <code>build</code>, <code>out</code>, <code>coverage</code> and <code>vendor</code>. It also skips type declarations, minified and bundled files, and what the common patterns of <code>.gitignore</code> name. It doesn’t follow symbolic links. A file over 5 MB, a file that can’t be read, or more than 20,000 files makes the scan incomplete. So does a project with more than 200,000 files and folders in all, or more than 64 levels of folders.</p>
  <Note title="What the score means"><p>The score only measures findings by these rules. It isn’t an audit, and 100 doesn’t prove that a project is ready. Solana Mainnet doesn’t run TransactionV2 yet, and its rules can still change.</p></Note>
  {exits('scan', [['0', 'The scan is done, whatever the score, unless --fail-under says otherwise'], ['1', 'The score is under --fail-under, the scan is incomplete, or there is no Solana code. Only with --fail-under'], ['2', 'Wrong usage, or nothing to read']])}

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/local" title="Local simulator">Connect your own server to pq402 dev.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check a receipt in TypeScript or Rust.</Card>
    <Card href="/docs/sdk" title="SDK reference">Do the same from your own code.</Card>
    <Card href="/docs/mcp" title="MCP server">Give the same tools to a model.</Card>
  </Cards>
</>;
