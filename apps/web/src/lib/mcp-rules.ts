import { SESSION_ENDPOINTS, type SessionEndpoint } from './session-rules';

/** What the paid MCP endpoint speaks and sells. The server, the sandbox and the tests read this. No SDK import, so the page stays light. */
export const MCP_PATH = '/api/v1/mcp';
/** The stateless revision. Every request names its version, and there is no handshake. */
export const MCP_VERSION = '2026-07-28';
/** Older clients that open with `initialize`. The newest comes first. */
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18'] as const;
export const MCP_MAX_BYTES = 16_384;

/** Keys of `_meta`. The first three are the MCP specification's, the fourth is x402's, and the rest are PQ402's own. */
export const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  client: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  x402: 'x402/payment',
  price: 'com.pq402/price',
  voucher: 'com.pq402/voucher',
  kem: 'com.pq402/kem-public-key',
  session: 'com.pq402/session',
  serverMs: 'com.pq402/server-ms',
} as const;

export const ERRORS = { parse: -32700, invalidRequest: -32600, noMethod: -32601, invalidParams: -32602, internal: -32603, headerMismatch: -32020, unsupportedVersion: -32022, rateLimited: 429 } as const;

const count = (minimum: number, maximum: number, description: string) => ({ type: 'integer', minimum, maximum, description });
/** The same limits as in `session-calls.ts`, which checks the input. A test compares them. */
const INPUTS: Record<SessionEndpoint, object> = {
  'edgenet/slot': { type: 'object', additionalProperties: false },
  'txv2/size': {
    type: 'object', additionalProperties: false, required: ['signers', 'otherAccounts', 'instructions', 'accountRefs', 'dataBytes'],
    properties: {
      signers: count(1, 12, 'ML-DSA-44 signers, the fee payer included.'), otherAccounts: count(1, 52, 'Accounts that don’t sign, programs included.'),
      instructions: count(1, 64, 'Instructions in the transaction.'), accountRefs: count(0, 255, 'Accounts that the instructions name, in total.'), dataBytes: count(0, 8192, 'Instruction data, in total.'),
    },
  },
  'mldsa44/address': { type: 'object', additionalProperties: false, required: ['publicKey'], properties: { publicKey: { type: 'string', maxLength: 2000, description: 'An ML-DSA-44 public key in base64.' } } },
};
const TITLES: Record<SessionEndpoint, string> = { 'edgenet/slot': 'Edgenet slot', 'txv2/size': 'TransactionV2 size', 'mldsa44/address': 'ML-DSA-44 address' };

export type McpTool = { name: string; title: string; description: string; inputSchema: object; _meta: Record<string, { lamports: string; network: string; asset: string; endpoint: SessionEndpoint }> };

/** MCP names allow no slash. */
export const toolName = (endpoint: SessionEndpoint) => endpoint.replace('/', '_');
export const MCP_TOOLS: readonly McpTool[] = (Object.keys(SESSION_ENDPOINTS) as SessionEndpoint[]).map((endpoint) => {
  const { lamports, about } = SESSION_ENDPOINTS[endpoint];
  return {
    name: toolName(endpoint), title: TITLES[endpoint], description: `${about} Costs ${lamports.toLocaleString('en-US')} lamports of test SOL for each call, from a prepaid session.`,
    inputSchema: INPUTS[endpoint], _meta: { [META.price]: { lamports: String(lamports), network: 'solana-edgenet-pq', asset: 'SOL', endpoint } },
  };
});
