import { AuthorSession, checkHtml, type Checks } from "./session.js";
import { pageRead, readPage } from "./read-page.js";
import { markupChecks } from "./markup.js";
import { Batch } from "./batch.js";
import { Correction, correction } from "./correction.js";
import { load } from "cheerio";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AemClient, AemError } from "./aem.js";
import type { Config } from "./config.js";
import { ComponentRegistry, FieldSchema } from "./dialog.js";
import { PolicyResolver } from "./policy.js";
import { NodeEditor, nodeChanges } from "./node-edit.js";
import { Sites, scope, pagePath, relativePath } from "./sites.js";
import { applyPreview, previewChanges, Visual, shot, widths, captureId } from "./visual.js";
import { getDeep } from "./plan.js";
import { Builder, digest, rows } from "./build.js";
import { FigmaClient, parseFigmaUrl, simplify } from "./figma.js";
import { extractLegacyPage } from "./legacy.js";
import { mapPage } from "./migrate.js";
import { nodeName, resourceTypes, trimJcr } from "./jcr.js";
import { policyGroups, policyQuery } from "./toolkit.js";

const MAX_CHARS = 90_000;

function fail(e: unknown) {
  const msg = e instanceof AemError ? `${e.message}${e.body ? `\n${e.body}` : ""}` : e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text: `ERROR: ${msg}` }], isError: true };
}
const instanceArg = z.enum(["target", "source"]).default("target").describe("'target' = the AEM 6.5 author you build in; 'source' = an older AEM to migrate from (read-only, AEM_SOURCE_URL)");
const dryRunArg = z.boolean().default(true).describe("Default true: validate and report only. Pass false to write, after the dry run is clean and the change is in the user's scope.");
const taskArg = z.string().default("default").describe("Task id; receipts and evidence are stored under <AEM_TASK_DIR>/<task>/");

/**
 * Short field signature for inventories, e.g. "type:select[h1|h2]" or "actions:multifield{link!,text!}".
 * "!" = required, "!?" = required only in some dialog states, "~" after options = the policy may narrow them.
 */
function sig(f: FieldSchema): string {
  let s = `${f.property}:${f.widget}`;
  if (f.required) s += f.conditional ? "!?" : "!";
  if (f.runtimeBinding) s += "[from " + f.runtimeBinding + "]";
  else if (f.options) s += `[${f.options.map((o) => o.value).join("|")}]${f.dynamicOptions ? "~" : ""}`;
  else if (f.dynamicOptions) s += "[options from policy]";
  if (f.subfields) {
    const parts = f.subfields.map(x => {
      if (x.options || x.runtimeBinding || x.subfields || x.dynamicOptions) return sig(x);
      return x.property + (x.required ? x.conditional ? "!?" : "!" : "");
    });
    s += "{" + parts.join(",") + "}";
  }
  return s;
}

/** QueryBuilder returns relative p.properties nested ({"jcr:content":{"metadata":{…}}}); older setups flat. Read either. */
function hitProp(hit: any, rel: string): unknown {
  if (hit?.[rel] !== undefined) return hit[rel];
  return rel.split("/").reduce((n: any, k) => (n && typeof n === "object" ? n[k] : undefined), hit);
}

export function registerTools(server: McpServer, cfg: Config, tlsStatus = "default") {
  const target = new AemClient(cfg.target, { allowedRoots: cfg.allowedRoots }, "target");
  const source = cfg.source ? new AemClient(cfg.source, undefined, "source") : undefined;
  const registry = new ComponentRegistry(target);
  const policies = new PolicyResolver(target);
  const isPanel = (chain: string[]) => chain.some(rt => /^core\/wcm\/components\/(accordion|tabs|carousel)\//.test(rt));
  const builder = new Builder(target, registry, policies, cfg.taskDir, cfg.limits);
  const inventories = new Map<string, object>();
  let expires = Date.now() + 120000;
  function refresh() {
    inventories.clear();
    registry.clear();
    policies.clear();
    expires = Date.now() + 120000;
  }
  const session = new AuthorSession(builder, target, refresh);
  const editor = new NodeEditor(new AemClient(cfg.target, { allowedRoots: cfg.nodeRoots }), builder, refresh);
  const figma = new FigmaClient(cfg.figmaToken);
  const pick = (i: "target" | "source") => {
    if (i === "source") {
      if (!source) throw new Error("No source AEM configured. Set AEM_SOURCE_URL and its credentials.");
      return source;
    }
    return target;
  };

  // Keep large results local to this server so fetching the rest never repeats a write.
  const results = new Map<string, string>();
  const chunkSize = 32_000;
  function chunk(resultId: string, offset: number) {
    const text = results.get(resultId);
    if (!text) throw new Error("Result expired. For writes inspect the page and receipts before retrying.");
    if (offset >= text.length) throw new Error("Offset is beyond the end of this result.");
    const end = offset + chunkSize;
    return {
      resultId, offset, totalChars: text.length, chunk: text.slice(offset, end),
      nextOffset: end < text.length ? end : null,
      instructions: "Call aem_read_result with resultId and nextOffset as offset until null. Concatenate chunks in order.",
    };
  }

  function wrap<A>(fn: (args: A) => Promise<unknown>, allowChunking = true) {
    return async (args: A) => {
      try {
        if (Date.now() >= expires) refresh();
        const data = await fn(args);
        let text = typeof data === "string" ? data : JSON.stringify(data);
        if (allowChunking && text.length > MAX_CHARS) {
          const resultId = randomUUID();
          if (results.size >= 4) results.delete(results.keys().next().value!);
          results.set(resultId, text);
          text = JSON.stringify(chunk(resultId, 0));
        }
        return { content: [{ type: "text" as const, text }] };
      } catch (e) {
        return fail(e);
      }
    };
  }

  server.registerTool("aem_policy_groups", {
    description: "Read all template mappings for a resource type, grouped by container. Includes policy paths, style IDs, labels and CSS classes. For a specific authored node use aem_inspect_styles.",
    inputSchema: policyQuery,
  }, wrap(({ page, component }: { page: string; component: string }) => policyGroups(policies, page, component)));

  server.registerTool(
    "aem_read_result",
    {
      title: "Continue a large tool result",
      description: "Read the next chunk of one of the last four large results in this session without repeating the original action.",
      inputSchema: { resultId: z.string(), offset: z.number().int().nonnegative() },
    },
    wrap(async ({ resultId, offset }: { resultId: string; offset: number }) => chunk(resultId, offset), false)
  );

  server.registerTool(
    "aem_get_node",
    {
      title: "Inspect an existing target node",
      description: "Read direct properties and child names for an exact JCR path, including policies and DAM metadata.",
      inputSchema: { path: z.string() },
    },
    wrap(async ({ path }: { path: string }) => editor.inspect(path))
  );

  server.registerTool(
    "aem_edit_node",
    {
      title: "Preview or apply direct property changes",
      description: "Edit an existing node under AEM_NODE_ROOTS. Use only on the exact path requested. Show the diff and shared impact. Apply the same task, path and set with dryRun:false and the one-use previewId within ten minutes. Use string arrays for multi-value properties. No child edits or deletions.",
      inputSchema: {
        path: z.string(), task: taskArg, set: nodeChanges, dryRun: dryRunArg, previewId: z.string().optional(),
      },
    },
    wrap(async (args: Parameters<NodeEditor["edit"]>[0]) => {
      if (!cfg.nodeRoots.some((root) => args.path === root || args.path.startsWith(root + "/"))) {
        throw new AemError("Direct edits require a path inside AEM_NODE_ROOTS (Direct node edit paths).");
      }
      return editor.edit(args);
    })
  );

  const visual = new Visual(target, join(cfg.taskDir, "captures"));
  const sites = new Sites(target, policies, registry, builder, cfg.taskDir, visual);
  visual.keep = () => sites.referencedCaptures();
  const section = { page: pagePath, section: relativePath };
  const writeOptions = { task: taskArg, dryRun: dryRunArg };

  server.registerTool("aem_discover_site", {
    description: "Inspect an approved siteRoot and representative page. Get same-site page candidates, template, policies, authored patterns and DAM folders.",
    inputSchema: { ...scope, widths: z.array(shot.width).max(4).default([1440, 390]).describe("Discover computed brand conventions. Use [] for repository only."), limit: z.number().int().min(1).max(100).default(20) },
  }, wrap((args: Parameters<Sites["discover"]>[0]) => sites.discover(args)));

  server.registerTool("aem_learn_patterns", {
    description: "Index approved references under siteRoot using the page template. Defaults to the page itself. Optionally pair authored section paths with rendered CSS selectors and widths to remember screenshots and computed styles.",
    inputSchema: { ...scope, references: z.array(pagePath).max(20).default([]),
      samples: z.array(z.object({ ...section, selector: z.string().min(1), width: shot.width })).max(10).default([]) },
  }, wrap((args: Parameters<Sites["learn"]>[0]) => sites.learn(args)));

  const previewFrame = async (url: string, nodeId?: string, scale = 1) => {
    const parsed = parseFigmaUrl(url);
    const id = nodeId ?? parsed.nodeId;
    if (!id) throw new Error("Choose a frame or section with nodeId or a node-id URL.");
    const images = await figma.imageUrls(parsed.fileKey, [id], "png", scale);
    if (!images[id]) throw new Error(`Figma could not render ${id}. Choose a visible section.`);
    const { data } = await figma.download(images[id]);
    if (data.length > 4_000_000) throw new Error("Preview exceeds 4 MB. Choose a smaller section or lower scale.");
    if (!Buffer.from(data.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("Figma returned an invalid PNG.");
    return { data, captureId: visual.save(data) };
  };

  server.registerTool("aem_find_similar", {
    description: "Find learned sections by keywords from a mockup, component names, child types, headings and styles within this site's template and policy profile. Supply figmaUrl or reference capture ID to rank visual samples by pixel difference.",
    inputSchema: { ...scope, query: z.string().default(""), figmaUrl: z.string().optional(), reference: captureId.optional(), limit: z.number().int().min(1).max(20).default(5) },
  }, wrap(async (args: Parameters<Sites["find"]>[0] & { figmaUrl?: string }) => {
    if (args.figmaUrl && args.reference) throw new Error("Choose figmaUrl or reference.");
    const reference = args.figmaUrl ? (await previewFrame(args.figmaUrl)).captureId : args.reference;
    return { ...await sites.find({ ...args, reference }), reference };
  }));

  server.registerTool("aem_clone_section", {
    description: "Rebuild a same-site reference section (relative to jcr:content) under target page/parent. Overrides apply to root dialog fields. Review the dry-run tree, omissions, links and assets. Apply the same request within ten minutes. Copies dialog fields, component children and standard responsive grid settings.",
    inputSchema: { ...scope, ...writeOptions, reference: pagePath, section: relativePath, parent: relativePath,
      fields: z.record(z.string(), z.unknown()).default({}) },
  }, wrap((args: Parameters<Sites["clone"]>[0]) => sites.clone(args)));

  server.registerTool("aem_render", {
    description: "Capture a unique wrapper in isolated Chrome. Optional preview edits affect only the capture. Use atWidths for responsive variants, open for native details, plain leaf text and kebab-case CSS. includeBaseline pairs original and proposed PNGs in report order.",
    inputSchema: {
      page: pagePath, selector: shot.selector, widths, preview: previewChanges.optional(),
      includeBaseline: z.boolean().default(false),
      summaryOnly: z.boolean().default(false).describe("Return capture IDs and wrapper metrics without PNG payloads."),
    },
  }, async ({ page, selector, widths, summaryOnly, preview, includeBaseline }) => {
    try {
      if (includeBaseline && !preview) throw new Error("includeBaseline requires preview edits.");
      if (preview?.some(edit => edit.atWidths?.some(w => !widths.includes(w))))
        throw new Error("Every atWidths value must be in widths.");
      return await visual.browser(page, async open => {
        const images: { type: "image"; mimeType: string; data: string }[] = [];
        const reports: unknown[] = [];
        for (const width of widths) {
          const tab = await open(width);
          const edits = preview?.filter(edit => !edit.atWidths || edit.atWidths.includes(width)) ?? [];
          const capture = async (previewOnly: boolean) => {
            const { data, ...report } = await visual.capture(tab, selector);
            reports.push({ ...report, previewOnly, metrics: summaryOnly ? report.metrics.slice(0, 1) : report.metrics,
              captureId: visual.save(data) });
            if (!summaryOnly) images.push({ type: "image", mimeType: "image/png", data: Buffer.from(data).toString("base64") });
          };
          if (includeBaseline && edits.length) await capture(false);
          if (edits.length) await applyPreview(tab, edits);
          await capture(edits.length > 0);
          await tab.close();
        }
        return { content: [{ type: "text" as const, text: JSON.stringify(reports) }, ...images] };
      });
    } catch (error) { return fail(error); }
  });

  server.registerTool("aem_compare_visual", {
    description: "Compare two same-scale PNG capture IDs from figma_preview or aem_render. Lower error is better. Size differences count as mismatches.",
    inputSchema: { reference: captureId, actual: captureId },
  }, wrap(async ({ reference, actual }: { reference: string; actual: string }) => visual.compare(reference, actual)));

  server.registerTool("aem_inspect_styles", {
    description: "Resolve current style IDs for an authored section relative to jcr:content. Supply its CSS selector to measure actual computed styles.",
    inputSchema: { ...section, selector: z.string().optional(), width: shot.width },
  }, wrap(async ({ page, section, selector, width }: { page: string; section: string; selector?: string; width: number }) => {
    const detail = await sites.describe(page, section);
    if (!selector) return detail;
    const { metrics } = await visual.browser(page, async open => visual.capture(await open(width), selector));
    return { ...detail, metrics };
  }));

  server.registerTool("aem_snapshot", {
    description: "Save a local before-image of an existing authored component. Supply its snapshotId with the subsequent update receipt to verify the rollback baseline.",
    inputSchema: { ...section, task: taskArg },
  }, wrap(async ({ page, section, task }: { page: string; section: string; task: string }) => {
    const path = page + "/jcr:content/" + section;
    const snapshot = trimJcr(await target.getJson(path, "infinity"));
    const receipt = builder.newReceipt("snapshot", task, page);
    receipt.nodes.push({ path, snapshot, intended: {}, status: "unknown" });
    receipt.readback.ok = true;
    return { snapshotId: receipt.id, file: builder.saveReceipt(receipt), path };
  }));

  server.registerTool("aem_rollback", {
    description: "Undo a build or verified component update by receipt. Optionally check a single component snapshot. Changed values are skipped. Preview first.",
    inputSchema: { ...writeOptions, receiptId: z.string(), snapshotId: z.string().optional() },
  }, wrap(async (args: { task: string; dryRun: boolean; receiptId: string; snapshotId?: string }) => {
    const receipt = builder.loadReceipt(args.task, args.receiptId);
    if (receipt.target !== target.cfg.url) throw new Error("Receipt belongs to a different instance.");
    if (receipt.kind === "build") return builder.remove(args.task, receipt.id, args.dryRun);
    if (receipt.kind !== "update" || !receipt.readback.ok || !receipt.updates) throw new Error("Need a verified update or build receipt.");
    const snapshot = args.snapshotId ? builder.loadReceipt(args.task, args.snapshotId) : undefined;
    const changes = receipt.updates.map(entry => {
      const set: Record<string, { expected: unknown; value: unknown }> = {};
      let styles;
      if (snapshot && (snapshot.kind !== "snapshot" || snapshot.target !== receipt.target || snapshot.nodes[0].path !== entry.path)) {
        throw new Error("Snapshot belongs to another component.");
      }
      for (const [key, expected] of Object.entries(entry.after)) {
        const value = entry.before[key] ?? null;
        if (snapshot) {
          const raw = getDeep(snapshot.nodes[0].snapshot, key);
          const original = key === "cq:styleIds" ? [raw ?? []].flat() : raw && typeof raw === "object" && !Array.isArray(raw) ? rows(raw) : raw ?? null;
          if (JSON.stringify(original) !== JSON.stringify(value)) throw new Error("Snapshot differs from the pre-update value.");
        }
        if (key === "cq:styleIds") styles = { expected: expected as string[], value: value as string[] };
        else set[key] = { expected, value };
      }
      return { path: entry.path, set, styles };
    });
    return builder.update(receipt.page, changes, args);
  }));

  const corrector = new Correction(visual, sites, policies, builder);
  server.registerTool("aem_auto_correct", {
    description: "Trial policy styles on a unique wrapper. Include matching otherViews for responsive layouts. Preview first. Apply the same request within ten minutes with approvedStyles set to best.ids. Rechecks each saved view.",
    inputSchema: { ...correction.shape, ...writeOptions },
  }, wrap((args: Parameters<Correction["run"]>[0]) => corrector.run(args)));

  // ------------------------------------------------------------------ discovery

  server.registerTool(
    "aem_info",
    {
      title: "Connection and guardrails",
      description: "Check the AEM connection(s) and show the server's write boundaries (writable roots, uploads, publishing) and task directory. Call first.",
      inputSchema: {},
    },
    wrap(async () => {
      const check = async (c?: AemClient) => {
        if (!c) return "not configured";
        try {
          await c.getJson("/content", 0);
          return `ok (${c.cfg.url})`;
        } catch (e: any) {
          return `FAILED: ${e.message}`;
        }
      };
      return {
        target: await check(target),
        source: await check(source),
        figma: cfg.figmaToken ? "REST token set" : "optional token absent",
        certificates: tlsStatus,
        browser: visual.executablePath() ?? "Set AEM_CHROME_PATH or use an available external browser for visual checks.",
        recipesAvailable: !!cfg.recipesDir && existsSync(cfg.recipesDir),
        writableRoots: cfg.allowedRoots.length ? cfg.allowedRoots : "NONE — standard authoring disabled until AEM_ALLOWED_ROOTS is set",
        uploads: cfg.allowUploads,
        publish: cfg.allowPublish,
        nodeRoots: cfg.nodeRoots,
        policyWrites: cfg.nodeRoots.length ? "aem_edit_node within nodeRoots only" : "Set AEM_NODE_ROOTS to enable direct edits",
        taskDir: cfg.taskDir,
        recipes: cfg.recipesDir ?? "none (set AEM_RECIPES_DIR)",
        limits: cfg.limits,
      };
    })
  );

  server.registerTool(
    "aem_inventory",
    {
      title: "What this page supports",
      description: "List container paths and deduplicated allowed types. Scope to container or types for fields and styles. Pass knownId to skip unchanged results, refresh after external changes.",
      inputSchema: {
        page: z.string(), container: relativePath.optional(), types: z.array(z.string().min(1)).min(1).max(100).optional(),
        includeFields: z.boolean().optional(), includeStyles: z.boolean().optional(),
        knownId: z.string().optional(), refresh: z.boolean().default(false),
      },
    },
    wrap(async (args: { page: string; container?: string; types?: string[]; includeFields?: boolean; includeStyles?: boolean; knownId?: string; refresh: boolean }) => {
      const { page, container, types, includeFields = !!types, includeStyles = !!types } = args;
      if (args.refresh) refresh();
      const ctx = await policies.pageContext(page, container ? container.split("/").length + 1 : "infinity");
      const key = digest([policies.generation, ctx, container, types, includeFields, includeStyles]);
      const cached = inventories.get(key);
      const respond = (data: object) => {
        const inventoryId = digest(data);
        return args.knownId === inventoryId ? { page, inventoryId, unchanged: true } : { inventoryId, ...data };
      };
      if (cached) return respond(cached);
      const containers: any[] = [];
      const allowedSets: Record<string, string[]> = {};
      const setKeys = new Map<string, string>();
      const stylePolicies: Record<string, any> = {};
      const policyKeys = new Map<string, string>(); // policy path → short key ("" = nothing to show)
      const components: Record<string, any> = {};

      const walk = async (node: any, rel: string) => {
        for (const [k, v] of Object.entries<any>(node)) {
          if (!v || typeof v !== "object" || Array.isArray(v)) continue;
          const r = rel ? `${rel}/${k}` : k;
          if (container && r !== container && !container.startsWith(r + "/")) continue;
          const rt = v["sling:resourceType"];
          const c = typeof rt === "string" ? await registry.component(rt) : null;
          if (c?.isContainer && (!container || r === container)) {
            const pol = await policies.policyFor(ctx, r, rt);
            const childPolicy = await policies.childPolicy(ctx, r, pol, isPanel(c.chain));
            const allowed = childPolicy ? await policies.allowedComponents(childPolicy.node) : null;
            const entry: any = { rel: r, resourceType: rt, children: Object.keys(v).filter((x) => v[x] && typeof v[x] === "object" && !Array.isArray(v[x])), policy: pol?.path ?? null };
            if (childPolicy && childPolicy !== pol) entry.allowedChildrenPolicy = childPolicy.path;
            if (!allowed) entry.allowed = ctx.editable ? "unknown (no policy mapping found here: none exists, or the AEM account cannot read the template's policies)" : "unknown (static template)";
            else {
              const selected = types ? allowed.resourceTypes.filter(t => types.includes(t)) : allowed.resourceTypes;
              const sigKey = selected.join("|");
              if (!setKeys.has(sigKey)) {
                setKeys.set(sigKey, `set${setKeys.size + 1}`);
                allowedSets[setKeys.get(sigKey)!] = selected;
              }
              entry.allowedSet = setKeys.get(sigKey);
              if (allowed.groups.length) entry.allowedGroups = allowed.groups;
              const styles: Record<string, string> = {};
              if (includeFields || includeStyles) for (const art of selected) {
                const info = await registry.component(art);
                if (!info) {
                  components[art] ??= { error: "listed in the policy but not deployed" };
                  continue;
                }
                if (!components[art]) {
                  const e: any = { title: info.title, group: info.group, container: info.isContainer || undefined };
                  if (isPanel(info.chain)) e.panels = "check the panel policy for allowed items; use Containers when unmapped and supply panelTitle";
                  if (includeFields) e.fields = (await registry.fields(art)).map(sig);
                  components[art] = e;
                }
                if (!includeStyles) continue;
                // policy of a component an author would add to this container
                const cp = await policies.policyFor(ctx, `${r}/__new__`, art);
                if (!cp) continue;
                if (!policyKeys.has(cp.path)) {
                  const groups = policies.styleGroups(cp.node);
                  const settings = policies.settings(cp.node);
                  if (!groups.length && !Object.keys(settings).length) {
                    policyKeys.set(cp.path, "");
                  } else {
                    const key = `p${Object.keys(stylePolicies).length + 1}`;
                    policyKeys.set(cp.path, key);
                    stylePolicies[key] = { path: cp.path, title: cp.node["jcr:title"], styles: groups.map((g) => ({ group: g.label, multiple: g.multiple, options: g.styles.map((st) => `${st.label} (${st.classes})`) })), settings: Object.keys(settings).length ? settings : undefined };
                  }
                }
                if (policyKeys.get(cp.path)) styles[art] = policyKeys.get(cp.path)!;
              }
              if (Object.keys(styles).length) entry.stylePolicy = styles;
            }
            containers.push(entry);
          }
          await walk(v, r);
        }
      };
      await walk(ctx.content, "");
      if (container && !containers.length) throw Error("Container not found: " + container);
      const data = { page: ctx.page, template: ctx.template, editableTemplate: ctx.editable, containers, allowedSets,
        selectedTypes: types, components, stylePolicies: includeStyles ? stylePolicies : undefined };
      if (inventories.size >= 8) inventories.delete(inventories.keys().next().value!);
      inventories.set(key, data);
      return respond(data);
    })
  );

  server.registerTool(
    "aem_get_component",
    {
      title: "Component details",
      description:
        "Dialog schema for one component (use fields to select names, includeExample:true to load example content) (labels, options, multifield subfields, tabs, conditional and policy-driven fields), its super-type chain, and real usages. Set exampleRoot to the relevant brand or reference page and exampleLimit for several variants. With a page: the policy, styles and settings that apply in the given container, plus every other container where the template maps a different policy for it.",
      inputSchema: {
        resourceType: z.string(),
        page: z.string().optional().describe("Page whose template policies to read"),
        container: z.string().optional().describe("Container relative to jcr:content, e.g. 'root/container'. Without it, every mapping in the template is listed."),
        fields: z.array(relativePath).min(1).max(100).optional(),
        includeExample: z.boolean().optional(),
        exampleRoot: z.string().regex(/^\/content(?:\/[^/]+)*$/).optional().describe("Defaults to the supplied page, or /content without a page."),
        exampleLimit: z.number().int().min(1).max(5).default(1),
      },
    },
    wrap(async ({ resourceType, page, container, fields, includeExample, exampleRoot, exampleLimit }: { fields?: string[]; resourceType: string; page?: string; container?: string; includeExample?: boolean; exampleRoot?: string; exampleLimit: number }) => {
      const info = await registry.component(resourceType);
      if (!info) throw new AemError(`Component not deployed: ${resourceType}`);
      const argsExampleRoot = exampleRoot;
      const allFields = await registry.fields(resourceType);
      const out: any = { ...info, fields: fields ? allFields.filter(f => fields.includes(f.property)) : allFields };
      if (fields) out.missingFields = fields.filter(name => !allFields.some(f => f.property === name));
      if (page) {
        const ctx = await policies.pageContext(page);
        exampleRoot ??= ctx.page;
        const describe = async (rel: string) => {
          const pol = await policies.policyFor(ctx, `${rel}/__new__`, info.resourceType);
          const d: any = { container: rel, policy: pol?.path ?? null };
          if (pol) Object.assign(d, { title: pol.node["jcr:title"], styles: policies.styleGroups(pol.node), settings: policies.settings(pol.node) });
          if (info.isContainer) {
            const childPolicy = await policies.childPolicy(ctx, `${rel}/__new__`, pol, isPanel(info.chain));
            if (childPolicy) {
              d.allowedChildren = await policies.allowedComponents(childPolicy.node);
              if (childPolicy !== pol) d.allowedChildrenPolicy = childPolicy.path;
            }
          }
          return d;
        };
        if (container) out.policy = await describe(container.replace(/^jcr:content\/?/, "").replace(/\/$/, ""));
        else out.policies = await Promise.all((await policies.mappingsFor(ctx, info.resourceType)).map((m) => describe(m.container)));
      }
      if (includeExample ?? (exampleLimit > 1 || !!argsExampleRoot)) {
        exampleRoot ??= "/content";
        try {
          const q = await target.queryBuilder({
            path: exampleRoot, property: "sling:resourceType", "property.value": info.resourceType, "p.limit": String(exampleLimit),
          });
          const examples = [];
          for (const hit of q.hits ?? []) {
            const path = hit.path ?? hit["jcr:path"];
            if (!path) continue;
            try {
              const content = trimJcr(await target.getJson(path, "infinity"));
              examples.push({ path, content });
            } catch (error) {
              examples.push({ path, error: String(error) });
            }
          }
          out.example = examples[0] ?? `no existing usage under ${exampleRoot}`;
          if (exampleLimit > 1) out.examples = examples;
        } catch (error) {
          out.example = { error: String(error) };
        }
      }
      return out;
    })
  );

  server.registerTool(
    "aem_list_templates",
    {
      title: "List page templates",
      description: "List editable templates under a /conf root (with status). Use a template path in aem_create_page.",
      inputSchema: { confRoot: z.string().describe("e.g. /conf/example") },
    },
    wrap(async ({ confRoot }: { confRoot: string }) => {
      const tpl = await target.getJson(`${confRoot}/settings/wcm/templates`, 3);
      return Object.entries<any>(tpl)
        .filter(([, n]) => n && typeof n === "object" && n["jcr:content"])
        .map(([name, n]) => ({ path: `${confRoot}/settings/wcm/templates/${name}`, title: n["jcr:content"]["jcr:title"], status: n["jcr:content"].status }));
    })
  );

  server.registerTool(
    "aem_list_pages",
    {
      title: "List child pages",
      description: "List child pages of a page (one level).",
      inputSchema: { path: z.string(), instance: instanceArg },
    },
    wrap(async ({ path, instance }: { path: string; instance: "target" | "source" }) => {
      const node = await pick(instance).getJson(path, 2);
      return Object.entries<any>(node)
        .filter(([, v]) => v?.["jcr:primaryType"] === "cq:Page")
        .map(([k, v]) => ({ path: `${path}/${k}`, title: v["jcr:content"]?.["jcr:title"], template: v["jcr:content"]?.["cq:template"] }));
    })
  );

  server.registerTool(
    "aem_get_page",
    {
      title: "Read a page's content tree",
      description: "Read a page or subtree. Large trees return an outline unless full:true. Select fields for exact values.",
      inputSchema: { ...pageRead.shape, instance: instanceArg },
    },
    wrap(async (args: z.infer<typeof pageRead> & { instance: "target" | "source" }) => readPage(pick(args.instance), args))
  );

  server.registerTool(
    "aem_map_page",
    {
      title: "Map an existing AEM page (migration)",
      description:
        "Compact map of an existing page for migration: each component's path, resource type and authored properties, forms kept in full (field names, service config), and Experience Fragments expanded one level. Captures behaviour that visual inspection misses.",
      inputSchema: { path: z.string(), instance: instanceArg, expandFragments: z.boolean().default(true), task: taskArg.optional() },
    },
    wrap(async ({ path, instance, expandFragments, task }: { path: string; instance: "target" | "source"; expandFragments: boolean; task?: string }) => {
      const map = await mapPage(pick(instance), path, expandFragments);
      if (task) (map as any).savedTo = builder.saveEvidence(task, `legacy-map-${nodeName(path)}.json`, map);
      return map;
    })
  );

  server.registerTool(
    "aem_find_assets",
    {
      title: "Find existing DAM assets",
      description: "Search DAM folders for existing assets (path, format, dimensions). Prefer existing brand assets over uploads.",
      inputSchema: {
        roots: z.array(z.string()).min(1).describe("e.g. ['/content/dam/example']"),
        text: z.string().optional().describe("Full-text / file-name search"),
        mimePrefix: z.string().optional().describe("e.g. 'image/'"),
        limit: z.number().int().min(1).max(200).default(40),
      },
    },
    wrap(async ({ roots, text, mimePrefix, limit }: { roots: string[]; text?: string; mimePrefix?: string; limit: number }) => {
      const out: any[] = [];
      for (const root of roots) {
        const params: Record<string, string> = {
          path: root,
          type: "dam:Asset",
          "p.limit": String(limit),
          "p.hits": "selective",
          "p.properties": "jcr:path jcr:content/metadata/dc:format jcr:content/metadata/tiff:ImageWidth jcr:content/metadata/tiff:ImageLength jcr:content/metadata/dc:title",
          orderby: "@jcr:content/jcr:lastModified",
          "orderby.sort": "desc",
        };
        if (text) params.fulltext = text;
        if (mimePrefix) {
          params["property"] = "jcr:content/metadata/dc:format";
          params["property.value"] = `${mimePrefix}%`;
          params["property.operation"] = "like";
        }
        const r = await target.queryBuilder(params);
        for (const h of r.hits ?? [])
          out.push({
            path: h["jcr:path"] ?? h.path,
            format: hitProp(h, "jcr:content/metadata/dc:format"),
            width: hitProp(h, "jcr:content/metadata/tiff:ImageWidth"),
            height: hitProp(h, "jcr:content/metadata/tiff:ImageLength"),
            title: hitProp(h, "jcr:content/metadata/dc:title"),
          });
      }
      return out;
    })
  );

  server.registerTool(
    "aem_query",
    {
      title: "QueryBuilder (read-only)",
      description: "Run a read-only QueryBuilder query.",
      inputSchema: { params: z.record(z.string(), z.string()), instance: instanceArg },
    },
    wrap(async ({ params, instance }: { params: Record<string, string>; instance: "target" | "source" }) => pick(instance).queryBuilder({ "p.limit": "50", ...params }))
  );

  server.registerTool(
    "aem_recipes",
    {
      title: "AEM workflow guides",
      description: "Read bundled AEM workflows. Without names, lists them with the index. Recipes are knowledge aids; live inventory and policies decide what is supported.",
      inputSchema: { names: z.array(z.string()).optional().describe("Relative file names, e.g. ['discovery.md', 'preview.md']") },
    },
    wrap(async ({ names }: { names?: string[] }) => {
      if (!cfg.recipesDir || !existsSync(cfg.recipesDir)) return { recipes: [], guidance: "Use aem_inventory and approved same-site references. Local recipes are optional." };
      const dir = cfg.recipesDir;
      const all: string[] = [];
      const walk = (d: string) => {
        for (const entry of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, entry.name);
          if (entry.isDirectory()) walk(p);
          else if (entry.isFile() && entry.name.endsWith(".md")) all.push(relative(dir, p).replaceAll("\\", "/"));
        }
      };
      walk(dir);
      if (!names?.length) {
        const index = all.find((f) => /^readme\.md$/i.test(f));
        return { recipes: all, index: index ? readFileSync(join(dir, index), "utf8") : undefined };
      }
      return Object.fromEntries(
        names.map((n) => {
          const match = all.find((f) => f === n || f.endsWith(`/${n}`) || f === `${n}.md` || f.endsWith(`/${n}.md`));
          return [n, match ? readFileSync(join(dir, match), "utf8") : `not found (available: ${all.join(", ")})`];
        })
      );
    })
  );

  // ------------------------------------------------------------------ writes

  server.registerTool(
    "aem_create_page",
    {
      title: "Create a page from a template",
      description: "Create a page via WCMCommand so the template's structure and initial content apply. Dry run by default.",
      inputSchema: { parentPath: z.string(), name: z.string(), title: z.string(), template: z.string(), dryRun: dryRunArg, task: taskArg },
    },
    wrap(async ({ parentPath, name, title, template, dryRun, task }: { parentPath: string; name: string; title: string; template: string; dryRun: boolean; task: string }) => {
      const label = nodeName(name);
      const pagePath = `${parentPath}/${label}`;
      target.assertWritable(pagePath);
      const errors: string[] = [];
      if (!(await target.exists(parentPath))) errors.push(`Parent not found: ${parentPath}`);
      if (await target.exists(pagePath)) errors.push(`Page already exists: ${pagePath}`);
      if (!(await target.exists(template))) errors.push(`Template not found: ${template}`);
      if (dryRun || errors.length) return { dryRun: true, valid: !errors.length, errors, wouldCreate: pagePath, template };
      await target.postForm("/bin/wcmcommand", { cmd: "createPage", parentPath, label, title, template });
      if (!(await target.exists(pagePath))) throw new AemError(`AEM accepted the request but ${pagePath} does not exist (template may not be allowed under this parent).`);
      const receipt = builder.newReceipt("page", task, pagePath);
      receipt.nodes = [{ path: pagePath, intended: { title, template }, status: "created" }];
      receipt.readback.ok = true;
      const file = builder.saveReceipt(receipt);
      return { created: pagePath, receipt: { task, id: receipt.id, file }, editorUrl: `${cfg.target.url}/editor.html${pagePath}.html`, next: "Run aem_inventory on the new page." };
    })
  );

  const planComponent: z.ZodType<any> = z.lazy(() =>
    z
      .object({
        type: z.string().describe("Short name allowed in the container (e.g. 'title') or full resource type"),
        name: z.string().optional(),
        styles: z.array(z.string()).optional().describe("Policy style labels ('Group / Label' or 'Label') or class strings"),
        fields: z.record(z.string(), z.any()).optional(),
        children: z.array(planComponent).optional(),
      })
      .passthrough()
  );

  const batch = new Batch(target, builder, policies, join(cfg.taskDir, "jobs"));
  server.registerTool("aem_build_pages", {
    description: "Preview up to 20 existing pages together. Use the returned jobId alone to inspect or resume, with dryRun:false to apply. Stops on errors. Completed pages are verified and skipped.",
    inputSchema: {
      plans: z.array(z.object({ page: pagePath, parent: relativePath, template: z.string().optional(),
        position: z.string().optional(), components: z.array(planComponent).min(1) })).min(1).max(20).optional(),
      jobId: z.string().uuid().optional(), ...writeOptions,
    },
  }, wrap(async (args: { plans?: import("./plan.js").BuildPlan[]; task: string; jobId?: string; dryRun: boolean }) => {
    if (args.jobId && !args.plans) return batch.resume(args.jobId, args.dryRun);
    if (!args.jobId && args.plans && args.dryRun) return batch.preview(args.task, args.plans);
    throw new Error("Preview with plans first. Supply only jobId to resume.");
  }));

  const review = {
    ...writeOptions, full: z.boolean().default(false).describe("Include compiled tree or full per-change details"),
    expect: markupChecks.optional().describe("Also check these server-rendered selectors after successful readback"),
  };
  server.registerTool("aem_apply_plan", {
    description: "Apply a reviewed build or update once, using the same task and previewId. Revalidates before writing. Never retry an uncertain result.",
    inputSchema: { previewId: z.string().uuid(), task: taskArg, dryRun: z.literal(false), full: z.boolean().default(false) },
  }, wrap(async ({ previewId, task, full }: { previewId: string; task: string; full: boolean }) => session.apply(previewId, task, full)));

  server.registerTool(
    "aem_build",
    {
      title: "Build components from a plan",
      description:
        "Validate and (with dryRun:false) write a nested component plan under a container. Checks: page and parent, allowed children (including what an accordion, tabs or carousel allows as items), dialog fields and options, required fields, policy styles for that container, rich-text allowlist, internal links and page pickers, DAM assets, image alt text, unique HTML ids, 300-component limit. A required field the dialog only shows in some states gives a warning; set a required field to null to leave it empty on purpose. The whole plan is written in ONE request, so it is stored completely or not at all; then it is read back and a receipt is saved. Values are stored as the dialog would store them (including textIsRich for rich text). Fields go inline (title, level, text, image, alt, …) or under 'fields'; a field on a child node is addressed as 'image/fileReference'. Aliases: title→jcr:title, image→fileReference, level→type, panelTitle→cq:panelTitle.",
      inputSchema: {
        page: z.string(),
        parent: z.string().describe("Container relative to jcr:content (e.g. 'root/container') or absolute path"),
        position: z.string().optional().describe("'last' (default), 'first', 'before <name>', 'after <name>'"),
        template: z.string().optional().describe("Template the plan was written for; refused if the page uses another"),
        components: z.array(planComponent).min(1),
        ...review,
      },
    },
    wrap(async (a: any) => session.run({ kind: "build", plan: { page: a.page, parent: a.parent, position: a.position, template: a.template, components: a.components } }, a))
  );

  server.registerTool(
    "aem_update",
    {
      title: "Update existing components",
      description:
        "Change fields or styles on existing components. Each change states the value you expect to find; components whose current value differs are skipped (not overwritten). Multifield rows are compared in order. Each component is re-read and written in one request; composite multifields are replaced in that same request; value null or [] removes. One component failing does not stop the others, and the receipt (before/after values, failures) is always saved.",
      inputSchema: {
        page: z.string(),
        changes: z
          .array(
            z.object({
              path: z.string().describe("Absolute component path"),
              set: z.record(z.string(), z.object({ expected: z.any(), value: z.any() })).optional(),
              styles: z.object({ expected: z.array(z.string()), value: z.array(z.string()) }).optional(),
            })
          )
          .min(1),
        ...review,
      },
    },
    wrap(async (a: any) => session.run({ kind: "update", page: a.page, changes: a.changes }, a))
  );

  server.registerTool(
    "aem_remove",
    {
      title: "Remove what a build created",
      description: "Delete the nodes a build receipt created. A node that differs from its recorded state (including multifield rows) is kept and reported; each node is compared again immediately before deletion. Not a page rollback.",
      inputSchema: { task: taskArg, receiptId: z.string(), dryRun: dryRunArg },
    },
    wrap(async ({ task, receiptId, dryRun }: { task: string; receiptId: string; dryRun: boolean }) => builder.remove(task, receiptId, dryRun))
  );

  server.registerTool(
    "aem_receipts",
    {
      title: "List receipts",
      description: "List build/update receipts saved for a task.",
      inputSchema: { task: taskArg },
    },
    wrap(async ({ task }: { task: string }) => builder.listReceipts(task))
  );

  server.registerTool(
    "aem_save_evidence",
    {
      title: "Save task evidence",
      description: "Save JSON or text evidence (measurements, capture IDs, notes) into the task directory next to receipts.",
      inputSchema: { task: taskArg, name: z.string().describe("File name, e.g. render-check-desktop.json"), data: z.any() },
    },
    wrap(async ({ task, name, data }: { task: string; name: string; data: unknown }) => ({ savedTo: builder.saveEvidence(task, name, data) }))
  );

  server.registerTool(
    "aem_rendered_section",
    {
      title: "Inspect the HTML AEM serves for a section",
      description: "Read a reference or target page with author chrome disabled. Select a section by CSS selector to see actual wrapper classes, headings, links and image sources. HTML only. Check computed layout and JS in a browser.",
      inputSchema: {
        path: z.string().startsWith("/content/"), instance: instanceArg,
        selector: z.string().min(1).default("body"), index: z.number().int().nonnegative().default(0),
      },
    },
    wrap(async ({ path, instance, selector, index }: { path: string; instance: "target" | "source"; selector: string; index: number }) => {
      const client = pick(instance);
      const page = path.replace(/\.html$/, "") + ".html";
      const { status, text } = await client.getText(page, "wcmmode=disabled");
      if (status !== 200) throw new AemError(`Page returned HTTP ${status}`);
      const $ = load(text);
      $("script,style,noscript,template").remove();
      $("input").removeAttr("value");
      const matches = $(selector);
      if (index >= matches.length) throw new AemError(`Found ${matches.length} matches for ${selector}. Choose a matching selector and zero-based index.`);
      return { previewUrl: client.url(page, "wcmmode=disabled"), selector, index, matches: matches.length, html: $.html(matches.eq(index)) };
    })
  );

  server.registerTool(
    "aem_check_page",
    {
      title: "Server-side render check",
      description: "Check server HTML for include errors and optional expected CSS selector counts, wrapper classes and data-show-hide-condition tuples. Select the wrapper carrying the attribute. Does not execute client JS.",
      inputSchema: { path: z.string(), instance: instanceArg, expect: markupChecks.optional() },
    },
    wrap(async ({ path, instance, expect }: { path: string; instance: "target" | "source"; expect?: Checks }) => checkHtml(pick(instance), path, expect))
  );

  server.registerTool(
    "aem_upload_assets",
    {
      title: "Upload files to DAM",
      description: "Upload files from URLs or base64 into a DAM folder (Assets HTTP API). Disabled unless AEM_ALLOW_UPLOADS=true and the user scoped uploads. Check aem_find_assets first. Dry run by default.",
      inputSchema: {
        folder: z.string(),
        items: z.array(z.object({ sourceUrl: z.string().optional(), base64: z.string().optional(), fileName: z.string().optional(), title: z.string().optional() })).min(1).max(50),
        overwrite: z.boolean().default(false),
        dryRun: dryRunArg,
      },
    },
    wrap(async ({ folder, items, overwrite, dryRun }: any) => {
      if (!cfg.allowUploads) throw new AemError("Uploads are disabled (AEM_ALLOW_UPLOADS is not true).");
      const out: any[] = [];
      for (const item of items) {
        try {
          out.push(await uploadOne(target, folder, item, overwrite, dryRun));
        } catch (e: any) {
          out.push({ source: item.sourceUrl ?? item.fileName, error: e.message });
        }
      }
      return { dryRun, results: out };
    })
  );

  server.registerTool(
    "aem_publish",
    {
      title: "Activate / deactivate",
      description: "Replicate a page or asset. Disabled unless AEM_ALLOW_PUBLISH=true; publication must be explicitly in the user's current scope. Dry run by default.",
      inputSchema: { path: z.string(), action: z.enum(["Activate", "Deactivate"]).default("Activate"), dryRun: dryRunArg },
    },
    wrap(async ({ path, action, dryRun }: { path: string; action: "Activate" | "Deactivate"; dryRun: boolean }) => {
      if (!cfg.allowPublish) throw new AemError("Publishing is disabled (AEM_ALLOW_PUBLISH is not true).");
      target.assertWritable(path);
      if (dryRun) return { dryRun: true, would: action, path };
      await target.postForm("/bin/replicate.json", { cmd: action, path });
      return { done: action, path };
    })
  );

  // ------------------------------------------------------------------ figma (REST)

  server.registerTool(
    "figma_preview",
    {
      title: "View the rendered Figma frame or section",
      description: "Return a PNG directly to the agent for visual comparison. Use a section node ID for large designs. Requires FIGMA_TOKEN.",
      inputSchema: { url: z.string(), nodeId: z.string().optional(), scale: z.number().min(0.1).max(2).default(1) },
    },
    async ({ url, nodeId, scale }) => {
      try {
        const { data, captureId } = await previewFrame(url, nodeId, scale);
        return { content: [{ type: "image" as const, mimeType: "image/png", data: Buffer.from(data).toString("base64") }, { type: "text" as const, text: JSON.stringify({ captureId, scale }) }] };
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "figma_get_design",
    {
      title: "Read a Figma frame (REST)",
      description:
        "Read a Figma node through the REST API as a compact tree: instances with variant props, text and typography, parent-relative x/y offsets, sizing, auto-layout alignment, gaps/padding, fills, strokes, radii, sizes. Without node-id lists pages and top-level frames.",
      inputSchema: { url: z.string(), nodeId: z.string().optional(), maxDepth: z.number().int().min(1).max(20).default(10), task: taskArg.optional() },
    },
    wrap(async ({ url, nodeId, maxDepth, task }: { url: string; nodeId?: string; maxDepth: number; task?: string }) => {
      const parsed = parseFigmaUrl(url);
      const id = nodeId ?? parsed.nodeId;
      if (!id) {
        const f = await figma.file(parsed.fileKey, 2);
        return { file: f.name, pages: (f.document?.children ?? []).map((p: any) => ({ id: p.id, name: p.name, frames: (p.children ?? []).map((c: any) => ({ id: c.id, name: c.name, type: c.type })) })) };
      }
      const r = await figma.nodes(parsed.fileKey, [id]);
      const n = r.nodes?.[id];
      if (!n) throw new Error(`Node ${id} not found`);
      const out: any = { fileKey: parsed.fileKey, node: simplify(n.document, n.components ?? {}, 0, maxDepth) };
      if (task) out.savedTo = builder.saveEvidence(task, `figma-${id.replace(/:/g, "-")}.json`, out.node);
      return out;
    })
  );

  server.registerTool(
    "figma_export_to_dam",
    {
      title: "Export Figma layers to DAM",
      description: "Render Figma nodes and upload them to the DAM. Requires AEM_ALLOW_UPLOADS=true and uploads in scope. Dry run by default.",
      inputSchema: {
        url: z.string(),
        nodes: z.array(z.object({ id: z.string(), fileName: z.string() })).min(1).max(30),
        folder: z.string(),
        format: z.enum(["png", "jpg", "svg"]).default("png"),
        scale: z.number().min(0.5).max(4).default(2),
        overwrite: z.boolean().default(false),
        dryRun: dryRunArg,
      },
    },
    wrap(async ({ url, nodes, folder, format, scale, overwrite, dryRun }: any) => {
      if (!cfg.allowUploads) throw new AemError("Uploads are disabled (AEM_ALLOW_UPLOADS is not true).");
      const { fileKey } = parseFigmaUrl(url);
      const urls = await figma.imageUrls(fileKey, nodes.map((n: any) => n.id), format, scale);
      const out: any[] = [];
      for (const n of nodes) {
        if (!urls[n.id]) {
          out.push({ id: n.id, error: "Figma could not render this node" });
          continue;
        }
        const fileName = n.fileName.toLowerCase().endsWith(`.${format}`) ? n.fileName : `${n.fileName}.${format}`;
        try {
          out.push({ id: n.id, ...(await uploadOne(target, folder, { sourceUrl: urls[n.id]!, fileName }, overwrite, dryRun)) });
        } catch (e: any) {
          out.push({ id: n.id, error: e.message });
        }
      }
      return { dryRun, results: out };
    })
  );

  // ------------------------------------------------------------------ legacy (non-AEM or publish URL)

  server.registerTool(
    "legacy_fetch_page",
    {
      title: "Read an old page by URL",
      description: "Fetch a page by URL and return meta data plus an ordered outline (headings, rich text, images, links, lists, tables, embeds). For an old AEM page, aem_map_page is more exact.",
      inputSchema: { url: z.string().url(), selector: z.string().optional(), cookie: z.string().optional(), task: taskArg.optional() },
    },
    wrap(async ({ url, selector, cookie, task }: { url: string; selector?: string; cookie?: string; task?: string }) => {
      const res = await fetch(url, { headers: { "User-Agent": "aem-page-builder-mcp/1.0", ...(cookie ? { Cookie: cookie } : {}) } });
      if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
      const out: any = extractLegacyPage(await res.text(), res.url || url, selector);
      if (task) out.savedTo = builder.saveEvidence(task, `legacy-outline-${nodeName(new URL(url).pathname)}.json`, out);
      return out;
    })
  );
}

// ------------------------------------------------------------------ helpers

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", mp4: "video/mp4" };

async function uploadOne(aem: AemClient, folder: string, item: { sourceUrl?: string; base64?: string; fileName?: string; title?: string }, overwrite: boolean, dryRun: boolean) {
  if (!folder.startsWith("/content/dam/")) throw new AemError("DAM folder must start with /content/dam/");
  let fileName = item.fileName ?? (item.sourceUrl ? decodeURIComponent(new URL(item.sourceUrl).pathname.split("/").pop() || "") : "");
  if (!fileName) throw new AemError("fileName is required when it cannot be taken from the URL");
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  fileName = ext ? `${nodeName(fileName.slice(0, dot))}.${ext}` : nodeName(fileName);
  const damPath = `${folder.replace(/\/$/, "")}/${fileName}`;
  aem.assertWritable(damPath);
  const exists = await aem.exists(damPath);
  if (exists && !overwrite) return { damPath, skipped: "already exists (overwrite=false)" };
  if (dryRun) return { dryRun: true, wouldUpload: damPath, replace: exists || undefined };

  let data: Uint8Array;
  let contentType = MIME[ext] ?? "application/octet-stream";
  if (item.base64) data = new Uint8Array(Buffer.from(item.base64, "base64"));
  else if (item.sourceUrl) {
    const res = await fetch(item.sourceUrl);
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    data = new Uint8Array(await res.arrayBuffer());
    const ct = res.headers.get("content-type");
    if (ct && !MIME[ext]) contentType = ct.split(";")[0];
  } else throw new AemError("Each item needs sourceUrl or base64");

  // create missing folders
  let cur = "/content/dam";
  for (const p of folder.replace(/^\/content\/dam\/?/, "").split("/").filter(Boolean)) {
    cur += `/${p}`;
    if (!(await aem.exists(cur))) await aem.postJson(`/api/assets${cur.slice(12)}`, { class: "assetFolder", properties: { title: p } });
  }
  const apiPath = `/api/assets${damPath.slice(12)}`;
  if (exists) await aem.putBinary(apiPath, data, contentType);
  else await aem.postBinary(apiPath, data, contentType);
  if (item.title) await aem.postForm(`${damPath}/jcr:content/metadata`, { "dc:title": item.title }).catch(() => undefined);
  return { damPath, bytes: data.length, replaced: exists || undefined };
}
