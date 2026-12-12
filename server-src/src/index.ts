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
  { name: "aem65-page-builder", version: "0.6.0-rc.1" },
  {
    instructions:
      "Build or migrate AEM 6.5 pages as native content. For chunked results follow aem_read_result until nextOffset is null before planning or retrying. For multi-section page work use aem_discover_site, aem_learn_patterns and aem_find_similar. Verify against aem_render captures and preview aem_auto_correct within scope. Use only tools relevant to the task. Combine native browser, Figma and project tools with MCP. For page work inspect reference screenshots and same-site examples before planning. Use figma_preview, aem_get_component with exampleRoot, and aem_rendered_section as needed. Verify changes in a browser and iterate within scope. All write tools default to dryRun:true; write only after a clean dry run and only within the user's current scope. For explicitly requested direct node or policy edits inspect aem_get_node and preview aem_edit_node first. Use the build_page_from_figma and migrate_page prompts for the full workflow.",
  }
);
registerTools(server, cfg, tlsStatus);
registerPrompts(server);
await server.connect(new StdioServerTransport());
console.error(`aem65-page-builder MCP ready → ${cfg.target.url} (writable: ${cfg.allowedRoots.join(", ") || "none"})`);
