#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { resolveTransport } from "./http/config.js";

// stdio is the default so existing local installations keep working unchanged.
// MCP_TRANSPORT=http starts the remote mode (see docs/adrs/ADR-001).
if (resolveTransport(process.env) === "http") {
  const { startHttpServer } = await import("./http/start.js");
  await startHttpServer();
} else {
  const transport = new StdioServerTransport();
  await createServer().connect(transport);
}
