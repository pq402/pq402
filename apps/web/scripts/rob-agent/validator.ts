/** A Solana validator on this computer, with the guard program deployed for good by a wallet made for it. */
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { rpc, type Rpc } from '../../src/lib/rob-agent/rpc';
import { base58, concat, key, u32, u64 } from '../../src/lib/rob-agent/server/bytes';
import { DEVNET, SYSTEM, type Instruction } from '../../src/lib/rob-agent/server/guard';
import { newWallet, type Wallet } from '../../src/lib/rob-agent/server/tx';

export type LocalNode = { url: string; genesis: string; call: Rpc; folder: string; program: Wallet; wallets: Record<'maker' | 'funder' | 'deployer', Wallet>; stop(): Promise<void> };
export const transfer = (from: Uint8Array, to: Uint8Array, lamports: bigint): Instruction =>
  ({ program: SYSTEM, accounts: [{ address: from, signer: true, writable: true }, { address: to, signer: false, writable: true }], data: concat(u32(2), u64(lamports)) });

const run = promisify(execFile);
export const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); });
});

/**
 * The program is built for one network, whose genesis hash is a constant in it. A new local chain has a hash of its own, so this puts that
 * hash in the place of Devnet's. The compiler keeps it once whole and once in pieces of four bytes. Anything else stops here.
 */
export function forNetwork(built: Uint8Array, genesis: string): Uint8Array {
  const from = key(DEVNET), to = key(genesis), out = Buffer.from(built);
  for (let i = 0; i < 32; i += 4) {
    const piece = Buffer.from(from.subarray(i, i + 4)), places: number[] = [];
    for (let at = out.indexOf(piece); at >= 0; at = out.indexOf(piece, at + 1)) places.push(at);
    if (places.length !== 2) throw new Error('This build of the guard program is laid out differently. Build it for the local chain with guard/program/build.sh');
    for (const at of places) out.set(to.subarray(i, i + 4), at);
  }
  return out;
}

/** `tools` is the folder with solana-test-validator and solana. `guard` is the program as built for Devnet. */
export async function startValidator({ tools = '', guard }: { tools?: string; guard: string }): Promise<LocalNode> {
  const folder = await mkdtemp(join(tmpdir(), 'rob-agent-')), bin = (name: string) => (tools ? join(tools, name) : name);
  // The node also takes the port after its RPC port.
  const [port, faucet, gossip] = [await freePort(), await freePort(), await freePort()];
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(bin('solana-test-validator'), ['--quiet', '--ledger', join(folder, 'ledger'), '--bind-address', '127.0.0.1', '--rpc-port', String(port), '--faucet-port', String(faucet), '--gossip-port', String(gossip), '--limit-ledger-size', '50000000'], { stdio: 'ignore' });
  let gone = false;
  const exited = new Promise<void>((resolve) => { child.once('exit', () => { gone = true; resolve(); }).once('error', () => { gone = true; resolve(); }); });
  const stop = async () => { if (!gone) child.kill('SIGINT'); await exited; await rm(folder, { recursive: true, force: true }); };
  try {
    const call = rpc(url, 5_000);
    for (let i = 0; ; i++) {
      if (gone || i > 240) throw new Error('The validator didn’t start');
      if (await call<number>('getSlot', [{ commitment: 'confirmed' }]).then((slot) => slot > 2, () => false)) break;
      await new Promise((resolve) => { setTimeout(resolve, 500); });
    }
    const genesis = await call<string>('getGenesisHash'), wallets = { maker: newWallet(), funder: newWallet(), deployer: newWallet() }, program = newWallet();
    for (const wallet of Object.values(wallets)) await call('requestAirdrop', [base58(wallet.publicKey), 20_000_000_000]);
    for (const wallet of Object.values(wallets)) {
      for (let i = 0; i < 100 && (await call<{ value: number }>('getBalance', [base58(wallet.publicKey), { commitment: 'confirmed' }])).value === 0; i++) await new Promise((resolve) => { setTimeout(resolve, 300); });
    }
    // The Solana tool reads keys only from files. They're in this run's own folder, and gone with it.
    const file = async (name: string, wallet: Wallet) => { const path = join(folder, name); await writeFile(path, JSON.stringify([...wallet.secretKey, ...wallet.publicKey]), { mode: 0o600 }); return path; };
    const [payer, id, code] = [await file('deployer.json', wallets.deployer), await file('program.json', program), join(folder, 'guard.so')];
    await writeFile(code, forNetwork(await readFile(guard), genesis));
    await run(bin('solana'), ['program', 'deploy', '--final', '--use-rpc', '--url', url, '--keypair', payer, '--program-id', id, '--commitment', 'confirmed', code], { timeout: 180_000 });
    await Promise.all([rm(payer), rm(id), rm(code)]);
    return { url, genesis, call, folder, program, wallets, stop };
  } catch (error) { await stop(); throw error; }
}
