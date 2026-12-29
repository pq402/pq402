import {
  agentFromKeypair,
  base58Encode,
  bytesToBase64,
  computeTransactionId,
  createFacilitator,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  EdgenetRpc,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  signDeliveryReceipt,
  withPq402Paywall,
  type FacilitatorRequest,
  type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";

export const ADDRESS = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
export const seed = (n: number) => new Uint8Array(32).fill(n);
export const trustedKey = bytesToBase64(deriveMlDsa65Keypair(seed(12)).publicKey);

const CONFIRMED: Awaited<ReturnType<EdgenetRpc["confirm"]>> = { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" };

/** In-memory chain, so nothing leaves this computer. */
export class FakeChain extends EdgenetRpc {
  readonly landed: string[] = [];
  confirmError: Error | null = null;
  private slot = 0;

  override async getHealth() {
    return "ok";
  }
  override async getVersion() {
    return { "solana-core": "5.0.0", "feature-set": 1 };
  }
  override async getSlot() {
    return 42;
  }
  override async getBalance() {
    return 1_000_000_000n;
  }
  override async getLatestBlockhash() {
    return { blockhash: base58Encode(seed((this.slot += 1))), lastValidBlockHeight: 1 };
  }
  override async getSignatureStatus() {
    return null;
  }
  override async requestAirdrop() {
    return "airdrop";
  }
  override async sendTransaction(wire: Uint8Array) {
    const id = computeTransactionId(wire);
    this.landed.push(id);
    return id;
  }
  override async confirm(id: string) {
    if (this.confirmError && id !== "airdrop") throw this.confirmError;
    return CONFIRMED;
  }
}

export interface Backend {
  handle(request: Request): Promise<Response>;
  chain: FakeChain;
  /** Method and address of each request received. */
  requests: string[];
  /** Lets a test change the seller's answer to a payment. */
  tamper: (response: Response) => Response | Promise<Response>;
  /** Lets a test change the facilitator's status. */
  status: (status: object) => object;
  /** Runs when a temporary wallet asks for test SOL. */
  onFaucet: () => void | Response | Promise<void | Response>;
  /** False for a facilitator older than 0.10.0. */
  recovers: boolean;
  body: string;
}

/** A seller and its facilitator, on any host. Paths under /api/v1 belong to the facilitator. */
export function makeBackend(network: typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM = NETWORK_EDGENET_PQ): Backend {
  const keypair = deriveMlDsa44Keypair(seed(11));
  const chain = new FakeChain();
  const facilitator = createFacilitator({
    keys: { ephemeral: false, mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(seed(12)) },
    rpc: chain,
    network,
    autoAirdrop: false,
  });
  const paywall = (priceLamports: number) => withPq402Paywall(() => new Response(backend.body), { priceLamports, facilitator });
  const cheap = paywall(1000);
  const expensive = paywall(10_000_001);

  const backend: Backend = {
    chain,
    requests: [],
    tamper: (response) => response,
    status: (status) => status,
    onFaucet: () => undefined,
    recovers: false,
    body: "the paid report",
    async handle(request) {
      const { pathname, origin } = new URL(request.url);
      backend.requests.push(`${request.method} ${origin}${pathname}`);
      if (pathname === "/api/v1/status") return Response.json(backend.status(await facilitator.getStatus()));
      if (pathname === "/api/v1/demo/faucet") {
        const refusal = await backend.onFaucet();
        if (refusal) return refusal;
        const { address } = (await request.json()) as { address: string };
        return Response.json(await facilitator.faucet(address));
      }
      if (pathname === "/api/v1/settle/recover" && backend.recovers) return Response.json(await facilitator.recoverReceipt((await request.json()) as FacilitatorRequest));
      if (pathname === "/secret") return new Response("internal secret");
      if (pathname === "/missing") return new Response("internal secret", { status: 404 });
      if (pathname === "/moved") return new Response("internal secret", { status: 302, headers: { location: "/report" } });
      if (pathname === "/expensive") return expensive(request);
      const paying = request.headers.has("payment-signature");
      return paying ? backend.tamper(await cheap(request)) : cheap(request);
    },
  };
  return backend;
}

export function makeReceipt(signer = 12, fields: Partial<SignedDeliveryReceipt["fields"]> = {}): SignedDeliveryReceipt {
  return signDeliveryReceipt(
    {
      mode: NETWORK_EDGENET_PQ,
      network: NETWORK_EDGENET_PQ,
      transaction: "ab".repeat(32),
      payer: ADDRESS,
      payTo: ADDRESS,
      amount: "1000",
      asset: "SOL",
      resource: "https://example.com/report",
      settledAt: "2026-12-24T00:00:00.000Z",
      ...fields,
    },
    deriveMlDsa65Keypair(seed(signer)),
  );
}
