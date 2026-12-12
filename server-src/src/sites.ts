import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AemClient } from "./aem.js";
import { Builder, rows } from "./build.js";
import { ComponentRegistry } from "./dialog.js";
import { Visual } from "./visual.js";
import { getDeep, PlanComponent } from "./plan.js";
import { PageContext, PolicyResolver } from "./policy.js";

export const pagePath = z.string().regex(/^\/content\/[^?#%\\]+$/).refine(path =>
  path.split("/").slice(1).every(s => s && s !== "." && s !== ".." && s !== "jcr:content"));
export const relativePath = z.string().min(1).refine(path => path.split("/").every(s =>
  s && ![".", "..", "__proto__", "constructor", "prototype"].includes(s) && !/[?#%\\]/.test(s)));
export const scope = { siteRoot: pagePath, page: pagePath };
type Scope = { siteRoot: string; page: string };
type Sample = { page: string; section: string; selector: string; width: number };
type Pattern = { samples?: { width: number; captureId: string; selector: string; metrics: unknown }[]; page: string; section: string; type: string; styles: string[]; terms: string; previewUrl: string };
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export class Sites {
  private clonePreviews = new Map<string, number>();

  constructor(private client: AemClient, private policies: PolicyResolver, private registry: ComponentRegistry,
    private builder: Builder, private directory: string, private visual: Visual) {}

  async describe(page: string, section: string) {
    const ctx = await this.policies.pageContext(page);
    const node = getDeep(ctx.content, section) as any;
    const type = node?.["sling:resourceType"];
    if (!type) throw new Error("Choose a component relative to jcr:content.");
    const policy = await this.policies.policyFor(ctx, section, type);
    const groups = this.policies.styleGroups(policy?.node);
    const ids = [node["cq:styleIds"] ?? []].flat().map(String);
    return { type, policy: policy?.path, groups, ids, styles: this.policies.labelsFor(groups, ids) };
  }

  private async profile({ siteRoot, page }: Scope) {
    if (page !== siteRoot && !page.startsWith(siteRoot + "/")) throw new Error("Page outside siteRoot");
    this.policies.clear();
    const ctx = await this.policies.pageContext(page);
    const mappings: Record<string, unknown> = Object.create(null);
    if (ctx.editable) {
      const template = await this.policies.trees(ctx.template!);
      const collect = async (node: any) => {
        const ref = node["cq:policy"];
        if (typeof ref === "string" && !Object.hasOwn(mappings, ref)) {
          mappings[ref] = await this.policies.policyNode(ctx.confRoot!, ref);
        }
        for (const child of Object.values(node)) if (child && typeof child === "object" && !Array.isArray(child)) await collect(child);
      };
      if (template.policies) await collect(template.policies);
      mappings.template = template;
    }
    const profileId = hash([this.client.cfg.url, this.client.cfg.user, siteRoot, ctx.template, mappings]);
    return { ctx, profileId, policies: Object.keys(mappings).filter(k => k !== "template") };
  }

  async discover(args: Scope & { limit: number }) {
    const { ctx, profileId, policies } = await this.profile(args);
    const q = await this.client.queryBuilder({ path: args.siteRoot, type: "cq:Page", "p.limit": String(args.limit) });
    const pages = (q.hits ?? []).map((h: any) => h.path ?? h["jcr:path"]);
    const map = await this.patterns(ctx);
    const folders = new Set<string>();
    JSON.stringify(ctx.content, (_, v) => {
      if (typeof v === "string" && v.startsWith("/content/dam/")) folders.add(v.slice(0, v.lastIndexOf("/")));
      return v;
    });
    return { profileId, siteRoot: args.siteRoot, template: ctx.template, policies, pages,
      damFolders: [...folders], components: map, next: "Use aem_inventory for allowed components and dialogs. Learn approved reference pages with aem_learn_patterns." };
  }

  private async patterns(ctx: PageContext) {
    const patterns: Pattern[] = [];
    const walk = async (parent: any, prefix: string) => {
      for (const [key, node] of Object.entries<any>(parent)) {
        if (!node || typeof node !== "object" || Array.isArray(node)) continue;
        const section = prefix ? prefix + "/" + key : key;
        const type = node["sling:resourceType"];
        if (type) {
          const pol = await this.policies.policyFor(ctx, section, type);
          const styles = this.policies.labelsFor(this.policies.styleGroups(pol?.node), [node["cq:styleIds"] ?? []].flat());
          const children = Object.values<any>(node).map(n => n?.["sling:resourceType"]).filter(Boolean);
          const terms = [key, type, ...styles, ...children, node["jcr:title"], node.title].join(" ").slice(0, 800);
          patterns.push({ page: ctx.page, section, type, styles, terms, previewUrl: this.client.url(ctx.page + ".html", "wcmmode=disabled") });
        }
        await walk(node, section);
      }
    };
    await walk(ctx.content, "");
    return patterns;
  }

  private read(id: string): Pattern[] {
    const file = join(this.directory, "profiles", id + ".json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  }

  async learn(args: Scope & { references: string[]; samples: Sample[] }) {
    const { profileId, ctx } = await this.profile(args);
    const learned: Pattern[] = [];
    for (const page of new Set(args.references.length ? args.references : [args.page])) {
      if (page !== args.siteRoot && !page.startsWith(args.siteRoot + "/")) throw new Error("Reference outside siteRoot");
      const ref = await this.policies.pageContext(page);
      if (ref.template !== ctx.template) throw new Error("Learn different templates in separate profiles.");
      learned.push(...await this.patterns(ref));
    }
    for (const sample of args.samples) {
      const pattern = learned.find(p => p.page === sample.page && p.section === sample.section);
      if (!pattern) throw new Error("Sample must identify a component in the reference pages.");
      const { data, metrics } = await this.visual.browser(sample.page, async open =>
        this.visual.capture(await open(sample.width), sample.selector));
      const captureId = this.visual.save(data);
      pattern.samples ??= [];
      pattern.samples.push({ width: sample.width, selector: sample.selector, captureId, metrics: metrics.slice(0, 5) });
    }
    const replaced = new Set(args.references.length ? args.references : [args.page]);
    const patterns = [...this.read(profileId).filter(p => !replaced.has(p.page)), ...learned];
    const dir = join(this.directory, "profiles");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, randomUUID());
    writeFileSync(tmp, JSON.stringify(patterns), { mode: 0o600 });
    renameSync(tmp, join(dir, profileId + ".json"));
    return { profileId, learned: learned.length, total: patterns.length };
  }

  async find(args: Scope & { query: string; limit: number; reference?: string }) {
    const { profileId } = await this.profile(args);
    const tokens = new Set(args.query.toLowerCase().match(/[\p{L}\p{N}]+/gu));
    if (!tokens.size && !args.reference) throw new Error("Supply search keywords or a reference capture ID.");
    const matches = this.read(profileId).map(pattern => {
      const words = new Set(pattern.terms.toLowerCase().match(/[\p{L}\p{N}]+/gu));
      const score = [...tokens].filter(t => words.has(t)).length;
      if (args.reference && pattern.samples?.length) {
        const errors = pattern.samples.map(s => this.visual.compare(args.reference!, s.captureId).error);
        const visualError = Math.min(...errors);
        return { ...pattern, visualError, score: 1 + tokens.size + (1 - visualError) + 0.1 * score / Math.max(1, tokens.size) };
      }
      return { ...pattern, score };
    }).filter(p => p.score).sort((a,b) => b.score - a.score).slice(0, args.limit);
    return { profileId, matches };
  }

  async clone(args: Scope & { reference: string; section: string; parent: string; fields: Record<string, unknown>; task: string; dryRun: boolean }) {
    const { ctx, profileId } = await this.profile(args);
    if (args.reference !== args.siteRoot && !args.reference.startsWith(args.siteRoot + "/")) throw new Error("Reference outside siteRoot");
    const ref = await this.policies.pageContext(args.reference);
    if (ctx.template !== ref.template) throw new Error("Choose a reference using the target template.");
    const omissions: string[] = [];
    const convert = async (node: any, rel: string): Promise<PlanComponent> => {
      const type = node?.["sling:resourceType"];
      if (!type) throw new Error("Reference section must be an authored component.");
      const fields: Record<string, unknown> = {};
      for (const field of await this.registry.fields(type)) {
        if (field.property === "id" || field.hiddenValue !== undefined) continue;
        const v = getDeep(node, field.property);
        if (v !== undefined) fields[field.property] = field.composite ? rows(v) : v;
      }
      if (node["cq:panelTitle"]) fields["cq:panelTitle"] = node["cq:panelTitle"];
      const pol = await this.policies.policyFor(ref, rel, type);
      const styles = this.policies.labelsFor(this.policies.styleGroups(pol?.node), [node["cq:styleIds"] ?? []].flat());
      const children: PlanComponent[] = [];
      for (const [k, v] of Object.entries<any>(node)) {
        if (["jcr:primaryType", "sling:resourceType", "cq:styleIds", "textIsRich"].includes(k)) continue;
        if (Object.keys(fields).some(prop => prop === k || prop.startsWith(k + "/"))) continue;
        if (v?.["sling:resourceType"] && k !== "cq:responsive") {
          children.push(await convert(v, rel + "/" + k));
        } else {
          omissions.push(rel + "/" + k);
        }
      }
      return { type, fields, styles, children };
    };
    const source = getDeep(ref.content, args.section);
    const component = await convert(source, args.section);
    component.fields = { ...component.fields, ...args.fields };
    const plan = { page: args.page, parent: args.parent, components: [component], template: ctx.template };
    const key = hash([args.task, args.reference, args.section, profileId, source, plan, getDeep(ctx.content, args.parent)]);
    for (const [id, expiry] of this.clonePreviews) if (expiry <= Date.now()) this.clonePreviews.delete(id);
    if (!args.dryRun && !this.clonePreviews.delete(key)) {
      throw new Error("Missing or stale clone preview. Dry-run again to review the current source and destination.");
    }
    const result = await this.builder.build(plan, args);
    if ("valid" in result && result.valid) this.clonePreviews.set(key, Date.now() + 600_000);
    if (omissions.length) result.warnings.push("Source properties excluded from the native clone: " + omissions.join(", "));
    return result;
  }
}
