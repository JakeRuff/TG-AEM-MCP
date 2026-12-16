#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRequire } from "node:module";
import { loadConfig } from "./config.js";
import { trustSystemCertificates } from "./trust.js";
import { INSTRUCTIONS, registerTools } from "./tools.js";

trustSystemCertificates();
const cfg = loadConfig();
// The development build and the packaged server sit next to different manifests.
const metadata = createRequire(import.meta.url)(import.meta.url.endsWith("/aem-server.mjs") ? "../.claude-plugin/plugin.json" : "../package.json");
const server = new McpServer({ name: "aem-lite", version: metadata.version }, { instructions: INSTRUCTIONS });
registerTools(server, cfg);
await server.connect(new StdioServerTransport());
console.error(`aem-lite ready → ${cfg.target.url} (writable: ${cfg.allowedRoots.join(", ") || "none"})`);
