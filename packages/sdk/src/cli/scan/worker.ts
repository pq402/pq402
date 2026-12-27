import { parentPort } from "node:worker_threads";
import { report } from "./report.js";
import { scanMemory } from "./scan.js";

/** More than this isn't a real project, and its report could fill the memory of whoever asked. */
const MAX_FINDINGS = 50_000;

// pq402.com runs this in a thread that it can stop, because the code it scans comes from anyone.
parentPort!.once("message", (files: Array<[string, Uint8Array | "large"]>) => {
  const result = scanMemory(files);
  parentPort!.postMessage(result.findings.length > MAX_FINDINGS ? null : report(result, "json"));
});
