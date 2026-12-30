import type { KeyName, LeakedKey, Places } from './types';

/**
 * One JSON object in ROB_AGENT_CONFIG. Without it there is no page. `scripts/rob-agent/local.ts` makes one for a local chain.
 * Everything in here is published, the keys included. This site has no other key for the page, and signs nothing.
 */
export type RobConfig = Omit<Places, 'robbed'> & {
  robbed?: boolean;
  /** Base58 of the 64-byte Solana key, or base64 of the 1,281-byte Falcon key. */
  leaked: Record<KeyName, string>;
  /** Base64. */
  agentPublicKey: string;
};

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const TEXT = ['server', 'rpcUrl', 'network', 'program', 'vault', 'shop', 'agentPublicKey'] as const;
export const KEY_NAMES: KeyName[] = ['agent', 'maker', 'funder', 'deployer'];

/** Null means that the page doesn't exist here. A setting that can't be right counts as none. */
export function readConfig(env: Record<string, string | undefined> = process.env): RobConfig | null {
  try {
    const config = JSON.parse(env.ROB_AGENT_CONFIG ?? 'null') as RobConfig | null;
    if (config?.cluster !== 'local' && config?.cluster !== 'devnet') return null;
    if (TEXT.some((name) => typeof config[name] !== 'string' || !config[name])) return null;
    if (KEY_NAMES.some((name) => typeof config.leaked?.[name] !== 'string')) return null;
    // The label on the page comes from `cluster`, so it has to match where the transactions go.
    for (const url of [new URL(config.server), new URL(config.rpcUrl)]) {
      if (LOOPBACK.has(url.hostname) !== (config.cluster === 'local') || (config.cluster === 'devnet' && url.protocol !== 'https:')) return null;
    }
    return config;
  } catch { return null; }
}
export const placesOf = ({ cluster, server, rpcUrl, network, program, vault, shop, standIn, robbed }: RobConfig): Places => ({ cluster, server: server.replace(/\/+$/, ''), rpcUrl, network, program, vault, shop, standIn: standIn === true, robbed: robbed === true });
export const leakedKeys = ({ leaked }: RobConfig): LeakedKey[] => KEY_NAMES.map((name) => ({ name, scheme: name === 'agent' ? 'Falcon-512' : 'Ed25519', secret: leaked[name] }));
export const isSignature = (value: string) => /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);
