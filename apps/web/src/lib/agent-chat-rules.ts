import type { Certificate, Endpoint, Session } from './agent-policy-rules';
import type { Bought } from './agent-policy-client';

/** The contract between the agent chat's server, its browser engine and its interface. No server code and no SDK import here. */
export const CHAT_PATH = '/api/v1/agent/chat';
export const CHAT_LIMITS = {
  /** Characters in one message from the visitor. */
  text: 400,
  /** Messages in one conversation. */
  messages: 8,
  /** Model calls for one message, so a loop always ends. */
  turns: 4,
  /** Paid calls the model may ask for at once. */
  calls: 3,
  /** Characters of one tool result, as JSON. */
  result: 6_000,
  ttlSeconds: 1_800,
} as const;

/** What the agent can buy. The price is fixed here, and the certificate decides whether it may pay it. */
export const TOOLS = {
  check_wallet: { endpoint: 'mainnet/quantum-audit', lamports: 2_000_000, label: 'Wallet audit', input: 'address' },
  read_solana: { endpoint: 'mainnet/snapshot', lamports: 1_000_000, label: 'Solana snapshot', input: null },
} as const satisfies Record<string, { endpoint: Endpoint; lamports: number; label: string; input: string | null }>;
export type ToolName = keyof typeof TOOLS;
export const isToolName = (value: unknown): value is ToolName => typeof value === 'string' && Object.hasOwn(TOOLS, value);

export type ChatCall = { id: string; name: ToolName; input: { address?: string } };
/** `unknown` is a payment that was sent and never confirmed. Nobody retries it, the model included. */
export type ChatResult = { id: string; status: 'paid' | 'refused' | 'failed' | 'unknown'; lamports: number; transaction?: string; data?: unknown; reason?: string; asset?: MainnetAsset; amount?: number };

export type ChatRequest = { conversation?: string; text: string; network?: PayNetwork; asset?: MainnetAsset } | { conversation: string; results: ChatResult[] };
export type ChatReply = { ok: true; conversation: string; text: string; calls: ChatCall[]; messagesLeft: number };
export type ChatErrorCode =
  | 'chat_unavailable' | 'chat_busy' | 'rate_limited' | 'daily_limit' | 'invalid_json' | 'invalid_request' | 'body_too_large'
  | 'conversation_not_found' | 'conversation_busy' | 'conversation_over' | 'model_refused' | 'service_unavailable';
export type ChatError = { ok: false; error: ChatErrorCode; message: string; retryAfterSeconds?: number };
/** GET. Without a model the page offers only the preset tasks, which pay in exactly the same way. */
export type ChatStatus = {
  available: boolean;
  /** Today's budget for the model is spent, so messages are refused until midnight UTC. The preset tasks still work. */
  usedUp: boolean;
};

/** Tasks that run without a model: the visitor picks one, and code makes the call and words the answer. */
export type Preset = { id: string; label: string; name: ToolName; input: { address?: string } };

/* ---- Mainnet: real money, one wallet approval for each payment. ---- */
/** mainnet: SOL or USDC from the visitor's own wallet. test: free test SOL and keys made in the tab. */
export type PayNetwork = 'mainnet' | 'test';
export type MainnetAsset = 'SOL' | 'USDC';
/** Paid over Bridge Mode with `extra.submit: "server"`. Prices in lamports and in millionths of a USDC, fixed here and on the server. */
export const MAINNET_TOOLS = {
  check_wallet: { path: '/api/v1/paid/mainnet/quantum-audit', price: { USDC: 20_000, SOL: 200_000 } },
  read_solana: { path: '/api/v1/paid/mainnet/solana-snapshot', price: { USDC: 10_000, SOL: 100_000 } },
} as const satisfies Record<ToolName, { path: string; price: Record<MainnetAsset, number> }>;
/** GET on any of these paths with `?status` says whether real payments can be taken now. Never offered when it can't tell. */
/** `assets` lists only what the receiving wallet can take now, SOL first. Empty when nothing is available. */
export type MainnetStatus = { available: boolean; assets?: MainnetAsset[] };
/** A connected wallet. `signTransaction` asks the visitor, and rejects when they decline. */
export type ConnectedWallet = { name: string; address: string; signTransaction(transaction: Uint8Array): Promise<Uint8Array> };
/**
 * authorizing: the ML-DSA-65 key made in the tab signs what the payment is for. approving: the wallet asks the visitor, and signs the
 * transfer with Ed25519. settling: sent, waiting until Mainnet finalizes it. receipt: checking PQ402's ML-DSA-65 receipt.
 */
export type MainnetStage = 'price' | 'authorizing' | 'approving' | 'settling' | 'receipt';

/* ---- What was signed, for the visitor to check. Real bytes from this run, base64. ---- */
/** budget: the owner signs the certificate, on the test network. payment: the agent signs the transaction, or on Mainnet the payment authorization. receipt: PQ402 signs the delivery. */
export type SignedStep = 'budget' | 'payment' | 'receipt';
export type Signed = {
  step: SignedStep; scheme: 'ML-DSA-44' | 'ML-DSA-65';
  /** Exactly the bytes that the signature covers, any domain prefix included. */
  message: string; publicKey: string; signature: string;
  /** Milliseconds this browser took to sign. Null when the server signed. */
  signMs: number | null;
};
/** Verified again in the browser. `flip` changes one byte of a copy of the message first, so a genuine signature must fail. */
export type CheckSigned = (signed: Signed, flip?: boolean) => Promise<{ valid: boolean; ms: number }>;

/* ---- The browser engine, in agent-chat-client.ts ---- */
export type Payment = {
  call: ChatCall; lamports: number;
  /** price: asking for the 402 terms. paying: signed, being checked and settled. */
  state: 'price' | 'paying' | 'settled' | 'refused' | 'failed' | 'unknown';
  bought?: Bought; reason?: string; ms?: number;
  /** Each signature as it is made: the budget first, then the payment, then the receipt. */
  signed?: Signed[];
  /** Absent means the test network and `lamports`. */
  network?: PayNetwork; asset?: MainnetAsset;
  /** In the asset's smallest unit, on Mainnet. */
  amount?: number;
  stage?: MainnetStage;
  /** The Mainnet transaction as soon as the wallet has signed it, so an open payment can be looked up. */
  transaction?: string;
};
export type Entry =
  | { id: string; kind: 'user'; text: string }
  /** `by` says who worded it. The page never shows a preset's answer as the model's. data: what a message bought, when the model couldn't answer. */
  | { id: string; kind: 'agent'; text: string; by: 'model' | 'preset' | 'data' }
  | { id: string; kind: 'payment'; payment: Payment }
  /** `free`: only a wallet was missing, so the same thing can run with test SOL. */
  | { id: string; kind: 'notice'; text: string; free?: boolean };
export type Budget = { cap: number; maxPerRequest: number };
export type ChatState = {
  /** Null until the server has answered. */
  chat: boolean | null;
  /** The model's budget for today is spent. Messages are refused until midnight UTC, and the preset tasks still work. */
  usedUp: boolean;
  /** The agent has bought something and the chat was too busy to answer. `getAnswer` asks again. Until then no message is sent. */
  unanswered: boolean;
  budget: Budget;
  /** What the server last reported for the certificate. Null before the first payment. */
  session: Session | null;
  certificate: Certificate | null;
  agentAddress: string | null;
  entries: Entry[];
  busy: 'signing' | 'funding' | 'thinking' | 'paying' | null;
  messagesLeft: number;
  /** What the agent pays with. `mainnet` once that is known to be available, unless the visitor chose first. */
  network: PayNetwork;
  /** Whether real payments can be taken. Null until the server has answered. */
  mainnet: boolean | null;
  wallet: ConnectedWallet | null;
  /** What Mainnet payments can be made in now, SOL first. Empty until the server has answered. */
  assets: MainnetAsset[];
  asset: MainnetAsset;
  /** The most one Mainnet payment may cost, in the asset's smallest unit. A conversation may spend `MAINNET_TOTAL` times as much. */
  limit: number;
};
export const MAINNET_TOTAL = 5;
export interface ChatEngine {
  getState(): ChatState;
  subscribe(listener: () => void): () => void;
  /** Asks the server whether a model and real payments are available, and brings back this tab's Mainnet payments whose result isn't known. */
  start(): void;
  /** Before a certificate is signed. A later change needs `reset`. */
  setBudget(budget: Budget): void;
  /** False when nothing was done with the message, because the chat is busy, so the visitor can send the same text again. */
  send(text: string): Promise<boolean>;
  /** Sends the results of what was bought once more. It never pays. */
  getAnswer(): Promise<void>;
  /** On the test network a `budget` is signed for this one payment, and the conversation keeps its own. */
  run(preset: Preset, budget?: Budget): Promise<void>;
  /** Runs what stopped for want of a wallet again, with test SOL. Resolves like `send`. */
  tryFree(): Promise<boolean>;
  /** New keys, a new certificate and an empty conversation. A Mainnet payment whose result isn't known stays, so it can be resumed. */
  reset(): void;
  /* The setters below do nothing while a run is in progress, except that another wallet, or none, stops a payment that hasn't been sent and is used once the run has ended. */
  /** Starts a new conversation. Mainnet only once it is known to be available. */
  setNetwork(network: PayNetwork): void;
  /** Another address than the one this conversation paid from starts a new conversation. */
  setWallet(wallet: ConnectedWallet | null): void;
  /** Ignored for an asset that isn't offered. Also puts the limit back to the lowest that covers every tool. Starts a new conversation if this one has begun. */
  setAsset(asset: MainnetAsset): void;
  setLimit(limit: number): void;
  /** Asks again about a Mainnet payment in state `unknown`, by the id of its entry. It sends the same payment, which can land only once, and never opens the wallet. */
  resume(paymentId: string): Promise<void>;
}
