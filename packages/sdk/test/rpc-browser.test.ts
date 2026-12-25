import { afterEach, expect, it, vi } from "vitest";
import { EdgenetRpc } from "../src/index.js";

afterEach(() => vi.unstubAllGlobals());

it("calls the global fetch the way browsers require", async () => {
  // Browsers reject fetch when `this` is any object other than the window.
  vi.stubGlobal("fetch", function (this: unknown) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: "ok" }));
  });
  await expect(new EdgenetRpc().getHealth()).resolves.toBe("ok");
});
