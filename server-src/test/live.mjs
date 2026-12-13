// Score previously authored outputs. No mutation tools are called.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

const output = z.object({
  page: z.string(), selector: z.string().min(1),
  seconds: z.number().positive(), interventions: z.number().int().nonnegative(),
});
const cases = z.array(z.object({
  siteRoot: z.string(), mcp: output, independent: output,
  views: z.array(z.object({ width: z.number().int().min(240).max(2560), figmaUrl: z.string().url() })).min(1).max(5),
})).min(1);

export async function benchmark(client, input) {
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.find(c => c.type === "text")?.text;
    if (result.isError || !text) throw new Error(name + " failed " + text);
    return JSON.parse(text);
  }
  const results = [];
  for (const { siteRoot, views, mcp, independent } of cases.parse(input)) {
    const widths = views.map(v => v.width);
    if (new Set(widths).size !== widths.length) throw new Error("Duplicate viewport");
    const pages = new Set([mcp.page, independent.page]);
    if (pages.size === 1 && mcp.selector === independent.selector) throw new Error("Choose distinct outputs");
    let template;
    for (const page of pages) {
      const site = await call("aem_discover_site", { siteRoot, page, widths: [], limit: 1 });
      // A large discovery result is a chunk envelope. Read just the template instead of fetching every component.
      const current = site.resultId
        ? (await call("aem_get_page", { path: page, fields: ["cq:template"] })).values?.["cq:template"]
        : site.template;
      if (typeof current !== "string" || !current.trim()) throw new Error("Missing template for " + page);
      if (template && current !== template) throw new Error("Compare outputs on the same template");
      template = current;
    }
    for (const page of pages) {
      await call("aem_inventory", { page, includeFields: false, includeStyles: false });
      if (!(await call("aem_check_page", { path: page })).ok) throw new Error("Render failed for " + page);
    }
    const references = [];
    for (const view of views) references.push((await call("figma_preview", { url: view.figmaUrl })).captureId);
    async function score({ page, selector, seconds, interventions }) {
      const shots = await call("aem_render", { page, selector, widths, summaryOnly: true });
      const scores = [];
      for (const [i, reference] of references.entries()) {
        const diff = await call("aem_compare_visual", { reference, actual: shots[i].captureId });
        scores.push({ width: widths[i], ...diff });
      }
      return { page, template, seconds, interventions, scores };
    }
    const a = await score(mcp);
    const b = await score(independent);
    results.push({ siteRoot, mcp: a, independent: b, delta: {
      seconds: a.seconds - b.seconds, interventions: a.interventions - b.interventions,
      errors: a.scores.map((s,i) => ({ width: s.width, error: s.error - b.scores[i].error })),
    } });
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.AEM_URL?.trim() || !process.env.FIGMA_TOKEN?.trim() || !process.argv[2])
    throw new Error("Set AEM_URL, AEM credentials and FIGMA_TOKEN and supply a JSON file of paired outputs.");
  const client = new Client({ name: "authoring-benchmark", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../../plugins/aem-page-builder/server/aem-server.mjs", import.meta.url))],
      env: { ...process.env, AEM_ALLOWED_ROOTS: "", AEM_NODE_ROOTS: "", AEM_ALLOW_UPLOADS: "false", AEM_ALLOW_PUBLISH: "false" },
    }));
    console.log(JSON.stringify(await benchmark(client, JSON.parse(readFileSync(process.argv[2], "utf8"))), null, 2));
  } finally {
    await client.close();
  }
}
