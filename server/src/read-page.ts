import { z } from "zod";
import type { AemClient } from "./aem.js";
import { resourceTypes, trimJcr } from "./jcr.js";
import { relativePath } from "./sites.js";

export const pageRead = z.object({
  path: z.string().describe("Page path, e.g. /content/site/en/home"),
  raw: z.boolean().default(false).describe("Keep authoring metadata such as jcr:lastModified"),
  full: z.boolean().default(false).describe("Return the whole tree even when large, instead of an outline"),
  section: relativePath.optional().describe("Exact subtree below jcr:content"),
  fields: z.array(relativePath).min(1).max(100).optional().describe("Only these property paths relative to section. Slash paths return flat keys."),
  depth: z.number().int().min(0).max(30).optional().describe("Levels below section to read"),
});

export async function readPage(client: AemClient, args: z.infer<typeof pageRead>) {
  const { section, fields, raw, depth, full } = args;
  const path = args.path.replace(/\.html$/, "").replace(/\/jcr:content.*$/, "");
  const root = path + "/jcr:content" + (section ? "/" + section : "");
  const required = fields && Math.max(...fields.map(field => field.split("/").length - 1));
  if (required !== undefined && depth !== undefined && depth < required) throw Error("Increase depth to include the requested properties.");
  const result = await client.getJson(root, depth ?? required ?? "infinity");
  const content = raw ? result : trimJcr(result);
  if (fields) {
    const values: Record<string, unknown> = Object.create(null);
    const missing = [];
    for (const field of fields) {
      const v = field.split("/").reduce((n, k) => n && typeof n === "object" && Object.hasOwn(n, k) ? n[k] : undefined, content);
      if (v === undefined) missing.push(field);
      else if (v && typeof v === "object" && !Array.isArray(v)) throw Error("Use section for child node " + field);
      else values[field] = v;
    }
    return { path, section, values, missing };
  }
  if (full || raw || depth !== undefined || JSON.stringify(content).length <= 6000)
    return { path, section, resourceTypes: [...resourceTypes(content)], content };
  const outline: [string, string][] = [];
  let total = 0;
  function visit(node: any, rel: string) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    if (node["sling:resourceType"]) {
      total++;
      if (outline.length < 40) outline.push([rel, node["sling:resourceType"]]);
    }
    for (const [key, child] of Object.entries(node)) visit(child, rel ? rel + "/" + key : key);
  }
  visit(content, section ?? "");
  return { path, section, total, outline, omitted: total - outline.length,
    next: "Use section, depth or fields for selected values, or full:true for the entire tree." };
}
