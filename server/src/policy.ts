import { AemClient, AemError } from "./aem.js";
import { trimJcr } from "./jcr.js";

export interface StyleOption {
  id: string;
  label: string;
  classes: string;
}
export interface StyleGroup {
  label: string;
  multiple: boolean;
  styles: StyleOption[];
}

export interface PageContext {
  page: string;
  template?: string;
  editable: boolean;
  confRoot?: string;
  content: any; // jcr:content to the requested depth, authoring metadata removed
}

export interface ResolvedPolicy {
  /** where the template maps it, relative to policies/jcr:content */
  mapping: string;
  path: string;
  node: any;
}

interface TemplateTrees {
  structure: any | null;
  policies: any | null;
}

/** Resolves editable-template policies. Mutations go through the separate node editor. */
export class PolicyResolver {
  private templates = new Map<string, Promise<TemplateTrees>>();
  private policyNodes = new Map<string, Promise<{ path: string; node: any } | null>>();
  private groups = new Map<string, Promise<string[]>>();

  constructor(private aem: AemClient) {}

  generation = 0;

  clear() {
    this.generation++;
    this.templates.clear();
    this.policyNodes.clear();
    this.groups.clear();
  }

  async pageContext(page: string, depth: number | "infinity" = "infinity"): Promise<PageContext> {
    const p = page.replace(/\.html$/, "").replace(/\/jcr:content.*$/, "");
    let jc: any;
    try {
      jc = await this.aem.getJson(`${p}/jcr:content`, depth);
    } catch (e: any) {
      if (e.status === 404) throw new AemError(`Page not found: ${p}`, 404);
      throw e;
    }
    const template: string | undefined = jc["cq:template"];
    const editable = !!template?.startsWith("/conf/");
    return {
      page: p,
      template,
      editable,
      confRoot: editable ? template!.split("/settings/wcm/templates/")[0] : undefined,
      content: trimJcr(jc),
    };
  }

  trees(template: string): Promise<TemplateTrees> {
    let p = this.templates.get(template);
    if (!p) {
      const read = async (rel: string) => {
        try {
          return await this.aem.getJson(`${template}/${rel}/jcr:content`, "infinity");
        } catch (e: any) {
          if (e.status === 404) return null;
          throw e;
        }
      };
      p = Promise.all([read("structure"), this.readMappings(template)]).then(([structure, policies]) => ({ structure, policies }));
      this.templates.set(template, p);
      p.catch(() => this.templates.delete(template));
    }
    return p;
  }

  /**
   * The template's policy mappings as a tree of { cq:policy } nodes.
   *
   * They are read with a JCR query, not the JSON servlet: on AEM 6.5 the JSON rendering of a
   * mapping node (wcm/core/components/policies/mapping) shows the referenced policy's properties
   * in place of its cq:policy, so the mapping itself is not visible that way.
   */
  private async readMappings(template: string): Promise<any | null> {
    const base = `${template}/policies/jcr:content`;
    let hits: any[] | undefined;
    try {
      const r = await this.aem.queryBuilder({
        path: base,
        property: "cq:policy",
        "property.operation": "exists",
        "p.limit": "-1",
        "p.hits": "selective",
        "p.properties": "jcr:path cq:policy",
      });
      hits = r.hits;
    } catch {
      hits = undefined; // QueryBuilder unavailable: fall back to the JSON servlet below
    }
    if (hits && hits.length) {
      const tree: any = {};
      for (const h of hits) {
        const path = String(h["jcr:path"] ?? h.path ?? "");
        if (path !== base && !path.startsWith(`${base}/`)) continue;
        let n = tree;
        for (const seg of path.slice(base.length).split("/").filter(Boolean)) n = n[seg] ??= {};
        n["cq:policy"] = h["cq:policy"];
      }
      return tree;
    }
    try {
      return await this.aem.getJson(base, "infinity");
    } catch (e: any) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  policyNode(confRoot: string, rel: string): Promise<{ path: string; node: any } | null> {
    const key = `${confRoot}|${rel}`;
    let p = this.policyNodes.get(key);
    if (!p) {
      p = (async () => {
        for (const base of [`${confRoot}/settings/wcm/policies`, "/conf/global/settings/wcm/policies", "/apps/settings/wcm/policies", "/libs/settings/wcm/policies"]) {
          try {
            return { path: `${base}/${rel}`, node: await this.aem.getJson(`${base}/${rel}`, "infinity") };
          } catch (e: any) {
            if (e.status !== 404) throw e;
          }
        }
        return null; // the template points at a policy that no longer exists
      })();
      this.policyNodes.set(key, p);
      p.catch(() => this.policyNodes.delete(key));
    }
    return p;
  }

  /**
   * The policy AEM applies to a component at `rel` (its path below jcr:content).
   *
   * A node that is part of the template structure is mapped at its own path. Anything authors add
   * is mapped under the nearest ancestor that is part of the structure, by resource type:
   * <structure container>/<resource type>. The same component can therefore have different
   * policies (styles, allowed children) in different containers of one template.
   */
  async policyFor(ctx: PageContext, rel: string, resourceType: string): Promise<ResolvedPolicy | null> {
    if (!ctx.editable || !ctx.template || !ctx.confRoot) return null;
    const { structure, policies } = await this.trees(ctx.template);
    if (!policies) return null;
    const segs = rel.split("/").filter(Boolean);
    const at = (tree: any, parts: string[]) => parts.reduce((n: any, k) => (n && typeof n === "object" && !Array.isArray(n) ? n[k] : undefined), tree);
    // Without a readable structure, a node counts as structural when the mapping tree has it.
    const structural = (parts: string[]) => {
      const n = at(structure ?? policies, parts);
      return !!n && typeof n === "object";
    };

    let mapping: string[] | undefined;
    if (segs.length && structural(segs)) mapping = segs;
    else {
      for (let i = segs.length - 1; i >= 0; i--) {
        if (i === 0 || structural(segs.slice(0, i))) {
          mapping = [...segs.slice(0, i), ...resourceType.replace(/^\/(apps|libs)\//, "").split("/")];
          break;
        }
      }
    }
    if (!mapping) return null;
    const node = at(policies, mapping);
    const policyRel = node && typeof node["cq:policy"] === "string" ? node["cq:policy"] : undefined;
    if (!policyRel) return null;
    const found = await this.policyNode(ctx.confRoot, policyRel);
    return found ? { mapping: mapping.join("/"), ...found } : null;
  }

  /** Every place a template maps a policy for this resource type. */
  async mappingsFor(ctx: PageContext, resourceType: string): Promise<{ container: string; policy: string }[]> {
    if (!ctx.editable || !ctx.template) return [];
    const { policies } = await this.trees(ctx.template);
    const suffix = `/${resourceType}`;
    const out: { container: string; policy: string }[] = [];
    const walk = (node: any, rel: string) => {
      if (typeof node?.["cq:policy"] === "string" && rel.endsWith(suffix)) out.push({ container: rel.slice(0, -suffix.length), policy: node["cq:policy"] });
      for (const [k, v] of Object.entries(node ?? {})) if (v && typeof v === "object" && !Array.isArray(v)) walk(v, rel ? `${rel}/${k}` : k);
    };
    walk(policies, "");
    return out;
  }

  /** The editor walks parent editables for a missing components list. Only the
   * child allowlist inherits. Keep policyFor local for styles and settings. */
  async childPolicy(ctx: PageContext, rel: string, direct: ResolvedPolicy | null, panel: boolean) {
    if (panel || direct?.node.components != null || !ctx.editable) return direct;
    const parts = rel.split("/").filter(Boolean);
    while (parts.length > 1) {
      parts.pop();
      const ancestor = parts.reduce((node, key) => node?.[key], ctx.content);
      const type = ancestor?.["sling:resourceType"];
      if (typeof type !== "string") continue;
      const policy = await this.policyFor(ctx, parts.join("/"), type);
      if (policy?.node.components != null) return policy;
    }
    return null;
  }

  /** Allowed child resource types from a container policy ('group:' entries expanded). */
  async allowedComponents(policyNode: any): Promise<{ resourceTypes: string[]; groups: string[] }> {
    let entries: string[] = policyNode?.components ?? [];
    if (typeof entries === "string") entries = [entries];
    const rts = new Set<string>();
    const groups: string[] = [];
    for (const e of entries) {
      if (e.startsWith("group:")) {
        const g = e.slice(6);
        groups.push(g);
        for (const rt of await this.groupMembers(g)) rts.add(rt);
      } else rts.add(e.replace(/^\/(apps|libs)\//, ""));
    }
    return { resourceTypes: [...rts].sort(), groups };
  }

  private groupMembers(group: string): Promise<string[]> {
    let p = this.groups.get(group);
    if (!p) {
      p = (async () => {
        const found = new Set<string>();
        for (const root of ["/apps", "/libs"]) {
          const r = await this.aem.queryBuilder({
            path: root,
            type: "cq:Component",
            property: "componentGroup",
            "property.value": group,
            "p.limit": "-1",
            "p.hits": "selective",
            "p.properties": "jcr:path",
          });
          for (const h of r.hits ?? []) found.add(String(h["jcr:path"] ?? h.path).replace(/^\/(apps|libs)\//, ""));
        }
        return [...found];
      })();
      this.groups.set(group, p);
      p.catch(() => this.groups.delete(group));
    }
    return p;
  }

  /** Applied by the policy even when no style IDs are authored. Never a selectable input. */
  defaultClasses(policyNode: any): string | undefined {
    const raw = policyNode?.["cq:styleDefaultClasses"];
    return [raw].flat().filter(v => typeof v === "string").join(" ").trim().replace(/\s+/g, " ") || undefined;
  }

  styleGroups(policyNode: any): StyleGroup[] {
    const groups = policyNode?.["cq:styleGroups"];
    if (!groups) return [];
    return children(groups).map((g) => ({
      label: g["cq:styleGroupLabel"] ?? "",
      multiple: g["cq:styleGroupMultiple"] === true || g["cq:styleGroupMultiple"] === "true",
      styles: children(g["cq:styles"] ?? {}).map((s) => ({ id: String(s["cq:styleId"]), label: s["cq:styleLabel"] ?? "", classes: s["cq:styleClasses"] ?? "" })),
    }));
  }

  /** The policy's own settings (allowed heading levels, disabled links, default classes, …). */
  settings(policyNode: any): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(policyNode ?? {})) {
      if (v && typeof v === "object" && !Array.isArray(v)) continue;
      if (/^(jcr:|sling:|cq:last|cq:styleGroups|components$)/.test(k)) continue;
      out[k] = v;
    }
    return out;
  }

  /** Resolve each selection to its stored ID and the CSS classes it represents. */
  resolveStyles(groups: StyleGroup[], requested: string[]) {
    const ids: string[] = [];
    const classes: string[] = [];
    const errors: string[] = [];
    const perGroup = new Map<StyleGroup, number>();
    for (const req of requested) {
      const want = req.trim();
      const matches: { g: StyleGroup; s: StyleOption }[] = [];
      for (const g of groups)
        for (const s of g.styles) {
          const full = `${g.label} / ${s.label}`;
          const sameClasses = !!s.classes && s.classes.split(/\s+/).sort().join(" ") === want.split(/\s+/).sort().join(" ");
          if (eq(full, want) || eq(s.label, want) || sameClasses || s.id === want) matches.push({ g, s });
        }
      const exact = matches.filter((m) => eq(`${m.g.label} / ${m.s.label}`, want));
      // Older inventory appended CSS in parentheses. Prefer an actual label, including literal parentheses.
      if (!matches.length) for (const g of groups) for (const s of g.styles) {
        const legacy = s.label + " (" + s.classes + ")";
        if (eq(legacy, want) || eq(g.label + " / " + legacy, want)) matches.push({ g, s });
      }
      const pick = exact.length === 1 ? exact : matches;
      if (pick.length === 0) errors.push(`Style "${req}" is not in this component's policy${groups.length ? ` (available: ${groups.flatMap((g) => g.styles.map((s) => `${g.label} / ${s.label}`)).join(", ")})` : " (the policy has no styles)"}.`);
      else if (pick.length > 1) errors.push(`Style "${req}" is ambiguous: ${pick.map((m) => `"${m.g.label} / ${m.s.label}"`).join(", ")}.`);
      else {
        const { g, s } = pick[0];
        const n = (perGroup.get(g) ?? 0) + 1;
        perGroup.set(g, n);
        if (n > 1 && !g.multiple) errors.push(`Style group "${g.label}" allows only one option.`);
        ids.push(s.id);
        classes.push(s.classes);
      }
    }
    return { ids, classes, errors };
  }

  labelsFor(groups: StyleGroup[], ids: string[]): string[] {
    return ids.map((id) => {
      for (const g of groups) for (const s of g.styles) if (s.id === String(id)) return `${g.label} / ${s.label}`;
      return `unknown:${id}`;
    });
  }
}

function eq(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function children(node: any): any[] {
  return Object.entries(node ?? {})
    .filter(([k, v]) => v && typeof v === "object" && !Array.isArray(v) && !k.startsWith("jcr:"))
    .map(([, v]) => v);
}
