import { afterEach, expect, it, vi } from "vitest";

const load = async (env: Record<string, string>) => {
  vi.resetModules();
  for (const key of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) vi.stubEnv(key, env[key] ?? "");
  return import("@/lib/facilitator");
};
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const redis = { KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "secret-token" };

it("reports a working shared store, once per cache window, without its address or token", async () => {
  const fetchMock = vi.fn(async () => Response.json({ result: "OK" }));
  vi.stubGlobal("fetch", fetchMock);
  const { getReplayProtection } = await load(redis);
  const results = await Promise.all([getReplayProtection(), getReplayProtection(), getReplayProtection()]);
  expect(results[0]).toEqual({ store: "redis", ready: true });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
it("reports an unreachable store as not ready", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
  expect(await (await load(redis)).getReplayProtection()).toEqual({ store: "redis", ready: false });
});
it("says so when no shared store is configured", async () => {
  expect(await (await load({})).getReplayProtection()).toEqual({ store: "memory", ready: true });
});
