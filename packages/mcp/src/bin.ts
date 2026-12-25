#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { errorText } from "./text.js";

// Standard output carries the protocol, so everything for people goes to standard error.
const log = (message: string) => console.error(`pq402-mcp: ${message}`);

try {
  await createServer(loadConfig(process.env), { fetch, log }).connect(new StdioServerTransport());
} catch (error) {
  log(errorText(error));
  process.exitCode = 1;
}
