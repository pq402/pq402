import { parseArgs } from "node:util";
import { bytesToBase64 } from "../index.js";
import { EXIT, printJson, rows, say, type Command } from "./io.js";
import { createWalletFile } from "./wallet.js";

export const keygen: Command = {
  summary: "Create an ML-DSA-44 wallet for Edgenet",
  help: `Usage: pq402 keygen [--out <file>] [--json]

Creates an ML-DSA-44 wallet and saves it to a file that only you can read.
Prints the address and the file name, never the seed. Anyone who has the file
can spend from the wallet. The seed is not encrypted.

The wallet works on Solana Edgenet and in the simulator that pq402 dev runs.
Don't send Mainnet funds to it.

Options:
  --out <file>  Where to save the wallet (default: ./pq402-key.json).
                An existing file is never overwritten.
  --json        Print the address, public key and file name as JSON

Add test SOL, which has no value:
  curl https://pq402.com/api/v1/demo/faucet \\
    -H 'content-type: application/json' -d '{"address":"<address>"}'

For simulated SOL, use http://localhost:4020/api/v1/demo/faucet instead.`,

  async run(args, io) {
    const { values } = parseArgs({
      args,
      options: { out: { type: "string", default: "./pq402-key.json" }, json: { type: "boolean" } },
    });
    const { address, signer } = await createWalletFile(values.out);
    if (values.json) {
      printJson(io, { address, publicKey: bytesToBase64(signer.publicKey), file: values.out });
    } else {
      rows(io.stdout, [["address", address], ["saved to", values.out]]);
      say(io.stderr, "Keep this file private. It works on Solana Edgenet and in pq402 dev, not on Mainnet.");
    }
    return EXIT.ok;
  },
};
