// What a page allows: containers, the component types each accepts, and their fields and styles.
import { AemClient, AemError } from "./aem.js";
import { digest } from "./build.js";
import { ComponentRegistry, FieldSchema } from "./dialog.js";
import { trimJcr } from "./jcr.js";
import { PolicyResolver } from "./policy.js";

const isPanel = (chain: string[]) => chain.some(rt => /^core\/wcm\/components\/(accordion|tabs|carousel)\//.test(rt));

/**
 * Short field signature, e.g. "type:select[h1|h2]" or "actions:multifield{link!,text!}".
 * "!" = required, "!?" = required only in some dialog states, "~" after options = the policy may narrow them.
 */
function signature(f: FieldSchema): string {
  let s = `${f.property}:${f.widget}`;
  if (f.required) s += f.conditional ? "!?" : "!";
  if (f.runtimeBinding) s += "[from " + f.runtimeBinding + "]";
  else if (f.options) s += `[${f.options.map((o) => o.value).join("|")}]${f.dynamicOptions ? "~" : ""}`;
  else if (f.dynamicOptions) s += "[options from policy]";
  if (f.subfields) {
    const parts = f.subfields.map(x => {
      if (x.options || x.runtimeBinding || x.subfields || x.dynamicOptions) return signature(x);
      return x.property + (x.required ? x.conditional ? "!?" : "!" : "");
    });
    s += "{" + parts.join(",") + "}";
  }
  return s;
}

export class Inventory {
  private cache = new Map<string, object>();
  constructor(private aem: AemClient, private registry: ComponentRegistry, private policies: PolicyResolver) {}

  clear() { this.cache.clear(); }

  /** Containers of a page with what each allows. With types: their fields and the styles that apply in each container. */
  async page(page: string, container?: string, types?: string[], all: { fields?: boolean; styles?: boolean } = {}) {
    const includeFields = all.fields ?? !!types;
    const includeStyles = all.styles ?? !!types;
    const ctx = await this.policies.pageContext(page, container ? container.split("/").length + 1 : "infinity");
    const key = digest([this.policies.generation, ctx, container, types, includeFields, includeStyles]);
    const cached = this.cache.get(key);
    if (cached) return cached;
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
        const c = typeof rt === "string" ? await this.registry.component(rt) : null;
        if (c?.isContainer && (!container || r === container)) {
          const pol = await this.policies.policyFor(ctx, r, rt);
          const childPolicy = await this.policies.childPolicy(ctx, r, pol, isPanel(c.chain));
          const allowed = childPolicy ? await this.policies.allowedComponents(childPolicy.node) : null;
          const entry: any = { rel: r, resourceType: rt, children: Object.keys(v).filter((x) => v[x] && typeof v[x] === "object" && !Array.isArray(v[x])), policy: pol?.path ?? null };
          if (childPolicy && childPolicy !== pol) entry.allowedChildrenPolicy = childPolicy.path;
          if (!allowed) entry.allowed = ctx.editable ? "unknown (no policy mapping found here: none exists, or the AEM account cannot read the template's policies)" : "unknown (static template)";
          else {
            const selected = types ? allowed.resourceTypes.filter(t => types.includes(t)) : allowed.resourceTypes;
            const sigKey = allowed.resourceTypes.join("|");
            if (!setKeys.has(sigKey)) {
              setKeys.set(sigKey, `set${setKeys.size + 1}`);
              allowedSets[setKeys.get(sigKey)!] = allowed.resourceTypes;
            }
            entry.allowedSet = setKeys.get(sigKey);
            if (allowed.groups.length) entry.allowedGroups = allowed.groups;
            const styles: Record<string, string> = {};
            if (includeFields || includeStyles) for (const art of selected) {
              const info = await this.registry.component(art);
              if (!info) {
                components[art] ??= { error: "listed in the policy but not deployed" };
                continue;
              }
              if (!components[art]) {
                const e: any = { title: info.title, group: info.group, container: info.isContainer || undefined };
                if (isPanel(info.chain)) e.panels = "check the panel policy for allowed items; use Containers when unmapped and supply panelTitle";
                if (includeFields) e.fields = (await this.registry.fields(art)).map(signature);
                components[art] = e;
              }
              if (!includeStyles) continue;
              // policy of a component an author would add to this container
              const cp = await this.policies.policyFor(ctx, `${r}/__new__`, art);
              if (!cp) continue;
              if (!policyKeys.has(cp.path)) {
                const groups = this.policies.styleGroups(cp.node);
                const settings = this.policies.settings(cp.node);
                if (!groups.length && !Object.keys(settings).length) {
                  policyKeys.set(cp.path, "");
                } else {
                  const key = `p${Object.keys(stylePolicies).length + 1}`;
                  policyKeys.set(cp.path, key);
                  const styles = groups.map(g => ({
                    group: g.label,
                    multiple: g.multiple,
                    options: g.styles.map(st => {
                      const label = g.label + " / " + st.label;
                      const resolved = this.policies.resolveStyles(groups, [label]);
                      const input = !resolved.errors.length && resolved.ids[0] === st.id ? label : st.id;
                      return { input, label: st.label, classes: st.classes };
                    })
                  }));
                  stylePolicies[key] = { path: cp.path, title: cp.node["jcr:title"],
                    defaultClasses: this.policies.defaultClasses(cp.node), styles,
                    settings: Object.keys(settings).length ? settings : undefined };
                }
              }
              if (policyKeys.get(cp.path)) styles[art] = policyKeys.get(cp.path)!;
            }
            if (Object.keys(styles).length) entry.stylePolicy = styles;
          }
          if (types) entry.availability = Object.fromEntries(types.map(type => [type,
            !allowed ? "policy unknown" : !allowed.resourceTypes.includes(type) ? "not listed" :
            components[type]?.error ? "listed, deployment missing" : components[type] ? "allowed and deployed" : "listed"]));
          containers.push(entry);
        }
        await walk(v, r);
      }
    };
    await walk(ctx.content, "");
    if (container && !containers.length) throw Error("Container not found: " + container);
    const data = { page: ctx.page, template: ctx.template, editableTemplate: ctx.editable, containers, allowedSets,
      selectedTypes: types, scope: "allowedSets lists the complete policy. Details may be filtered. Runtime configuration is unverified.",
      components, stylePolicies: includeStyles ? stylePolicies : undefined };
    if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, data);
    return data;
  }

  /** One component type in full: dialog fields with options, its policy in a container, and real authored uses. */
  async component(resourceType: string, args: { page?: string; container?: string; fields?: string[]; examples?: number; exampleRoot?: string }) {
    const info = await this.registry.component(resourceType);
    if (!info) throw new AemError(`Component not deployed: ${resourceType}`);
    const allFields = await this.registry.fields(resourceType);
    const out: any = { ...info, fields: args.fields ? allFields.filter(f => args.fields!.includes(f.property)) : allFields };
    if (args.fields) out.missingFields = args.fields.filter(name => !allFields.some(f => f.property === name));
    let exampleRoot = args.exampleRoot;
    if (args.page) {
      // Only containers can inherit their allowed children from authored ancestors.
      const parent = args.container;
      const depth = !info.isContainer ? 0 : parent ? parent.split("/").length : "infinity";
      const ctx = await this.policies.pageContext(args.page, depth);
      exampleRoot ??= ctx.page;
      const describe = async (rel: string) => {
        const pol = await this.policies.policyFor(ctx, `${rel}/__new__`, info.resourceType);
        const d: any = { container: rel, policy: pol?.path ?? null };
        if (pol) Object.assign(d, { title: pol.node["jcr:title"], defaultClasses: this.policies.defaultClasses(pol.node),
          styles: this.policies.styleGroups(pol.node), settings: this.policies.settings(pol.node) });
        if (info.isContainer) {
          const childPolicy = await this.policies.childPolicy(ctx, `${rel}/__new__`, pol, isPanel(info.chain));
          if (childPolicy) {
            d.allowedChildren = await this.policies.allowedComponents(childPolicy.node);
            if (childPolicy !== pol) d.allowedChildrenPolicy = childPolicy.path;
          }
        }
        return d;
      };
      if (parent !== undefined) out.policy = await describe(parent);
      else out.policies = await Promise.all((await this.policies.mappingsFor(ctx, info.resourceType)).map((m) => describe(m.container)));
    }
    if (args.examples) {
      exampleRoot ??= "/content";
      try {
        const q = await this.aem.queryBuilder({ path: exampleRoot, property: "sling:resourceType", "property.value": info.resourceType, "p.limit": String(args.examples) });
        const examples = [];
        for (const hit of q.hits ?? []) {
          const path = hit.path ?? hit["jcr:path"];
          if (!path) continue;
          try {
            examples.push({ path, content: trimJcr(await this.aem.getJson(path, "infinity")) });
          } catch (error) {
            examples.push({ path, error: String(error) });
          }
        }
        out.example = examples[0] ?? `no existing usage under ${exampleRoot}`;
        if (args.examples > 1) out.examples = examples;
      } catch (error) {
        out.example = { error: String(error) };
      }
    }
    return out;
  }

  /** Every container the template maps a policy for this type, with its styles. A type can differ between two containers of one page. */
  async everywhere(page: string, component: string) {
    this.policies.clear();
    const context = await this.policies.pageContext(page, 0);
    const type = component.replace(/^\/(apps|libs)\//, "");
    const containers = [];
    for (const mapping of await this.policies.mappingsFor(context, type)) {
      const resolved = context.confRoot ? await this.policies.policyNode(context.confRoot, mapping.policy) : null;
      containers.push({ container: mapping.container, mapping: mapping.policy, policy: resolved ? resolved.path : null,
        defaultClasses: this.policies.defaultClasses(resolved?.node), groups: resolved ? this.policies.styleGroups(resolved.node) : [] });
    }
    return { page, template: context.template, component: type, containers };
  }
}
