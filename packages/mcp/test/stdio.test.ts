import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { version } from "../package.json";
import { makeBackend, makeReceipt, trustedKey } from "./backend.js";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const cli = fileURLToPath(new URL("../../sdk/dist/cli.js", import.meta.url));

/** The built server as a child process, against a real HTTP server on this computer. */
const backend = makeBackend("local-sim");
let dir: string;
let http: Server;
let origin: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pq402-mcp-"));
  http = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const response = await backend.handle(
        new Request(`${origin}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    })();
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(() => {
  http.close();
  rmSync(dir, { recursive: true, force: true });
});

it("works over stdio, with nothing but the protocol on standard output", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin],
    env: { PQ402_KEY_DIR: join(dir, "keys") },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (data) => (stderr += data));
  const client = new Client({ name: "test", version: "1" });
  // The transport reports each line that isn't a protocol message here.
  const errors: Error[] = [];
  client.onerror = (error) => errors.push(error);
  await client.connect(transport);
  try {
    expect(client.getServerVersion()).toMatchObject({ name: "pq402", version });
    expect((await client.listTools()).tools).toHaveLength(5);
    const verified = await client.callTool({ name: "pq402_verify_receipt", arguments: { receipt: makeReceipt(), trustedKey } });
    expect(verified.structuredContent).toMatchObject({ result: "trusted" });

    const made = await client.callTool({ name: "pq402_keygen", arguments: {} });
    const { address, file } = made.structuredContent as { address: string; file: string };
    const { seed } = JSON.parse(readFileSync(file, "utf8")) as { seed: string };
    const paid = await client.callTool({ name: "pq402_pay_edgenet", arguments: { url: `${origin}/protected`, from: address } });
    expect(paid.structuredContent).toMatchObject({ outcome: "paid", payment: { payer: address, simulated: true } });
    expect(stderr).toContain(backend.chain.landed[0]);
    expect(JSON.stringify([made, paid]) + stderr).not.toContain(seed);

    // The command line can use the same key file.
    const { stdout } = await run(process.execPath, [cli, "pay", `${origin}/protected`, "--key", file, "--json"]);
    expect(JSON.parse(stdout)).toMatchObject({ receiptValid: true, payment: { payer: address } });
  } finally {
    await client.close();
  }
  expect(errors).toEqual([]);
});

it("doesn't start with a wrong setting, and says why on standard error", async () => {
  const start = run(process.execPath, [bin], { env: { PQ402_API: "http://example.com" } });
  await expect(start).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("pq402-mcp: PQ402_API must be") });
});
