/** The Upstash REST store, or null when it isn't set up. The token is a server secret: never log or return it. */
export function redisConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.KV_REST_API_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

/** Sends one command. Callers use their own key prefixes, apart from payment replay protection. */
export async function redis(command: string[], timeoutMs = 3000): Promise<unknown> {
  const config = redisConfig();
  if (!config) return null;
  const response = await fetch(config.url, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json' }, body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error('Store request failed');
  // Some servers report a failed command with status 200.
  const { result, error } = (await response.json()) as { result?: unknown; error?: unknown };
  if (error) throw new Error('Store command failed');
  return result ?? null;
}
