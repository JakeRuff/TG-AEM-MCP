import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

function workflow(request: string, guide: string) {
  return { messages: [{ role: "user" as const, content: { type: "text" as const,
    text: request + "\nUse aem_info. Read " + guide +
      ".md and authoring.md via aem_recipes. Review the dry run before applying agreed changes. Follow verification.md for evidence.",
  } }] };
}

export function registerPrompts(server: McpServer) {
  server.registerPrompt(
    "build_page_from_figma",
    {
      title: "Build an AEM page from a Figma frame",
      description: "Workflow: Figma frame (read with the Figma MCP) → inventory → component plan → dry run → write → readback → visual verification.",
      argsSchema: {
        figmaUrl: z.string().describe("Figma URL with node-id"),
        page: z.string().describe("Existing target page, or the path to create"),
        template: z.string().optional().describe("Template path if the page must be created"),
        task: z.string().describe("Task id for receipts and evidence"),
      },
    },
    ({ figmaUrl, page, template, task }) => workflow(
      "Build " + page + " from Figma frame " + figmaUrl + ". Task " + task +
      (template ? ". Requested template " + template : "") +
      ". Read the frame with the Figma MCP server (figma-gateway), not this server: follow design.md", "design")
  );

  server.registerPrompt(
    "migrate_page",
    {
      title: "Migrate an old page to native AEM 6.5 content",
      description: "Workflow: map the old page (content + behaviour) → inventory target → plan → dry run → write → readback → compare.",
      argsSchema: {
        source: z.string().describe("Old AEM page path (on AEM_SOURCE_URL or the target) or a public URL"),
        page: z.string().describe("Target page path"),
        task: z.string(),
      },
    },
    ({ source, page, task }) => workflow(
      "Adapt " + source + " to native content on " + page + ". Task " + task, "transfer")
  );
}
