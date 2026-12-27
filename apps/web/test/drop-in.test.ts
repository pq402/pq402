import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import * as sdk from '@pq402xyz/sdk';
import * as expressAdapter from '@pq402xyz/sdk/express';
import * as honoAdapter from '@pq402xyz/sdk/hono';
import * as nextAdapter from '@pq402xyz/sdk/next';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as snippets from '../src/content/drop-in';
import { receiptKey, stubFacilitator, StubEdgenet } from './stub-edgenet';

const root = resolve(import.meta.dirname, '../../..');
const example = (name: string) => createRequire(resolve(root, `examples/${name}/package.json`));
const files = {
  next: snippets.dropInNext,
  hono: `${snippets.honoApp}\n${snippets.dropInHono}\nexport { app };`,
  express: `${snippets.expressApp}\n${snippets.dropInExpress}\nexport { app };`,
};

/** Compiles each file inside the example that has its framework's types, against the built package. */
function problems(code: Record<keyof typeof files, string>): string[] {
  const dirs = { next: 'nextjs-402-route', hono: 'hono-paywall', express: 'express-paywall' };
  return (Object.keys(code) as (keyof typeof files)[]).flatMap((name) => {
    const dir = mkdtempSync(resolve(root, 'examples', dirs[name], '.drop-in-'));
    try {
      const path = resolve(dir, 'route.ts');
      writeFileSync(path, code[name]);
      const program = ts.createProgram([path], {
        strict: true, noEmit: true, skipLibCheck: true, esModuleInterop: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [],
      });
      return ts.getPreEmitDiagnostics(program).map(({ messageText }) => `${name}: ${ts.flattenDiagnosticMessageText(messageText, '\n')}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

const fill = (n: number) => new Uint8Array(32).fill(n);
const seller = sdk.mainnetWalletFromSecretKey(fill(5)).address;
const agent = sdk.agentFromKeypair(sdk.deriveMlDsa44Keypair(fill(2)));
const realFetch = globalThis.fetch;

/** Runs a file. The hosted facilitator's key can't sign here, so the stand-in's own key is the one that is expected. */
function run(code: string): Record<string, unknown> {
  const own = <Options extends object>(options: Options) => ({ ...options, receiptKey: sdk.bytesToBase64(receiptKey.publicKey) });
  const modules: Record<string, unknown> = {
    '@pq402xyz/sdk/next': { withPQ402: (options: nextAdapter.PQ402Options, handler: () => Response) => nextAdapter.withPQ402(own(options), handler) },
    '@pq402xyz/sdk/hono': { pq402Middleware: (options: honoAdapter.PQ402Options) => honoAdapter.pq402Middleware(own(options)) },
    '@pq402xyz/sdk/express': { pq402Middleware: (options: expressAdapter.PQ402Options) => expressAdapter.pq402Middleware(own(options)) },
    get hono() { return example('hono-paywall')('hono'); },
    get express() { return example('express-paywall')('express'); },
  };
  const js = ts.transpileModule(code.replaceAll('YOUR_SOLANA_ADDRESS', seller), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  new Function('require', 'exports', js)((name: string) => modules[name], exports);
  return exports;
}

describe('the three-line examples on /pay', () => {
  it('have three lines each', () => {
    for (const code of [snippets.dropInNext, snippets.dropInHono, snippets.dropInExpress]) expect(code.split('\n')).toHaveLength(3);
  });
  it('compile with the real frameworks', { timeout: 60_000 }, () => expect(problems(files)).toEqual([]));
  it('would notice a mistake', { timeout: 60_000 }, () => {
    expect(problems({ next: files.next.replace('"0.001"', '0.001'), hono: files.hono.replace('asset', 'aset'), express: files.express.replace('"SOL"', '"ETH"') })).toHaveLength(3);
  });

  describe('charge', () => {
    let rpc: StubEdgenet;
    beforeEach(() => {
      rpc = new StubEdgenet({});
      const facilitator = stubFacilitator(rpc, new sdk.MemoryPaymentStore());
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
        if (url === `${sdk.PQ402_API_BASE}/status`) return Response.json(await facilitator.getStatus());
        if (url === `${sdk.PQ402_API_BASE}/verify`) return Response.json(await facilitator.verify(JSON.parse(String(init!.body))));
        if (url === `${sdk.PQ402_API_BASE}/settle`) return Response.json(await facilitator.settle(JSON.parse(String(init!.body))));
        throw new Error(`No network in tests: ${url}`);
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    async function buy(url: string, send: (request: Request) => Promise<Response>) {
      const unpaid = await send(new Request(url));
      expect(unpaid.status).toBe(402);
      const required = sdk.decodeHeaderJson<sdk.PaymentRequired>(unpaid.headers.get(sdk.HEADER_PAYMENT_REQUIRED)!);
      expect(required.accepts).toMatchObject([{ network: sdk.NETWORK_EDGENET_PQ, amount: '1000000', asset: 'SOL', payTo: seller }]);
      required.accepts[0]!.extra!.recentBlockhash = sdk.base58Encode(fill(9));
      const paymentPayload = await sdk.createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } });
      const paid = await send(new Request(url, { method: 'POST', headers: { [sdk.HEADER_PAYMENT_SIGNATURE]: 'body', 'content-type': 'application/json' }, body: JSON.stringify({ paymentPayload }) }));
      expect([paid.status, await paid.json()]).toEqual([200, { report: 'paid content' }]);
      const receipt = sdk.decodeHeaderJson<sdk.SignedDeliveryReceipt>(paid.headers.get(sdk.HEADER_PQ402_RECEIPT)!);
      expect(sdk.verifyReceipt(receipt, { trustedKeys: receiptKey.publicKey, payTo: seller, minAmount: 1_000_000n, resource: url }).valid).toBe(true);
      expect(rpc.sent).toHaveLength(1);
    }

    it('in Next.js', async () => {
      const route = run(files.next) as Record<string, (request: Request, context: object) => Promise<Response>>;
      await buy('https://shop.example/api/report', (request) => route[request.method]!(request, { params: Promise.resolve({}) }));
    });
    it('in Hono', async () => {
      const { app } = run(files.hono) as { app: { fetch(request: Request): Promise<Response> } };
      await buy('https://shop.example/report', async (request) => app.fetch(request));
    });
    it('in Express', async () => {
      const server = createServer((run(files.express) as { app: RequestListener }).app);
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      try { await buy(`http://127.0.0.1:${(server.address() as AddressInfo).port}/report`, (request) => realFetch(request)); } finally { server.closeAllConnections(); server.close(); }
    });
  });

  it('are on the page, with what a reader has to know', () => {
    const read = (path: string) => readFileSync(resolve(root, 'apps/web/src', path), 'utf8');
    expect(read('app/pay/page.tsx')).toContain('<Sections><DropIn /></Sections>');
    const source = read('components/pay/DropIn.tsx');
    for (const text of ['Coming after SDK 0.8.0', 'dropInNext', 'dropInHono', 'dropInExpress', 'where SOL has no value', sdk.BRIDGE_NOTICE, 'optional integration with @qavvi/capsules', 'PQ402 doesn’t check Qavvi’s signature']) expect(source).toContain(text);
    expect(source).not.toContain('—');
  });
});
