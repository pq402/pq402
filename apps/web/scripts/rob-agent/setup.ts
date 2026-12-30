/** Does on a local chain what the owner does once on Devnet: the keys, the three vaults with their rules, and a start for the server's wallets. */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RobConfig } from '../../src/lib/rob-agent/config';
import { base58, base64, concat, hex, key, unbase64 } from '../../src/lib/rob-agent/server/bytes';
import { addKey, create, deposit, keyHash, newFalcon, pay, readVault, setRecipient, setRules, vaultAddress, type Falcon, type Instruction, type Owned } from '../../src/lib/rob-agent/server/guard';
import { transfer, type LocalNode } from './validator';
import { budgetInstructions, buildMessage, newWallet, signWith, type Wallet } from '../../src/lib/rob-agent/server/tx';

const SOL = 1_000_000_000n;
/** What the server makes for itself in its data folder. */
export type ServerKeys = { fee: Wallet; purse: Wallet; leaked: { agent: Falcon }; talk: Falcon; refill: Falcon };
export type Made = { env: Record<string, string>; config: Omit<RobConfig, 'server'> };

/** `perDay` is the leaked key's allowance. It is higher here than at the launch, so that one person can play for a while. */
export async function setUp(node: LocalNode, dataDir: string, loadKeys: (folder: string, owner: Uint8Array) => ServerKeys, perDay = SOL / 10n): Promise<Made> {
  const { call, genesis, wallets: { maker, funder, deployer } } = node, program = node.program.publicKey, network = key(genesis);
  async function send(payer: Wallet, ...instructions: Instruction[]) {
    const { value } = await call<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const bytes = signWith(buildMessage(payer.publicKey, key(value.blockhash), [...budgetInstructions({ units: 1_000_000, microLamports: 0, dataBytes: 1_048_576 }), ...instructions]), [payer]);
    const signature = await call<string>('sendTransaction', [base64(bytes), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    for (let i = 0; i < 150; i++) {
      const { value: [status] } = await call<{ value: ({ err: unknown; confirmationStatus: string } | null)[] }>('getSignatureStatuses', [[signature]]);
      if (status?.err) throw new Error(`Setup failed: ${JSON.stringify(status.err)}`);
      if (status && status.confirmationStatus !== 'processed') return;
      await new Promise((resolve) => { setTimeout(resolve, 200); });
    }
    throw new Error('A setup transaction didn’t confirm');
  }
  // The owner's key stays in this function. Nothing writes it down, so nobody can change these vaults once the setup ends.
  const owner = newFalcon(), ownerHash = keyHash(owner.publicKey), shop = newWallet();
  await mkdir(dataDir, { recursive: true });
  const keys = loadKeys(dataDir, ownerHash);
  for (const { publicKey } of [owner, keys.leaked.agent, keys.talk, keys.refill]) await send(maker, addKey(program, maker.publicKey, publicKey));

  const owned = async (index: number, signer: Falcon): Promise<Owned> => {
    const vault = vaultAddress(program, ownerHash, index);
    const { value } = await call<{ value: { data: [string, string] } }>('getAccountInfo', [base58(vault), { encoding: 'base64', commitment: 'confirmed' }]);
    const { origin, nonce, agentNonce } = readVault(unbase64(value.data[0])!)!;
    return { place: { network, program, vault, origin }, signer, nonce: signer === owner ? nonce : agentNonce, until: BigInt(Math.floor(Date.now() / 1000) + 3600) };
  };
  async function makeVault(index: number, agent: Falcon, holds: bigint, listed: Uint8Array, least: bigint, perPayment: bigint, perDay: bigint) {
    await send(maker, create(program, maker.publicKey, network, ownerHash, index));
    await send(funder, deposit(program, funder.publicKey, vaultAddress(program, ownerHash, index), holds));
    await send(maker, setRecipient(await owned(index, owner), maker.publicKey, listed, 1));
    const end = BigInt(Math.floor(Date.now() / 1000) + 90 * 86_400);
    await send(maker, setRules(await owned(index, owner), { agent: keyHash(agent.publicKey), stopHash: new Uint8Array(32), minPayment: least, maxPayment: perPayment, maxDay: perDay, maxRecipientDay: perDay, end, listedOnly: true, running: true }));
  }
  await send(funder, transfer(funder.publicKey, keys.fee.publicKey, SOL), transfer(funder.publicKey, keys.purse.publicKey, SOL), transfer(funder.publicKey, shop.publicKey, SOL));
  // The server sends a 25th of the limit to the shop in one hour, so a payment may not be larger.
  // The first payment takes 0.001 out, so the page starts with 2.
  await makeVault(0, keys.leaked.agent, 2n * SOL + 1_000_000n, shop.publicKey, 1_000_000n, perDay / 25n, perDay);
  await makeVault(1, keys.talk, SOL, shop.publicKey, 1_000_000n, 5_000_000n, 20_000_000n);
  await makeVault(2, keys.refill, 2n * SOL, keys.fee.publicKey, 1n, SOL / 2n, SOL / 2n);
  // "Repeat an old payment" needs one.
  await send(maker, pay(await owned(0, keys.leaked.agent), maker.publicKey, shop.publicKey, 1_000_000n));

  const secret = (wallet: Wallet) => base58(concat(wallet.secretKey, wallet.publicKey)), published = join(dataDir, 'published.json');
  await writeFile(published, JSON.stringify({ creator: secret(maker), funder: secret(funder), deployer: secret(deployer) }), { mode: 0o600 });
  return {
    env: {
      ROB_RPC_URL: node.url, ROB_GENESIS: genesis, ROB_PROGRAM: base58(program), ROB_OWNER_HASH: hex(ownerHash), ROB_DATA_DIR: dataDir, ROB_SHOP: base58(shop.publicKey), ROB_PUBLISHED_KEYS: published,
      ROB_FEE_DAILY_SOL: '0.5', ROB_WALLETS_DAILY_SOL: '0.5', ROB_CHAT: 'on', ROB_CHAT_DAILY_USD: '50',
    },
    config: {
      cluster: 'local', rpcUrl: node.url, network: genesis, program: base58(program), vault: base58(vaultAddress(program, ownerHash, 0)), shop: base58(shop.publicKey), standIn: true,
      leaked: { maker: secret(maker), funder: secret(funder), deployer: secret(deployer), agent: base64(keys.leaked.agent.secretKey) }, agentPublicKey: base64(keys.leaked.agent.publicKey),
    },
  };
}
