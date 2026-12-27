import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { bytesToBase64, DEFAULT_MAX_LAMPORTS, deriveMlDsa65Keypair, signPQ402Webhook } from '@pq402xyz/sdk';
import { describe, expect, it, vi } from 'vitest';
import { EDGENET, MAINNET } from '../src/lib/pay-client';
import { reactSnippet, scriptSnippet, SDK_LIMIT, sdkSnippet, webhookSnippet } from '../src/lib/pay-client-snippets';

const id = 'pl_1111111111111111';
const target = {
  id, url: `https://pq402.com/pay/${id}`, endpoint: `https://pq402.com/api/v1/pay/${id}`, network: EDGENET, asset: 'SOL', subtotal: '5000000',
  customerFields: {}, requireQavviCapsule: false,
} as Parameters<typeof sdkSnippet>[0];

/** Compiles code as a buyer would, against the built package. */
function problems(files: Record<string, string>): string[] {
  const dir = mkdtempSync(resolve(__dirname, '.snippets-'));
  try {
    const paths = Object.entries(files).map(([name, text]) => { const path = resolve(dir, name); writeFileSync(path, text); return path; });
    const program = ts.createProgram(paths, {
      strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: ['node'],
    });
    return ts.getPreEmitDiagnostics(program).map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('code that people copy', () => {
  it('compiles against the SDK, for every kind of checkout', { timeout: 60_000 }, () => {
    const customerFields = { email: 'required', reference: 'required' } as const;
    expect(problems({
      'edgenet.ts': sdkSnippet(target),
      'customer.ts': sdkSnippet({ ...target, customerFields }),
      'limit.ts': sdkSnippet({ ...target, subtotal: '100000000' }),
      'usdc.ts': sdkSnippet({ ...target, network: MAINNET, asset: 'USDC' }),
      'sol.ts': sdkSnippet({ ...target, network: MAINNET, customerFields, requireQavviCapsule: true }),
      'button.tsx': reactSnippet(target),
      'webhook.ts': webhookSnippet(target),
    })).toEqual([]);
  });
  it('would notice a mistake', { timeout: 60_000 }, () => expect(problems({ 'bad.ts': sdkSnippet(target).replace('{ receipt }', '{ reciept }') })).toHaveLength(1));
  it('runs the webhook route: a signed event passes once, and a changed one is refused', async () => {
    const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(5));
    const dir = mkdtempSync(resolve(__dirname, '.snippets-'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('PQ402_RECEIPT_KEY', bytesToBase64(key.publicKey));
    try {
      writeFileSync(resolve(dir, 'route.ts'), webhookSnippet(target));
      const { POST } = (await import(resolve(dir, 'route.ts'))) as { POST: (request: Request) => Promise<Response> };
      const rawBody = JSON.stringify({ eventId: 'evt_1', type: 'payment.settled', checkoutId: id, amount: '5000000', asset: 'SOL', txId: 'tx', payer: 'buyer', data: { duplicate: false } });
      const { headers } = signPQ402Webhook({ rawBody, secretKey: key.secretKey });
      const post = (body: string) => POST(new Request('https://shop.example.com/api/pq402', { method: 'POST', headers, body }));
      expect([(await post(rawBody)).status, (await post(rawBody)).status]).toEqual([204, 204]);
      expect(log.mock.calls).toEqual([['Deliver', '5000000', 'SOL', 'tx']]);
      const refused = await post(rawBody.replace('5000000', '1'));
      expect([refused.status, await refused.json()]).toEqual([400, { error: 'invalid_signature' }]);
    } finally { log.mockRestore(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); }
  });
  it('sets a limit on Mainnet and says how the transfer settles', () => {
    const code = sdkSnippet({ ...target, network: MAINNET, asset: 'USDC', subtotal: '29000000' });
    expect(code).toContain('maxUsdc: 29000000n');
    expect(code.replace(/\n\/\/ /g, ' ')).toContain('Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.');
  });
  it('names the price on Edgenet when the SDK would refuse it otherwise', () => {
    expect(SDK_LIMIT).toBe(DEFAULT_MAX_LAMPORTS);
    expect(sdkSnippet({ ...target, subtotal: '10000000' })).not.toContain('maxLamports');
    expect(sdkSnippet({ ...target, subtotal: '10000001' })).toContain('maxLamports: 10000001n,');
  });
  it('loads the script from the site of the link', () => expect(scriptSnippet(target)).toBe(`<script src="https://pq402.com/embed.js" async></script>\n<button type="button" data-pq402-link="${id}">Pay</button>`));
});
