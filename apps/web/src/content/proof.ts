import * as sdk from '@pq402xyz/sdk';
import saved from '../../public/proof/payment.json';
import type { Signed } from '@/lib/agent-chat-rules';
import { formatSol } from '@/lib/paid-endpoints';
import { paymentSigned, receiptSigned } from '@/lib/quantum-proof';

/** The payment on /proof, exactly as the file that visitors download has it. Server only: the file is 57 KB. */
type Exchange = { at: string; url: string; status: number; /** As it arrived. */ body: string };
export type ProofRecord = {
  about: string;
  network: { id: string; genesisHash: string; createdAt: string; ttl: string; source: string };
  transaction: { id: string; slot: number; blockTime: number; /** Base64 of the whole signed transaction. */ wire: string };
  signatures: { role: string; scheme: string; address?: string; publicKey: string; signature: string }[];
  terms: Exchange & { method: string };
  answer: Exchange & { method: string };
  rpc: (Exchange & { request: { jsonrpc: string; id: number; method: string; params: unknown[] } })[];
};
export const record: ProofRecord = saved;

export const FILE = '/proof/payment.json';
export const SCRIPT = '/proof/check.mjs';
/** For an empty folder. A test keeps the version at one that npm has. */
export const COMMAND = `npm init -y
npm install @pq402xyz/sdk@0.10.1
curl -O https://pq402.com${FILE} -O https://pq402.com${SCRIPT}
node check.mjs`;

const required = JSON.parse(record.terms.body) as sdk.PaymentRequired;
const terms = required.accepts[0]!;
const { receipt } = JSON.parse(record.answer.body) as { receipt: sdk.SignedDeliveryReceipt };
const answered = (method: string) => record.rpc.find(({ request }) => request.method === method)!;
const fee = (JSON.parse(answered('getTransaction').body) as { result: { meta: { fee: number } } }).result.meta.fee;
const [buyer, feePayer] = record.signatures;

const day = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const clock = (date: Date) => `${date.toISOString().slice(11, 19)} UTC`;
const settled = new Date(record.transaction.blockTime * 1000);
const finalized = new Date(answered('getSignatureStatuses').at);

export const facts = {
  day: day(settled),
  time: clock(settled),
  finalizedBy: clock(finalized),
  resource: { name: required.resource.description, url: required.resource.url },
  amount: formatSol(terms.amount),
  fee: formatSol(String(fee)),
  buyer: buyer!.address!,
  payTo: terms.payTo,
  transaction: record.transaction.id,
  slot: record.transaction.slot.toLocaleString('en-US'),
};

const wire = sdk.base64ToBytes(record.transaction.wire);
const fromTransaction = (publicKey: string): Signed => ({ ...paymentSigned(sdk, wire, sdk.base64ToBytes(publicKey), 0), signMs: null });
/** What the page draws and checks one by one, in the order they were made. */
export const signatures: { title: string; who: string; signed: Signed }[] = [
  { title: 'Payment', who: 'signed by the buyer', signed: fromTransaction(buyer!.publicKey) },
  { title: 'Payment', who: 'signed by PQ402 as fee payer', signed: fromTransaction(feePayer!.publicKey) },
  { title: 'Receipt', who: 'signed by PQ402', signed: receiptSigned(sdk, receipt) },
];
