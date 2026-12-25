/**
 * Prints the test vector in docs/WIRE-FORMAT.md. test/docs.test.ts rebuilds it
 * from the same inputs and fails if the document and the code disagree.
 */
import { base58Encode } from "../src/base58.js";
import { blake3Hash, bytesToHex } from "../src/index.js";
import { buildVector } from "../test/vector.js";

const { feePayer, payer, message, wire, transactionId, indexKey } = buildVector();
console.log(
  JSON.stringify(
    {
      feePayer: base58Encode(feePayer.address),
      feePayerBump: feePayer.bump,
      payer: base58Encode(payer.address),
      payerBump: payer.bump,
      message: bytesToHex(message),
      messageBytes: message.length,
      wireBytes: wire.length,
      wireBlake3: bytesToHex(blake3Hash(wire)),
      transactionId,
      indexKey,
    },
    null,
    2,
  ),
);
