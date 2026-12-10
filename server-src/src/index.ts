#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { trustSystemCertificates } from "./trust.js";

// before any request: corporate HTTPS inspection needs the system's root certificates
const tlsStatus = trustSystemCertificates();
import { registerTools } from "./tools.js";
import { registerPrompts } from "./prompts.js";

const cfg = loadConfig();
const server = new McpServer(
  { name: "aem65-page-builder", version: "0.2.3" },
  {
    instructions:
      "Build or migrate AEM 6.5 pages as native content. Start with aem_info, then aem_inventory on the target page. All write tools default to dryRun:true; write only after a clean dry run and only within the user's current scope. Template/policy edits are not available here. Use the build_page_from_figma and migrate_page prompts for the full workflow.",
  }
);
registerTools(server, cfg, tlsStatus);
registerPrompts(server);
await server.connect(new StdioServerTransport());
console.error(`aem65-page-builder MCP ready → ${cfg.target.url} (writable: ${cfg.allowedRoots.join(", ") || "none"})`);
