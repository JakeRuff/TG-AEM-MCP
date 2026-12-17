#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRequire } from "node:module";
import { loadConfig } from "./config.js";
import { trustSystemCertificates } from "./trust.js";
import { INSTRUCTIONS, registerTools } from "./tools.js";

const certificates = trustSystemCertificates();
const cfg = loadConfig();
// The development build and the packaged server sit next to different manifests.
const metadata = createRequire(import.meta.url)(import.meta.url.endsWith("/aem-server.mjs") ? "../.claude-plugin/plugin.json" : "../package.json");
const server = new McpServer({ name: "TG-AEM", version: metadata.version }, { instructions: INSTRUCTIONS });
if (process.argv.includes("--setup-only")) {
  server.registerTool("aem_info", { description: "Report missing configuration", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: JSON.stringify({ setupRequired: true, guidance: "Configure ~/.aem-mcp/codex.json privately and restart." }) }] }));
} else registerTools(server, cfg, certificates);
await server.connect(new StdioServerTransport());
console.error(`TG-AEM ready → ${cfg.target.url} (writable: ${cfg.allowedRoots.join(", ") || "none"})`);
