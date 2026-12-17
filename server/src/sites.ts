import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AemClient } from "./aem.js";
import { Builder, rows } from "./build.js";
import { ComponentRegistry } from "./dialog.js";
import { Visual } from "./visual.js";
import { collectIds, getDeep, PlanComponent, responsiveGrid } from "./plan.js";
import { PageContext, PolicyResolver } from "./policy.js";

/** Accept what agents commonly paste: an editor or preview URL, a trailing .html, query or slash. */
export function cleanPage(value: string) {
  let s = value.trim();
  const url = s.match(/^https?:\/\/[^/]+(\/.*)$/i);
  if (url) s = url[1];
  s = s.replace(/[?#].*$/, "").replace(/^\/editor\.html(?=\/)/, "").replace(/\.html$/, "");
  return s.length > 1 ? s.replace(/\/+$/, "") : s;
}
/** Accept an absolute component path or a jcr:content prefix where a path below jcr:content is expected. */
export function cleanRelative(value: string) {
  let s = value.trim();
  const absolute = s.match(/^\/.*?\/jcr:content\/(.+)$/);
  if (absolute) s = absolute[1];
  return s.replace(/^\/+/, "").replace(/^jcr:content\//, "").replace(/\/+$/, "");
}
const isPage = (path: string) => /^\/content\/[^?#%\\]+$/.test(path) &&
  path.split("/").slice(1).every(s => s && s !== "." && s !== ".." && s !== "jcr:content");
const isRelative = (path: string) => path.length > 0 && path.split("/").every(s =>
  s && ![".", "..", "__proto__", "constructor", "prototype"].includes(s) && !/[?#%\\]/.test(s));
/** A page path for tools that read any repository page. Only tidies the input. */
export const anyPage = z.string().overwrite(cleanPage);
export const pagePath = z.string().overwrite(cleanPage).refine(isPage,
  "Use the page's repository path, e.g. /content/site/en/home. Put anything below jcr:content (e.g. root/container) in the section, container or parent argument.")
  .describe("Page path, e.g. /content/site/en/home. No .html, no jcr:content.");
export const relativePath = z.string().overwrite(cleanRelative).refine(isRelative,
  "Use a path below the page's jcr:content, e.g. root/container/teaser. Copy it from aem_read or aem_inventory.");
export const scope = {
  siteRoot: pagePath.describe("Site root the user approved, e.g. /content/site/en. Use the same value in every call."),
  page: pagePath.describe("Page under siteRoot, e.g. /content/site/en/home"),
};
type Scope = { siteRoot: string; page: string };
type Sample = { page: string; section: string; selector: string; width: number };
type Pattern = { verifiedGain?: number; samples?: { width: number; captureId: string; selector: string; metrics?: unknown }[]; page: string; section: string; type: string; defaultClasses?: string; styles: string[]; terms: string; previewUrl: string };
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

function copyGrid(grid: any, rel: string, omissions: string[]) {
  if (!grid || typeof grid !== "object" || Array.isArray(grid)) return;
  const result: Record<string, unknown> = {};
  for (const [name, layout] of Object.entries<any>(grid)) {
    if (name === "jcr:primaryType") continue;
    const path = rel + "/cq:responsive/" + name;
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || !layout || typeof layout !== "object" || Array.isArray(layout)) {
      omissions.push(path);
      continue;
    }
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(layout)) {
      if (key === "jcr:primaryType") continue;
      if (["width", "offset"].includes(key) && ["string", "number"].includes(typeof value) && /^\d+$/.test(String(value))) copy[key] = value;
      else if (key === "behavior" && typeof value === "string") copy[key] = value;
      else omissions.push(path + "/" + key);
    }
    if (Object.keys(copy).length) result[name] = copy;
  }
  if (Object.keys(result).length) return result;
}

export class Sites {

  constructor(private client: AemClient, private policies: PolicyResolver, private registry: ComponentRegistry,
    private builder: Builder, private directory: string, private visual: Visual) {}

  async describe(page: string, section: string) {
    const path = page.replace(/\.html$/, "") + "/jcr:content/" + section;
    const local = await this.client.getJson(path, 0).catch(error => {
      if (error.status !== 404) throw error;
    });
    // Only an authored ID needs page-wide verification. In that case take both the
    // component and its ID from the same tree, in case the node changed between reads.
    const ctx = await this.policies.pageContext(page, local?.id ? "infinity" : 0);
    const node = local?.id ? getDeep(ctx.content, section) : local;
    const type = node?.["sling:resourceType"];
    if (!type) throw new Error("Choose a component relative to jcr:content.");
    const policy = await this.policies.policyFor(ctx, section, type);
    const groups = this.policies.styleGroups(policy?.node);
    const ids = [node["cq:styleIds"] ?? []].flat().map(String);
    const htmlId = typeof node.id === "string" && node.id.trim() && collectIds(ctx.content).get(node.id) === 1 ? node.id : undefined;
    const detail = { type, htmlId, policy: policy?.path, defaultClasses: this.policies.defaultClasses(policy?.node),
      groups, ids, styles: this.policies.labelsFor(groups, ids) };
    return { ctx, detail, node };
  }

  private async profile({ siteRoot, page }: Scope, depth: 0 | "infinity" = "infinity") {
    if (page !== siteRoot && !page.startsWith(siteRoot + "/")) throw new Error("Page outside siteRoot");
    this.policies.clear();
    const ctx = await this.policies.pageContext(page, depth);
    return this.profileFor(ctx, siteRoot);
  }

  private async profileFor(ctx: PageContext, siteRoot: string) {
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
    const { url, user, cookie, token } = this.client.cfg;
    // Key by who is signed in, so a renewed session cookie or token keeps the learned patterns.
    const author = cookie || token ? await this.client.userId() ?? hash([cookie, token]) : user;
    const profileId = hash([url, author, siteRoot, ctx.template, mappings]);
    return { ctx, profileId, policies: Object.keys(mappings).filter(k => k !== "template") };
  }

  async discover(args: Scope & { limit: number; widths: number[]; compact?: boolean; componentLimit?: number; componentOffset?: number }) {
    const { ctx, profileId, policies } = await this.profile(args);
    const q = await this.client.queryBuilder({ path: args.siteRoot, type: "cq:Page", "p.limit": String(args.limit) });
    const pages = (q.hits ?? []).map((h: any) => h.path ?? h["jcr:path"]);
    const offset = args.componentOffset ?? 0;
    const { items, total, previewUrl } = await this.patterns(ctx, offset, args.componentLimit);
    const end = offset + items.length;
    const pagination = args.componentLimit !== undefined || args.componentOffset !== undefined
      ? { componentOffset: offset, totalComponents: total, nextComponentOffset: end < total ? end : null }
      : {};
    const folders = new Set<string>();
    JSON.stringify(ctx.content, (_, v) => {
      if (typeof v === "string" && v.startsWith("/content/dam/")) folders.add(v.slice(0, v.lastIndexOf("/")));
      return v;
    });
    let conventions;
    if (args.widths.length) {
      try {
        conventions = await this.visual.conventions(ctx.page, args.widths);
      } catch (error) {
        conventions = { unavailable: String(error) };
      }
    }
    return { conventions, profileId, siteRoot: args.siteRoot, template: ctx.template, policies, pages,
      damFolders: [...folders], ...pagination,
      ...(args.compact ? { page: ctx.page, previewUrl } : {}),
      components: args.compact ? items.map(({ section, type, defaultClasses, styles }) => ({ section, type, defaultClasses, styles })) : items,
      next: "Use aem_inventory for allowed components and dialogs. Store approved reference pages with aem_find site and options.learn." };
  }

  private async patterns(ctx: PageContext, offset = 0, limit = Infinity) {
    const items: Pattern[] = [];
    const previewUrl = this.client.url(ctx.page + ".html", "wcmmode=disabled");
    let total = 0;
    const walk = async (parent: any, prefix: string) => {
      for (const [key, node] of Object.entries<any>(parent)) {
        if (!node || typeof node !== "object" || Array.isArray(node)) continue;
        const section = prefix ? prefix + "/" + key : key;
        const type = node["sling:resourceType"];
        // Count every component in authored order, resolving policies only for requested rows.
        if (type && total++ >= offset && items.length < limit) {
          const pol = await this.policies.policyFor(ctx, section, type);
          const defaultClasses = this.policies.defaultClasses(pol?.node);
          const styles = this.policies.labelsFor(this.policies.styleGroups(pol?.node), [node["cq:styleIds"] ?? []].flat());
          const children = Object.values<any>(node).map(n => n?.["sling:resourceType"]).filter(Boolean);
          // A child component named "title" is a node, not a text property.
          const terms = [key, type, defaultClasses, ...styles, ...children, node["jcr:title"], node.title]
            .flat().filter(value => typeof value === "string" || typeof value === "number").join(" ").slice(0, 800);
          items.push({ page: ctx.page, section, type, defaultClasses, styles, terms, previewUrl });
        }
        await walk(node, section);
      }
    };
    await walk(ctx.content, "");
    return { items, total, previewUrl };
  }

  private read(id: string): Pattern[] {
    const file = join(this.directory, "profiles", id + ".json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  }

  /** Capture IDs used as samples by any stored profile. */
  referencedCaptures() {
    const dir = join(this.directory, "profiles");
    const ids: string[] = [];
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (!name.endsWith(".json")) continue;
      for (const pattern of this.read(name.slice(0, -5))) for (const sample of pattern.samples ?? []) ids.push(sample.captureId);
    }
    return ids;
  }

  async learn(args: Scope & { references: string[]; samples: Sample[] }) {
    const { profileId, ctx } = await this.profile(args);
    const learned: Pattern[] = [];
    for (const page of new Set(args.references.length ? args.references : [args.page])) {
      if (page !== args.siteRoot && !page.startsWith(args.siteRoot + "/")) throw new Error("Reference outside siteRoot");
      const ref = page === ctx.page ? ctx : await this.policies.pageContext(page);
      if (ref.template !== ctx.template) throw new Error("Learn different templates in separate profiles.");
      const { items } = await this.patterns(ref);
      learned.push(...items);
    }
    for (const sample of args.samples) {
      const pattern = learned.find(p => p.page === sample.page && p.section === sample.section);
      if (!pattern) throw new Error("Sample must identify a component in the reference pages.");
      const { data, metrics } = await this.visual.browser(sample.page, async open =>
        this.visual.capture(await open(sample.width), sample.selector, 5));
      const captureId = this.visual.save(data);
      pattern.samples ??= [];
      pattern.samples.push({ width: sample.width, selector: sample.selector, captureId, metrics });
    }
    const replaced = new Set(args.references.length ? args.references : [args.page]);
    const previous = this.read(profileId);
    for (const item of learned) {
      const prior = previous.find(p => p.page === item.page && p.section === item.section && p.type === item.type && p.styles.join() === item.styles.join());
      if (prior?.verifiedGain) {
        item.verifiedGain = prior.verifiedGain;
        item.samples ??= prior.samples;
      }
    }
    const patterns = [...previous.filter(p => !replaced.has(p.page)), ...learned];
    this.save(profileId, patterns);
    return { profileId, learned: learned.length, total: patterns.length };
  }

  private save(profileId: string, patterns: Pattern[]) {
    const dir = join(this.directory, "profiles");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, randomUUID());
    writeFileSync(tmp, JSON.stringify(patterns), { mode: 0o600 });
    renameSync(tmp, join(dir, profileId + ".json"));
  }

  async priorStyles(ctx: PageContext, siteRoot: string, type: string) {
    const { profileId } = await this.profileFor(ctx, siteRoot);
    return this.read(profileId).filter(p => p.type === type && p.verifiedGain)
      .sort((a,b) => b.verifiedGain! - a.verifiedGain!).slice(0, 4).map(p => p.styles);
  }

  async remember(scope: Scope, section: string, selector: string, gains: number[],
    views: { width: number; captureId: string }[]) {
    const { profileId, ctx } = await this.profile(scope);
    const { items } = await this.patterns(ctx);
    const current = items.find(p => p.section === section);
    if (!current) throw new Error("Section missing after verification.");
    current.verifiedGain = gains.reduce((sum, n) => sum + n, 0) / gains.length;
    current.samples = views.map(({ captureId, width }) => ({ captureId, width, selector }));
    const others = this.read(profileId).filter(p => p.page !== ctx.page || p.section !== section);
    this.save(profileId, [...others, current]);
    return profileId;
  }

  async find(args: Scope & { query: string; limit: number; reference?: string }) {
    const { profileId } = await this.profile(args, 0);
    const tokens = new Set(args.query.toLowerCase().match(/[\p{L}\p{N}]+/gu));
    if (!tokens.size && !args.reference) throw new Error("Supply search keywords or a reference capture ID.");
    const reference = args.reference ? this.visual.read(args.reference) : undefined;
    const matches = this.read(profileId).map(pattern => {
      // Ignore artifacts from older profiles without rewriting stored samples.
      const terms = pattern.terms.replaceAll("[object Object]", " ");
      const words = new Set(terms.toLowerCase().match(/[\p{L}\p{N}]+/gu));
      const score = [...tokens].filter(t => words.has(t)).length;
      if (reference && pattern.samples?.length) {
        const errors = pattern.samples.flatMap(sample => {
          try {
            return [this.visual.difference(reference, this.visual.read(sample.captureId)).error];
          } catch (error: any) {
            if (error.code === "ENOENT") return [];
            throw error;
          }
        });
        if (!errors.length) return { ...pattern, terms, score };
        const visualError = Math.min(...errors);
        return { ...pattern, terms, visualError, score: 1 + tokens.size + (1 - visualError) + 0.1 * score / Math.max(1, tokens.size) };
      }
      return { ...pattern, terms, score };
    }).filter(p => p.score).sort((a,b) => b.score - a.score).slice(0, args.limit);
    return { profileId, matches };
  }

  async clone(args: Scope & { reference: string; section: string; parent: string; fields: Record<string, unknown>; task: string; dryRun: boolean; expected?: string; fingerprints: string[] }) {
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
        if (["jcr:primaryType", "sling:resourceType", "cq:styleIds", "textIsRich", "cq:responsive"].includes(k)) continue;
        if (Object.keys(fields).some(prop => prop === k || prop.startsWith(k + "/"))) continue;
        if (v?.["sling:resourceType"]) {
          children.push(await convert(v, rel + "/" + k));
        } else {
          omissions.push(rel + "/" + k);
        }
      }
      return { type, fields, styles, children, [responsiveGrid]: copyGrid(node["cq:responsive"], rel, omissions) };
    };
    const source = getDeep(ref.content, args.section);
    const component = await convert(source, args.section);
    component.fields = { ...component.fields, ...args.fields };
    const plan = { page: args.page, parent: args.parent, components: [component], template: ctx.template };
    const key = hash([args.task, args.reference, args.section, profileId, source, plan, getDeep(ctx.content, args.parent)]);
    if (!args.dryRun && args.expected !== key) throw new Error("Missing or stale clone preview. Review the current source and destination.");
    const result = await this.builder.build(plan, { ...args, review: args.dryRun ? { capture: args.fingerprints } : { expected: args.fingerprints } });
    if (omissions.length) result.warnings.push("Source properties excluded from the native clone: " + omissions.join(", "));
    return { ...result, fingerprint: key };
  }
}
