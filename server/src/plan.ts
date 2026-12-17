import { inspectTree, teaserCandidate } from "./quality.js";
import { formScope, checkConditions, isConditionList, type Condition } from "./conditions.js";
import { AemClient, orderedReads } from "./aem.js";
import { ComponentRegistry, FieldSchema } from "./dialog.js";
import { PageContext, PolicyResolver, ResolvedPolicy } from "./policy.js";
import { checkRte } from "./rte.js";
import { nodeName } from "./jcr.js";

// Only trusted clone conversion can supply repository layout metadata.
export const responsiveGrid = Symbol("responsiveGrid");
// Only mapped dialog checkboxes can be inferred. Never set a property an author cannot edit.
export const inheritanceFields = [
  ["jcr:title","titleFromPage"], ["jcr:description","descriptionFromPage"],
  ["jcr:title","titleValueFromDAM"], ["fileReference","imageFromPageImage"],
  ["alt","altValueFromDAM"], ["alt","altValueFromPageImage"]
] as const;
export interface PlanComponent {
  [responsiveGrid]?: Record<string, unknown>;
  type: string;
  name?: string;
  styles?: string[];
  children?: PlanComponent[];
  fields?: Record<string, unknown>;
  [field: string]: unknown;
}

export interface BuildPlan {
  page: string;
  parent: string; // relative to jcr:content ("root/container") or absolute
  position?: string; // "last" (default), "first", "before <name>", "after <name>"
  template?: string; // optional: the template the page is expected to use
  components: PlanComponent[];
}

export interface Compiled {
  page: string;
  parentPath: string;
  parentRel: string;
  nodes: { name: string; tree: any }[];
  styleClasses: string[][];
  errors: string[];
  warnings: string[];
  count: number;
  parentSnapshot: { children: string[]; lastModified?: string };
}

export interface Sink {
  conditions: Condition[];
  errors: string[];
  warnings: string[];
  links: string[];
  assets: string[];
  fragments: string[];
  spanClasses: string[];
}

export const newSink = (): Sink => ({ conditions: [], errors: [], warnings: [], links: [], assets: [], fragments: [], spanClasses: [] });
type BuildSink = Sink & Pick<Compiled, "count" | "styleClasses">;

const RESERVED = new Set(["type", "name", "styles", "children", "fields"]);
const SYSTEM_PROPS = new Set(["id", "cq:panelTitle"]);
const ALIASES: Record<string, string[]> = {
  title: ["jcr:title"],
  description: ["jcr:description"],
  image: ["fileReference"],
  alt: ["alt"],
  level: ["type"],
  link: ["linkURL", "link"],
  url: ["linkURL", "url"],
  panelTitle: ["cq:panelTitle"],
};
const PATH_WIDGET = /pathfield|pathbrowser|pagefield|xffield|cfpicker|autocomplete/;
const PANEL_CONTAINERS = ["accordion", "tabs", "carousel"];

export function getDeep(node: any, path: string): unknown {
  return path.split("/").reduce((n: any, k) => (n && typeof n === "object" && !Array.isArray(n) ? n[k] : undefined), node);
}

/** Set a property that may live on a child node ("image/fileReference"), creating the nodes on the way. */
export function setDeep(tree: any, path: string, value: unknown) {
  const parts = path.split("/");
  let n = tree;
  for (const p of parts.slice(0, -1)) {
    if (!n[p] || typeof n[p] !== "object" || Array.isArray(n[p])) n[p] = { "jcr:primaryType": "nt:unstructured" };
    n = n[p];
  }
  n[parts[parts.length - 1]] = value;
}

/**
 * Convert one plan value to what saving the dialog would store. Dialog forms post strings: a
 * checkbox or number is only stored typed when the dialog carries a @TypeHint for it.
 */
export function convertField(schema: FieldSchema | undefined, prop: string, value: unknown, sink: Sink, where: string): unknown {
  if (value === null || value === undefined) return value;
  if (!schema) return value;
  if (schema.composite) {
    if (!Array.isArray(value)) {
      sink.errors.push(`${where}: "${prop}" is a multifield; give an array of objects.`);
      return undefined;
    }
    const node: any = { "jcr:primaryType": "nt:unstructured" };
    value.forEach((row, i) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        sink.errors.push(`${where}: ${prop}[${i}] must be an object.`);
        return;
      }
      const item: any = { "jcr:primaryType": "nt:unstructured" };
      for (const [k, v] of Object.entries(row)) {
        const sub = schema.subfields?.find((f) => f.property === k);
        if (!sub) {
          sink.errors.push(`${where}: ${prop}[${i}].${k} is not a field of this multifield (fields: ${schema.subfields?.map((f) => f.property).join(", ")}).`);
          continue;
        }
        const runtime = sub.runtimeBinding;
        const cv = convertField(runtime ? { ...sub, options: undefined } : sub, k, v, sink, `${where} ${prop}[${i}]`);
        if (cv !== undefined && cv !== null && cv !== "") setDeep(item, k, cv);
      }
      for (const sub of schema.subfields ?? []) {
        if (sub.required && !sub.conditional && getDeep(item, sub.property) === undefined) sink.errors.push(`${where}: ${prop}[${i}].${sub.property} is required.`);
      }
      if (isConditionList(schema)) sink.conditions.push({ row: item, where: `${where} ${prop}[${i}]` });
      node[`item${i}`] = item;
    });
    return node;
  }
  const checkOption = (v: string) => {
    if (schema.options && !schema.options.some((o) => o.value === v)) {
      sink.errors.push(`${where}: "${v}" is not an option of ${prop} (${schema.options.map((o) => o.value).join(", ")}${schema.dynamicOptions ? "; the policy may allow fewer" : ""}).`);
    }
  };
  if (schema.multi) {
    const values = Array.isArray(value) ? value : [value];
    if (values.some(v => v == null || typeof v === "object")) {
      sink.errors.push(`${where}: ${prop} needs a list of scalar values.`);
      return undefined;
    }
    const out = values.map(String);
    out.forEach(checkOption);
    out.forEach((v) => collectRef(schema, prop, v, sink, where));
    return out;
  }
  if (schema.checkbox) {
    const on = value === true || String(value) === schema.checkbox.value;
    const off = value === false || String(value) === schema.checkbox.uncheckedValue || String(value) === "false";
    if (!on && !off) sink.errors.push(`${where}: ${prop} is a checkbox; use true/false.`);
    const raw = on ? schema.checkbox.value : schema.checkbox.uncheckedValue ?? "false";
    return schema.typeHint === "Boolean" ? raw === "true" : raw;
  }
  if (Array.isArray(value)) {
    sink.errors.push(`${where}: ${prop} takes a single value.`);
    return undefined;
  }
  if (schema.typeHint === "Boolean") {
    if (typeof value !== "boolean" && value !== "true" && value !== "false") sink.errors.push(`${where}: ${prop} needs true or false.`);
    return value === true || value === "true";
  }
  if (schema.widget === "numberfield" || schema.typeHint === "Long" || schema.typeHint === "Double" || schema.typeHint === "Decimal") {
    const n = Number(value);
    if (!(typeof value === "number" || (typeof value === "string" && value.trim())) || !Number.isFinite(n) || (schema.typeHint === "Long" && !Number.isSafeInteger(n))) {
      sink.errors.push(`${where}: ${prop} must be a number.`);
      return undefined;
    }
    return schema.typeHint === "Long" || schema.typeHint === "Double" || schema.typeHint === "Decimal" ? n : String(value);
  }
  if (typeof value === "object") {
    sink.errors.push(`${where}: ${prop} takes a single value, not an object.`);
    return undefined;
  }
  const str = String(value);
  checkOption(str);
  if (schema.rich || (prop === "text" && /<[a-z]/i.test(str))) {
    const r = checkRte(str);
    r.errors.forEach((e) => sink.errors.push(`${where}: ${prop}: ${e}`));
    sink.links.push(...r.links);
    sink.spanClasses.push(...r.spanClasses);
  }
  collectRef(schema, prop, str, sink, where);
  return str;
}

function collectRef(schema: FieldSchema, prop: string, str: string, sink: Sink, where: string) {
  const leaf = prop.split("/").pop()!;
  if (leaf === "fragmentVariationPath" && str) {
    if (!/^\/content\/experience-fragments\/(?:[^/?#]+\/)+[^/?#]+$/.test(str)) sink.errors.push(where + ": expected an Experience Fragment variation path.");
    else sink.fragments.push(str);
    return;
  }
  const isAsset = leaf === "fileReference" || schema.widget === "fileupload" || str.startsWith("/content/dam/");
  if (PATH_WIDGET.test(schema.widget) || /(link|url|href)$/i.test(leaf) || isAsset) {
    if (/^\s*(javascript|data|vbscript):/i.test(str)) sink.errors.push(`${where}: unsafe link in ${prop}.`);
    else if (isAsset) sink.assets.push(str);
    else sink.links.push(str);
  }
}

function fieldEntries(pc: PlanComponent): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const [k, v] of Object.entries(pc)) if (!RESERVED.has(k)) out.push([k, v]);
  for (const [k, v] of Object.entries(pc.fields ?? {})) out.push([k, v]);
  return out;
}

/** Count every owner so keeping one's own ID only passes when it is unique. */
export function collectIds(node: any, acc = new Map<string, number>()): Map<string, number> {
  if (node && typeof node === "object" && !Array.isArray(node)) {
    if (typeof node.id === "string" && node.id) acc.set(node.id, (acc.get(node.id) ?? 0) + 1);
    for (const v of Object.values(node)) collectIds(v, acc);
  }
  return acc;
}

export function reserveHtmlId(ids: Map<string, number>, id: unknown, label: string, errors: string[], current?: unknown) {
  if (typeof id !== "string") errors.push(`${label}: id must be a string.`);
  else if (!/^\S+$/.test(id)) errors.push(`${label}: id "${id}" may not contain spaces.`);
  else if ((ids.get(id) ?? 0) > (id === current ? 1 : 0)) errors.push(`${label}: id "${id}" is already used on this page.`);
  else ids.set(id, 1);
}

export class PlanCompiler {
  constructor(private aem: AemClient, private registry: ComponentRegistry, private policies: PolicyResolver, private limit: number) {}

  private async isPanelContainer(rt: string): Promise<boolean> {
    for (const n of PANEL_CONTAINERS) if (await this.registry.extendsCore(rt, n)) return true;
    return false;
  }

  async compile(plan: BuildPlan): Promise<Compiled> {
    const sink: BuildSink = { ...newSink(), count: 0, styleClasses: [] };
    const { errors, warnings } = sink;
    const ctx = await this.policies.pageContext(plan.page);
    if (plan.template && plan.template !== ctx.template) errors.push(`Page uses template ${ctx.template ?? "(none)"}, but the plan was written for ${plan.template}.`);
    const parentRel = plan.parent.startsWith("/") ? plan.parent.split("/jcr:content/")[1] ?? "" : plan.parent.replace(/^jcr:content\/?/, "").replace(/\/$/, "");
    const parentPath = `${ctx.page}/jcr:content${parentRel ? `/${parentRel}` : ""}`;
    if (plan.parent.startsWith("/") && !plan.parent.startsWith(`${ctx.page}/jcr:content`)) errors.push(`parent ${plan.parent} is not inside page ${ctx.page}.`);

    const parentNode: any = parentRel ? getDeep(ctx.content, parentRel) : ctx.content;
    if (!parentNode || typeof parentNode !== "object") errors.push(`Parent ${parentPath} does not exist. Containers on this page are listed by aem_inventory.`);
    const parentRt: string | undefined = parentNode?.["sling:resourceType"];
    const existing = parentNode ? Object.keys(parentNode).filter((k) => parentNode[k] && typeof parentNode[k] === "object" && !Array.isArray(parentNode[k])) : [];

    if (plan.position && plan.position !== "last" && plan.position !== "first") {
      const m = plan.position.match(/^(before|after) (\S+)$/);
      if (!m) errors.push(`position must be 'first', 'last', 'before <name>' or 'after <name>'.`);
      else if (!existing.includes(m[2])) errors.push(`position refers to "${m[2]}", which is not a child of ${parentPath} (children: ${existing.join(", ") || "none"}).`);
    }

    let allowed: string[] | null = null;
    let parentIsPanel = false;
    let childPolicy: ResolvedPolicy | null = null;
    if (parentRt) {
      const parentComp = await this.registry.component(parentRt);
      if (parentComp && !parentComp.isContainer) errors.push(`Parent ${parentPath} (${parentRt}) is not a container.`);
      parentIsPanel = await this.isPanelContainer(parentRt);
      const pol = await this.policies.policyFor(ctx, parentRel, parentRt);
      childPolicy = await this.policies.childPolicy(ctx, parentRel, pol, parentIsPanel);
      if (childPolicy) allowed = (await this.policies.allowedComponents(childPolicy.node)).resourceTypes;
      else warnings.push(ctx.editable ? `No policy mapping found for ${parentRel} (none exists, or the AEM account cannot read the template's policies); allowed components could not be checked.` : `Static template (${ctx.template}); allowed components come from the design and were not checked.`);
      if (parentIsPanel && allowed && !allowed.length) allowed = null;
    }

    if (allowed && childPolicy) {
      const policy = childPolicy;
      for (const type of new Set(plan.components.map(c => c.type))) {
        const rt = type.replace(/^\/(apps|libs)\//, "");
        if (!policy || !rt.includes("/") || allowed.includes(rt)) continue;
        const deployed = await this.registry.component(rt);
        if (!deployed) continue;
        const current = [policy.node.components ?? []].flat();
        warnings.push(`Shared policy proposal for ${policy.path}: preserve ${JSON.stringify(current)} and add ${deployed.path} to components. Review all affected templates and obtain explicit policy approval first.`);
      }
    }
    const ids = collectIds(ctx.content);
    const names = new Set(existing);
    const nodes: { name: string; tree: any }[] = [];
    for (const [i, pc] of plan.components.entries()) {
      const where = `components[${i}]`;
      if (parentIsPanel) await this.checkPanelItem(pc, allowed, where, errors);
      const r = await this.compileOne(pc, ctx, allowed, parentRel, names, where, sink, ids);
      if (r) nodes.push(r);
    }
    if (sink.count > this.limit) errors.push(`Plan has ${sink.count} components; the limit is ${this.limit}. Split it.`);
    const scope = formScope(ctx.content, parentRel);
    for (const n of nodes) inspectTree(n.tree, parentRel + "/" + n.name, scope !== ctx.content, errors, warnings);
    checkConditions(sink.conditions, [scope, ...nodes.map(n => n.tree)], errors);
    await checkReferences(this.aem, sink);

    return {
      page: ctx.page,
      parentPath,
      parentRel,
      nodes,
      errors,
      warnings,
      count: sink.count,
      styleClasses: sink.styleClasses,
      parentSnapshot: { children: existing, lastModified: parentNode ? (await this.aem.getJson(parentPath, 0))["jcr:lastModified"] : undefined },
    };
  }

  /**
   * Items of an accordion, tabs or carousel. Which components may be items is the panel container's
   * policy (checked like any allowed-children list). Where the template maps no such policy, only
   * Containers are accepted, the usual convention.
   */
  private async checkPanelItem(child: PlanComponent, allowed: string[] | null, where: string, errors: string[]) {
    if (!allowed) {
      const crt = typeof child?.type === "string" && child.type.includes("/") ? child.type : undefined;
      if (!crt || !(await this.registry.extendsCore(crt, "container"))) errors.push(`${where}: the template maps no allowed components for this accordion, tabs or carousel, so its items must be Containers, given by full resource type.`);
    }
    if (!child?.["cq:panelTitle"] && !child?.panelTitle && !(child?.fields as any)?.["cq:panelTitle"] && !(child?.fields as any)?.panelTitle) errors.push(`${where}: panel items need panelTitle.`);
  }

  async resolveType(type: string, allowed: string[] | null, where: string, errors: string[]): Promise<string | undefined> {
    if (type.includes("/")) {
      const rt = type.replace(/^\/(apps|libs)\//, "");
      if (!(await this.registry.component(rt))) {
        errors.push(`${where}: component ${rt} is not deployed.`);
        return undefined;
      }
      if (allowed && !allowed.includes(rt)) errors.push(`${where}: ${rt} is not allowed in this container (allowed: ${allowed.join(", ")}).`);
      return rt;
    }
    if (!allowed) {
      errors.push(`${where}: short type "${type}" needs a known container policy; use the full resource type.`);
      return undefined;
    }
    const m = allowed.filter((rt) => rt.endsWith(`/${type}`));
    if (m.length === 1) return m[0];
    if (m.length > 1) errors.push(`${where}: type "${type}" is ambiguous (${m.join(", ")}); use the full resource type.`);
    else errors.push(`${where}: no allowed component matches "${type}" (allowed: ${allowed.join(", ")}).`);
    return undefined;
  }

  private async compileOne(pc: PlanComponent, ctx: PageContext, allowed: string[] | null, parentRel: string, siblings: Set<string>, where: string, sink: BuildSink, ids: Map<string, number>): Promise<{ name: string; tree: any } | null> {
    const { errors, warnings } = sink;
    sink.count++;
    if (!pc || typeof pc.type !== "string") {
      errors.push(`${where}: every component needs a "type".`);
      return null;
    }
    const rt = await this.resolveType(pc.type, allowed, where, errors);
    if (!rt) return null;
    const label = `${where} (${rt.split("/").pop()})`;
    const comp = (await this.registry.component(rt))!;
    const fields = await this.registry.fields(rt);
    const byProp = new Map(fields.map((f) => [f.property, f]));

    // node name
    let name = pc.name ? nodeName(pc.name) : nodeName(rt.split("/").pop()!);
    if (pc.name && name !== pc.name) warnings.push(`${label}: name "${pc.name}" stored as "${name}".`);
    if (pc.name && siblings.has(name)) errors.push(`${label}: a sibling named "${name}" already exists.`);
    if (!pc.name) {
      let i = 0;
      const base = name;
      while (siblings.has(name)) name = `${base}_${++i}`;
    }
    siblings.add(name);
    const rel = parentRel ? `${parentRel}/${name}` : name;

    const tree: any = { "jcr:primaryType": "nt:unstructured", "sling:resourceType": rt };
    if (pc[responsiveGrid]) tree["cq:responsive"] = pc[responsiveGrid];
    const acknowledged = new Set<string>(); // fields the plan sets to null on purpose
    const seen = new Set<string>();
    for (const [key, value] of fieldEntries(pc)) {
      let prop = key;
      if (!byProp.has(key) && !SYSTEM_PROPS.has(key)) {
        const alias = ALIASES[key]?.find((a) => byProp.has(a) || SYSTEM_PROPS.has(a));
        if (alias) prop = alias;
      }
      if (seen.has(prop)) errors.push(`${label}: duplicate field "${prop}".`);
      seen.add(prop);
      const schema = byProp.get(prop);
      if (!schema && !SYSTEM_PROPS.has(prop)) {
        errors.push(`${label}: "${key}" is not a dialog field (fields: ${fields.map((f) => f.property).join(", ") || "none"}).`);
        continue;
      }
      if (value === null) {
        acknowledged.add(prop);
        continue;
      }
      const v = convertField(schema, prop, value, sink, label);
      if (v === undefined || v === "") continue; // an empty form value stores nothing
      setDeep(tree, prop, v);
      if (schema?.rich) tree.textIsRich = "true"; // the rich text editor always posts this with its value
    }

    // what every save of this dialog writes
    for (const f of fields) if (f.hiddenValue !== undefined && getDeep(tree, f.property) === undefined) setDeep(tree, f.property, f.hiddenValue);

    for (const [source,flag] of inheritanceFields) {
      const schema = byProp.get(flag);
      if (!schema?.checkbox || !tree[source] || acknowledged.has(flag)) continue;
      if (tree[flag] === undefined) tree[flag] = convertField(schema,flag,false,sink,label);
      else if (String(tree[flag]) === schema.checkbox.value)
        warnings.push(label + ": " + flag + " may override explicit " + source + ".");
    }

    // image: make authored values take effect, and require alt or decorative
    const imageLike = (await this.registry.extendsCore(rt, "image")) || (byProp.has("isDecorative") && byProp.has("alt"));
    if (imageLike) {
      const decorative = String(tree.isDecorative) === "true";
      const inherits = String(tree.altValueFromDAM) === "true" || String(tree.altValueFromPageImage) === "true";
      if (tree.fileReference !== undefined && tree.alt === undefined && !decorative && !inherits) errors.push(`${label}: image needs "alt" text, isDecorative: true, or an explicit altValueFromDAM: true.`);
    }

    for (const f of fields) {
      if (!f.required || getDeep(tree, f.property) !== undefined || f.defaultValue !== undefined || f.hiddenValue !== undefined) continue;
      if (imageLike && f.property === "alt") continue; // covered by the rule above
      if (acknowledged.has(f.property)) warnings.push(`${label}: required field ${f.property} left empty on purpose.`);
      else if (f.conditional) warnings.push(`${label}: ${f.property} is required when the dialog shows it; it is empty here.`);
      else errors.push(`${label}: required field ${f.property} is missing (set it, or set it to null to leave it empty on purpose).`);
    }

    if (tree.id !== undefined) reserveHtmlId(ids, tree.id, label, errors);

    // styles
    const policy = await this.policies.policyFor(ctx, rel, rt);
    checkSwatches(fields, tree, policy?.node, sink, label);
    if (pc.styles?.length) {
      if (!policy) errors.push(`${label}: styles requested but the template maps no policy for ${rt} here.`);
      else {
        const { ids: styleIds, classes, errors: se } = this.policies.resolveStyles(this.policies.styleGroups(policy.node), pc.styles);
        se.forEach((e) => errors.push(`${label}: ${e}`));
        sink.styleClasses.push(classes);
        if (styleIds.length) tree["cq:styleIds"] = styleIds;
      }
    }

    // children
    if (pc.children?.length) {
      if (!comp.isContainer) {
        errors.push(`${label}: ${rt} is not a container and cannot have children.`);
      } else {
        const isPanel = await this.isPanelContainer(rt);
        // New ancestors are absent from ctx.content. Carry their effective list
        // down the plan, including explicit empty restrictions.
        let childAllowed = policy?.node.components != null
          ? (await this.policies.allowedComponents(policy.node)).resourceTypes
          : isPanel ? null : allowed;
        if (isPanel && childAllowed && !childAllowed.length) childAllowed = null;
        if (!childAllowed && !isPanel) warnings.push(`${label}: no policy mapping resolved for ${rt} here. Verify allowed children in the editor.`);
        const childNames = new Set<string>();
        for (const [i, child] of pc.children.entries()) {
          const cw = `${where}.children[${i}]`;
          if (isPanel) await this.checkPanelItem(child, childAllowed, cw, errors);
          const r = await this.compileOne(child, ctx, childAllowed, rel, childNames, cw, sink, ids);
          if (r) tree[r.name] = r.tree;
        }
        // A single component would replace this container in its parent.
        const teaser = teaserCandidate(tree, allowed);
        if (teaser) {
          const alternative = await this.policies.policyFor(ctx, rel, teaser);
          const classes = this.policies.defaultClasses(alternative?.node);
          const hint = classes ? ` (defaultClasses: ${classes})` : "";
          const warning = `${parentRel}: check whether one allowed Teaser (${teaser})${hint} can own the heading, content and action before assembling separate components.`;
          if (!warnings.includes(warning)) warnings.push(warning);
        }
      }
    }
    return { name, tree };
  }
}

export function checkSwatches(fields: FieldSchema[], values: Record<string, unknown>, policy: any, sink: Sink, where: string) {
  const normalize = (value: unknown) => String(value).toLowerCase().replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
  const swatches = [policy?.allowedColorSwatches ?? []].flat().map(normalize);
  for (const field of fields) {
    if (field.widget !== "colorfield") continue;
    const value = values[field.property] ?? getDeep(values, field.property);
    if (!value) continue;
    if (!/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(String(value))) {
      sink.errors.push(where + ": expected a hex color for " + field.property);
    } else if (swatches.length && !swatches.includes(normalize(value))) {
      const messages = String(policy.backgroundColorSwatchesOnly) === "true" ? sink.errors : sink.warnings;
      messages.push(where + ": " + field.property + " is outside the policy swatches (" + swatches.join(", ") + ").");
    }
  }
}

/** Assets and internal links a plan refers to must exist. */
export async function checkReferences(aem: AemClient, sink: Sink) {
  for (const path of new Set(sink.fragments)) {
    try {
      const content = await aem.getJson(path + "/jcr:content", 0);
      const type = String(content["sling:resourceType"] ?? "");
      if (!/\/xfpage$/.test(type) && !content["cq:xfVariantType"]) {
        sink.errors.push("Expected an Experience Fragment variation at " + path);
      } else {
        sink.warnings.push("Confirm shared fragment compatibility: " + path + " uses " + (content["cq:template"] ?? type));
      }
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
      sink.errors.push("Experience Fragment variation not found: " + path);
    }
  }
  const checks = [...new Set(sink.assets)].map(path => ({ path, missing: `Asset not found in DAM: ${path}` }));
  for (const l of new Set(sink.links)) {
    if (l.startsWith("/content/")) {
      const p = l.replace(/[#?].*$/, "").replace(/\.html$/, "");
      checks.push({ path: p, missing: `Internal link target not found: ${l}` });
    } else if (!/^(https?:|mailto:|tel:|#|\/)/i.test(l)) sink.warnings.push(`Unusual link: ${l}`);
  }
  // URLs with distinct queries or anchors can share a lookup, but keep each diagnostic.
  // Never reuse results between validation passes (including preview and apply).
  const lookups = new Map<string, Promise<boolean>>();
  const reads = orderedReads(checks, aem.readConcurrency, ({ path }) => {
    if (!lookups.has(path)) lookups.set(path, aem.exists(path));
    return lookups.get(path)!;
  });
  for await (const [check, result] of reads) {
    if (result.status === "rejected") throw result.reason;
    if (!result.value) sink.errors.push(check.missing);
  }
  if (sink.spanClasses.length) sink.warnings.push(`Rich text uses span classes ${[...new Set(sink.spanClasses)].join(", ")}; confirm they exist in the served CSS (browser check).`);
}
