import { afterEach, expect, it, vi } from "vitest";
import { redis } from "@/lib/redis";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("doesn't take a failed command for an empty answer, also with status 200", async () => {
  vi.stubEnv("KV_REST_API_URL", "https://redis.example");
  vi.stubEnv("KV_REST_API_TOKEN", "t");
  const answer = vi.spyOn(globalThis, "fetch");
  answer.mockResolvedValueOnce(Response.json({ error: "OOM command not allowed" }));
  await expect(redis(["GET", "a"])).rejects.toThrow("Store command failed");
  answer.mockResolvedValueOnce(Response.json({ result: null }));
  expect(await redis(["GET", "a"])).toBeNull();
});
