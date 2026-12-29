#!/usr/bin/env node
import { text } from "node:stream/consumers";
import { run } from "./run.js";

// The reader of a pipe may stop early, as in `pq402 pay <url> | head`. A payment that was sent still has to be finished.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

// Setting exitCode instead of calling exit() lets piped output finish.
process.exitCode = await run(process.argv.slice(2), {
  fetch,
  stdout: (data) => void process.stdout.write(data),
  stderr: (data) => void process.stderr.write(data),
  stdin: () => text(process.stdin),
  // Listening only on request leaves Ctrl+C to end every other command at once.
  untilStopped: () =>
    new Promise((resolve) => {
      process.once("SIGINT", () => resolve());
      process.once("SIGTERM", () => resolve());
    }),
});
