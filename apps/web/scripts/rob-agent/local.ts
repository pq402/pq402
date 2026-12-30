/**
 * Opens /rob on this computer: a local Solana chain, new vaults, the server that pays the fees, and the site.
 *
 *   pnpm --filter @pq402/web rob --guard <pq_guard.so> --server <rob-server folder> [--tools <folder with solana-test-validator>] [--port 3650] [--robbed] [--built]
 *
 * `--robbed` shows the page as it is after a real robbery. `--built` serves the last `next build` instead of the development server.
 * All keys are made here and end with the run. Nothing leaves this computer, and no model is called: a small script answers in the chat.
 */
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setUp, type ServerKeys } from './setup';
import { standIn } from './stand-in';
import { freePort, startValidator } from './validator';

const { values } = parseArgs({ args: process.argv.slice(2).filter((arg) => arg !== '--'), options: { guard: { type: 'string' }, server: { type: 'string' }, tools: { type: 'string' }, port: { type: 'string', default: '3650' }, robbed: { type: 'boolean' }, built: { type: 'boolean' } } });
if (!values.guard || !values.server) throw new Error('Name the built guard program and the server: --guard <pq_guard.so> --server <rob-server folder>');
const guard = resolve(values.guard), source = join(resolve(values.server), 'src'), { port } = values;
await access(guard);

type Config = { fee: { visitor: number; network: number }; wallets: { visitor: number; network: number } | null; chat: { visitor: number; network: number; messagesPerHour: number } | null };
type App = { network: { state(): string }; stop(): Promise<void> };
const load = <T>(file: string) => import(pathToFileURL(join(source, file)).href) as Promise<T>;
const [{ start }, { readConfig }, { loadKeys }] = await Promise.all([
  load<{ start(config: Config, model: typeof standIn, log: (line: string) => void): Promise<App> }>('app.ts'),
  load<{ readConfig(env: Record<string, string>): Config }>('config.ts'),
  load<{ loadKeys(folder: string, owner: Uint8Array): ServerKeys }>('keys.ts'),
]);

console.log('Starting a Solana chain on this computer. This takes about a minute.');
const node = await startValidator({ guard, tools: values.tools && resolve(values.tools) });
let site: ReturnType<typeof spawn> | undefined, app: App | undefined, stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  site?.kill('SIGTERM');
  await app?.stop().catch(() => undefined);
  await node.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop()).on('SIGTERM', () => void stop());
try {
  const { env, config } = await setUp(node, join(node.folder, 'server'), loadKeys), api = await freePort();
  const settings = readConfig({ ...env, ROB_HOST: '127.0.0.1', ROB_PORT: String(api), ROB_ORIGINS: `http://localhost:${port},http://127.0.0.1:${port}` });
  // Here every visit comes from one address, so one visitor may use the whole day.
  settings.fee.visitor = settings.fee.network = 1e9;
  if (settings.wallets) settings.wallets.visitor = settings.wallets.network = 1e6;
  if (settings.chat) { settings.chat.visitor = settings.chat.network = 1e9; settings.chat.messagesPerHour = 1e6; }
  app = await start(settings, standIn, (line) => console.log(`server: ${line}`));
  const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  site = spawn(resolve(web, 'node_modules/.bin/next'), [values.built ? 'start' : 'dev', '--hostname', '127.0.0.1', '--port', port], { cwd: web, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ROB_AGENT_CONFIG: JSON.stringify({ ...config, robbed: values.robbed, server: `http://127.0.0.1:${api}` }) } });
  site.once('exit', () => void stop());
  console.log(`\nOpen http://localhost:${port}/rob\nStop everything with Ctrl+C.\n`);
} catch (error) { await app?.stop().catch(() => undefined); await node.stop(); throw error; }
