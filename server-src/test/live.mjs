// Score previously authored outputs. No mutation tools are called.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

const count = z.number().int().nonnegative();
const output = z.object({
  page: z.string(), selector: z.string().min(1),
  seconds: z.number().positive(), interventions: count,
  section: z.string().min(1).optional(),
  requests: count.optional(), responseBytes: count.optional(), aemRequests: count.optional(),
  unnecessaryCssRules: count.optional(),
});
const cases = z.array(z.object({
  siteRoot: z.string(), mcp: output, independent: output,
  views: z.array(z.object({ width: z.number().int().min(240).max(2560), figmaUrl: z.string().url() })).min(1).max(5),
})).min(1);

// Count only component ancestors. JCR storage paths for fields and lists can add extra segments.
function structure(components, section) {
  const nodes = components.filter(c => c.section === section || c.section.startsWith(section + "/"));
  const paths = new Set(nodes.map(c => c.section));
  if (!paths.has(section)) throw new Error("Missing authored component " + section);
  let maxDepth = 0, policyStyles = 0, unresolvedStyles = 0;
  for (const node of nodes) {
    let depth = 1, parent = node.section;
    while (parent !== section) {
      parent = parent.slice(0, parent.lastIndexOf("/"));
      if (paths.has(parent)) depth++;
    }
    maxDepth = Math.max(maxDepth, depth);
    for (const style of node.styles) {
      if (style.startsWith("unknown:")) unresolvedStyles++;
      else policyStyles++;
    }
  }
  return { components: nodes.length, maxDepth, policyStyles, unresolvedStyles };
}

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
    if (!!mcp.section !== !!independent.section) throw new Error("Supply both authored sections or neither");
    if (pages.size === 1 && mcp.section && mcp.section === independent.section) throw new Error("Choose distinct authored sections");
    const structures = new Map();
    let template;
    for (const page of pages) {
      let site = await call("aem_discover_site", { siteRoot, page, widths: [], limit: 1 });
      // Reuse the discovered components. Only fetch large results when comparing authored sections.
      if (mcp.section && site.resultId) {
        let json = site.chunk;
        while (site.nextOffset != null) {
          site = await call("aem_read_result", { resultId: site.resultId, offset: site.nextOffset });
          json += site.chunk;
        }
        site = JSON.parse(json);
      }
      const current = site.resultId
        ? (await call("aem_get_page", { path: page, fields: ["cq:template"] })).values?.["cq:template"]
        : site.template;
      if (typeof current !== "string" || !current.trim()) throw new Error("Missing template for " + page);
      if (template && current !== template) throw new Error("Compare outputs on the same template");
      template = current;
      for (const run of [mcp, independent]) {
        if (run.page === page && run.section) structures.set(run, structure(site.components, run.section));
      }
    }
    for (const page of pages) {
      await call("aem_inventory", { page, includeFields: false, includeStyles: false });
      if (!(await call("aem_check_page", { path: page })).ok) throw new Error("Render failed for " + page);
    }
    const references = [];
    for (const view of views) references.push((await call("figma_preview", { url: view.figmaUrl })).captureId);
    async function score(run) {
      const { page, selector } = run;
      const shots = await call("aem_render", { page, selector, widths, summaryOnly: true });
      const scores = [];
      for (const [i, reference] of references.entries()) {
        const diff = await call("aem_compare_visual", { reference, actual: shots[i].captureId });
        scores.push({ width: widths[i], ...diff });
      }
      return { ...run, template, ...structures.get(run), scores };
    }
    const a = await score(mcp);
    const b = await score(independent);
    const delta = {};
    for (const key of Object.keys(a)) {
      if (typeof a[key] === "number" && typeof b[key] === "number") delta[key] = a[key] - b[key];
    }
    delta.errors = a.scores.map((s,i) => ({ width: s.width, error: s.error - b.scores[i].error }));
    results.push({ siteRoot, mcp: a, independent: b, delta });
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
