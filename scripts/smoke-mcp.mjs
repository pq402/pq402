// Starts the built MCP server as npx does and talks to it over stdio, without the network.
// Plain JavaScript with no client library, so CI can run it on the oldest Node.js the server
// supports, and so every line on standard output is checked.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const manifest = new URL("../packages/mcp/package.json", import.meta.url);
const { version, bin } = JSON.parse(readFileSync(manifest, "utf8"));
const program = fileURLToPath(new URL(bin["pq402-mcp"], manifest));
assert.match(readFileSync(program, "utf8"), /^#!\/usr\/bin\/env node\n/);

const dir = mkdtempSync(join(tmpdir(), "pq402-mcp-"));
const child = spawn(process.execPath, [program], {
  env: { PQ402_KEY_DIR: join(dir, "keys") },
  stdio: ["pipe", "pipe", "inherit"],
  timeout: 30_000,
});
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

let id = 0;
async function request(method, params) {
  send({ id: (id += 1), method, params });
  const { value, done } = await lines.next();
  assert.ok(!done, "The server stopped");
  const answer = JSON.parse(value);
  assert.deepEqual([answer.jsonrpc, answer.id, answer.error], ["2.0", id, undefined]);
  return answer.result;
}

try {
  const clientInfo = { name: "smoke", version: "1" };
  const { serverInfo } = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo });
  assert.equal(serverInfo.version, version);
  send({ method: "notifications/initialized" });

  const { tools } = await request("tools/list", {});
  const names = tools.map(({ name }) => name).sort();
  assert.deepEqual(names, ["pq402_check_wallet", "pq402_keygen", "pq402_pay_edgenet", "pq402_status", "pq402_verify_receipt"]);

  const { structuredContent: wallet } = await request("tools/call", { name: "pq402_keygen", arguments: {} });
  assert.equal(JSON.parse(readFileSync(wallet.file, "utf8")).address, wallet.address);
  const refused = await request("tools/call", { name: "pq402_verify_receipt", arguments: { receipt: "{}" } });
  assert.equal(refused.isError, true);

  // A client stops the server by closing its input.
  child.stdin.end();
  assert.ok((await lines.next()).done, "The server wrote something after its last answer");
} finally {
  child.kill();
  rmSync(dir, { recursive: true });
}
console.log(`ok: pq402-mcp ${version}, 5 tools, Node.js ${process.version}`);
