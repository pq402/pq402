import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { agentFromKeypair, base58Encode, createPaywall, deriveMlDsa44Keypair, NETWORK_LOCAL_SIM } from "@pq402xyz/sdk";

export const address = (n: number) => base58Encode(agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(n))).address);
export const PRICE = 1_000_000n;

export interface World {
  api: string;
  /** A seller at an origin of its own. Any path costs `PRICE`, except /free. */
  seller(payTo: string, text?: string, onPaid?: () => Promise<void>): Promise<string>;
  /** How many payments the simulator has settled. Counts its own log lines, not what a client believes. */
  settled(): Promise<number>;
  close(): void;
}

/** Runs `pq402 dev`, as a developer would. */
export async function startWorld(): Promise<World> {
  const cli = fileURLToPath(new URL("../../sdk/dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [cli, "dev", "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
  let log = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (log += text));
  const until = async (ready: () => unknown) => {
    for (let i = 0; !ready(); i += 1) {
      if (i > 500) throw new Error(`pq402 dev said only: ${log}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await until(() => /http:\/\/localhost:\d+/.test(log));
  const api = `${/http:\/\/localhost:\d+/.exec(log)![0]}/api/v1`;
  const servers: Array<{ close(): unknown }> = [];

  return {
    api,
    async seller(payTo, text = "report", onPaid) {
      const paywall = createPaywall({ networks: [NETWORK_LOCAL_SIM], payTo, priceLamports: PRICE, facilitatorUrl: api });
      const server = createServer(async (incoming, outgoing) => {
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) chunks.push(chunk as Buffer);
        const request = new Request(`http://localhost:${(server.address() as AddressInfo).port}${incoming.url}`, {
          method: incoming.method,
          headers: incoming.headers as Record<string, string>,
          ...(chunks.length > 0 && { body: Buffer.concat(chunks) }),
        });
        const response = incoming.url === "/free" ? new Response("free") : await paywall(request, async () => (await onPaid?.(), new Response(text)));
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      });
      await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
      servers.push({ close: () => (server.closeAllConnections(), server.close()) });
      return `http://localhost:${(server.address() as AddressInfo).port}`;
    },
    async settled() {
      // The line may come just after the answer.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return log.match(/settled \d+ lamports/g)?.length ?? 0;
    },
    close() {
      for (const server of servers) server.close();
      child.kill();
    },
  };
}
