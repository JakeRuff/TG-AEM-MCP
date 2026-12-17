import { isConditionList } from "./conditions.js";
import { AemClient, AemError } from "./aem.js";

export interface FieldSchema {
  /** property name relative to the component node; may contain "/" when the dialog writes to a child node */
  property: string;
  label?: string;
  widget: string; // last segment of the Granite resource type, e.g. "textfield", "richtext"
  required?: boolean;
  /** shown or required only in some dialog states (show/hide groups, policy switches) */
  conditional?: boolean;
  options?: { value: string; text?: string }[];
  /** AEM fills the options at render time through a datasource, usually from the policy */
  dynamicOptions?: boolean;
  runtimeBinding?: "form controls" | "control options";
  multi?: boolean; // non-composite multifield or multi-select → String[]
  composite?: boolean; // composite multifield → child node with item0..n
  subfields?: FieldSchema[];
  checkbox?: { value: string; uncheckedValue?: string };
  typeHint?: string;
  /** rich text editor: saving the dialog also writes textIsRich=true */
  rich?: boolean;
  /** hidden input with a fixed value that every dialog save writes */
  hiddenValue?: string;
  defaultValue?: unknown;
  description?: string;
  tab?: string;
}

export interface ComponentInfo {
  resourceType: string;
  path: string;
  title?: string;
  group?: string;
  isContainer: boolean;
  /** resourceType chain, starting with this component */
  chain: string[];
}

/** Granite's include, and Core Components' own variants of it (Teaser pulls in the Image dialog's asset tab through core/wcm/components/include/imagedelegate). */
const INCLUDE = /(^|\/)include(\/[a-z]+)?$/;
const MULTIFIELD = /\/multifield$/;

interface Cx {
  tabs: string[];
  conditional: boolean;
  includes: string[]; // include paths being expanded right now (cycle guard only)
  lenientNames: boolean; // inside a multifield item, names without "./" are normal
}

/** Resolves components and their deployed dialogs from the repository (classic AEM 6.5). */
export class ComponentRegistry {
  // Promises are cached, not values: parallel tool calls must wait for the same lookup instead of
  // seeing a half-finished one.
  private comps = new Map<string, Promise<ComponentInfo | null>>();
  private dialogs = new Map<string, Promise<FieldSchema[]>>();

  constructor(private aem: AemClient) {}

  /** Forget everything read so far (after a deployment changed dialogs or components). */
  clear() {
    this.comps.clear();
    this.dialogs.clear();
  }

  component(resourceType: string): Promise<ComponentInfo | null> {
    return this.resolve(normalize(resourceType), []);
  }

  async requireComponent(resourceType: string) {
    const comp = await this.component(resourceType);
    if (!comp) throw new AemError(`Component not found: ${normalize(resourceType)}`, 404);
    return comp;
  }

  private resolve(rt: string, trail: string[]): Promise<ComponentInfo | null> {
    let p = this.comps.get(rt);
    if (!p) {
      p = this.load(rt, trail);
      this.comps.set(rt, p);
      p.catch(() => this.comps.delete(rt)); // a failed read is not an answer; try again next time
    }
    return p;
  }

  private async load(rt: string, trail: string[]): Promise<ComponentInfo | null> {
    for (const root of ["/apps/", "/libs/"]) {
      let node: any;
      try {
        node = await this.aem.getJson(root + rt, 0);
      } catch (e: any) {
        if (e.status === 404) continue;
        throw e;
      }
      let isContainer = truthy(node["cq:isContainer"]);
      let chain = [rt];
      const sup = typeof node["sling:resourceSuperType"] === "string" ? normalize(node["sling:resourceSuperType"]) : undefined;
      if (sup && sup !== rt && !trail.includes(sup)) {
        const sc = await this.resolve(sup, [...trail, rt]);
        chain = [rt, ...(sc ? sc.chain : [sup])];
        isContainer ||= !!sc?.isContainer;
      }
      return { resourceType: rt, path: root + rt, title: node["jcr:title"], group: node.componentGroup, isContainer, chain };
    }
    return null;
  }

  /** True when the component is (or extends) a core component of the given name, e.g. "container", "accordion". */
  async extendsCore(resourceType: string, coreName: string): Promise<boolean> {
    const c = await this.component(resourceType);
    return !!c?.chain.some((rt) => new RegExp(`^core/wcm/components/${coreName}/v\\d+/${coreName}$`).test(rt));
  }

  /**
   * Dialog fields. Prefers the Sling Resource Merger view (/mnt/override), which is what the
   * editor opens; falls back to walking the super-type chain.
   */
  fields(resourceType: string): Promise<FieldSchema[]> {
    const rt = normalize(resourceType);
    let p = this.dialogs.get(rt);
    if (!p) {
      p = this.loadFields(rt);
      this.dialogs.set(rt, p);
      p.catch(() => this.dialogs.delete(rt));
    }
    return p;
  }

  private async loadFields(rt: string): Promise<FieldSchema[]> {
    const comp = await this.requireComponent(rt);
    const acc = new Map<string, FieldSchema>();
    const hints = new Map<string, string>();
    const cx: Cx = { tabs: [], conditional: false, includes: [], lenientNames: false };

    let merged: any;
    try {
      merged = await this.aem.getJson(`/mnt/override${comp.path}/_cq_dialog`, "infinity");
    } catch {
      merged = undefined;
    }
    if (merged && Object.keys(merged).length > 1) {
      await this.collect(merged, acc, cx, hints);
    } else {
      for (const r of comp.chain) {
        const c = await this.component(r);
        if (!c) continue;
        try {
          await this.collect(await this.aem.getJson(`${c.path}/_cq_dialog`, "infinity"), acc, cx, hints);
        } catch (e: any) {
          if (e.status !== 404) throw e;
        }
      }
    }
    for (const [prop, hint] of hints) {
      const f = acc.get(prop);
      if (!f) continue;
      f.typeHint = hint;
      if (hint.endsWith("[]") && !f.composite) f.multi = true;
    }
    return [...acc.values()];
  }

  /** Absolute include paths are read as given; relative ones resolve like resource types, /apps before /libs. */
  private async readInclude(path: string): Promise<any | undefined> {
    const normalized = path.replace(/(^|\/)cq:dialog(?=\/|$)/g, "$1_cq_dialog");
    const candidates = normalized.startsWith("/") ? [normalized] : [`/apps/${normalized}`, `/libs/${normalized}`];
    if (candidates[0].startsWith("/apps/")) candidates.unshift("/mnt/override" + candidates[0]);
    for (const candidate of candidates) {
      try {
        return await this.aem.getJson(candidate, "infinity");
      } catch {
        /* e.g. the Styles tab under /libs: not readable as content, and not a field */
      }
    }
    return undefined;
  }

  private async collect(node: any, acc: Map<string, FieldSchema>, cx: Cx, hints: Map<string, string>): Promise<void> {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    if (truthy(node["sling:hideResource"])) return;
    const rt: string = typeof node["sling:resourceType"] === "string" ? node["sling:resourceType"] : "";
    const conditional = cx.conditional || isConditional(node);

    if (INCLUDE.test(rt) && typeof node.path === "string" && !node.name) {
      // The same snippet is often included more than once, so only a snippet that includes itself
      // is skipped. Paths computed at render time (${…}) cannot be followed.
      if (node.path.includes("${") || cx.includes.includes(node.path) || cx.includes.length >= 8) return;
      const inc = await this.readInclude(node.path);
      if (inc) await this.collect(inc, acc, { ...cx, conditional, includes: [...cx.includes, node.path] }, hints);
      return;
    }

    const title = node["jcr:title"];
    const tabs = title && node.items && !node.name ? [...cx.tabs, String(title)] : cx.tabs;
    const here: Cx = { ...cx, tabs, conditional };

    if (typeof node.name === "string" && node.name.includes("@TypeHint")) {
      if (typeof node.value === "string") hints.set(node.name.replace(/^\.\//, "").split("@")[0], node.value);
      return;
    }

    if (MULTIFIELD.test(rt) && node.field && typeof node.field === "object") {
      const f = node.field;
      const composite = truthy(node.composite);
      const prop = fieldName(f, true);
      if (prop && !acc.has(prop)) {
        const schema: FieldSchema = {
          property: prop,
          label: node.fieldLabel ?? f.fieldLabel,
          widget: composite ? "multifield(composite)" : `multifield(${widgetOf(f)})`,
          required: truthy(node.required) || undefined,
          conditional: conditional || undefined,
          tab: tabs.join(" > ") || undefined,
          description: node.fieldDescription,
        };
        if (composite) {
          schema.composite = true;
          const sub = new Map<string, FieldSchema>();
          const subHints = new Map<string, string>();
          for (const child of childNodes(f)) await this.collect(child, sub, { tabs: [], conditional: false, includes: cx.includes, lenientNames: true }, subHints);
          for (const [p, h] of subHints) {
            const nested = sub.get(p);
            if (!nested) continue;
            nested.typeHint = h;
            if (h.endsWith("[]") && !nested.composite) nested.multi = true;
          }
          schema.subfields = [...sub.values()];
          if (isConditionList(schema)) {
            sub.get("source")!.runtimeBinding = "form controls";
            sub.get("dataDropdown")!.runtimeBinding = "control options";
          }
        } else {
          const inner = describe(f, prop, tabs, conditional);
          schema.multi = true;
          schema.options = inner.options;
          schema.dynamicOptions = inner.dynamicOptions;
        }
        acc.set(prop, schema);
      }
      return;
    }

    const prop = fieldName(node, cx.lenientNames);
    if (prop && !prop.includes("@") && !prop.split("/").includes("..")) {
      const fresh = describe(node, prop, tabs, conditional);
      const prev = acc.get(prop);
      if (!prev) acc.set(prop, fresh);
      else mergeDuplicate(prev, fresh);
    }
    for (const child of childNodes(node)) await this.collect(child, acc, here, hints);
  }
}

function normalize(resourceType: string): string {
  return resourceType.replace(/^\/(apps|libs)\//, "");
}

function truthy(v: unknown) {
  return v === true || v === "true";
}

function widgetOf(node: any): string {
  return String(node["sling:resourceType"] ?? "").split("/").pop() || "unknown";
}

function childNodes(node: any): any[] {
  return Object.entries(node)
    .filter(([k, v]) => v && typeof v === "object" && !Array.isArray(v) && !k.startsWith("jcr:") && k !== "granite:data")
    .map(([, v]) => v);
}

/** The property a dialog node writes, or undefined when the node is not a field. */
function fieldName(node: any, lenient: boolean): string | undefined {
  const rt = String(node["sling:resourceType"] ?? "");
  // fileupload stores the DAM path in fileReferenceParameter (core image: ./file + ./fileReference)
  const raw = /fileupload$/.test(rt) && typeof node.fileReferenceParameter === "string" ? node.fileReferenceParameter : node.name;
  if (typeof raw !== "string" || !raw) return undefined;
  if (raw.startsWith("./")) return raw.slice(2);
  // Names without "./" are legal and mean the same (Teaser actions use name="link"). Accept them
  // only on real form widgets, so editor configuration such as RTE plugin entries is not mistaken
  // for a field.
  if (raw.startsWith(":") || raw.startsWith("_") || raw.startsWith("/")) return undefined;
  if (rt && (lenient || /\/form\//.test(rt))) return raw;
  return undefined;
}

/** Marks that the dialog shows or requires a field only in some states. */
function isConditional(node: any): boolean {
  const hide = node["granite:hide"];
  if (hide === true || typeof hide === "string") return true;
  const cls = node["granite:class"];
  if (typeof cls === "string" && /(showhide|toggleable|(^|\s)hide(\s|$))/i.test(cls)) return true;
  const data = node["granite:data"];
  return !!data && typeof data === "object" && Object.keys(data).some((k) => /showhide/i.test(k));
}

function describe(node: any, property: string, tabs: string[], conditional: boolean): FieldSchema {
  const widget = widgetOf(node);
  const schema: FieldSchema = {
    property,
    label: node.fieldLabel ?? (typeof node.text === "string" && node.text ? node.text : undefined),
    widget,
    required: truthy(node.required) || undefined,
    conditional: conditional || undefined,
    multi: truthy(node.multiple) || undefined,
    description: node.fieldDescription,
    tab: tabs.join(" > ") || undefined,
  };
  if (widget === "checkbox" || widget === "switch") {
    schema.checkbox = { value: String(node.value ?? "true"), uncheckedValue: node.uncheckedValue !== undefined ? String(node.uncheckedValue) : undefined };
  } else if (widget === "hidden") {
    if (node.value !== undefined && String(node.value) !== "") schema.hiddenValue = String(node.value);
  } else if (node.value !== undefined && typeof node.value !== "object") {
    schema.defaultValue = node.value;
  }
  if (widget === "richtext") schema.rich = true;
  if (node.datasource && typeof node.datasource === "object") schema.dynamicOptions = true;
  if (node.items && typeof node.items === "object" && /select|radiogroup|buttongroup/.test(widget)) {
    const opts = childNodes(node.items)
      .filter((i) => "value" in i)
      .map((i) => ({ value: String(i.value), text: typeof i.text === "string" ? i.text : undefined }));
    if (opts.length) schema.options = opts;
  }
  return schema;
}

/**
 * Dialogs often declare one property several times: Title has a datasource-driven select and a
 * static fallback select for ./type; Accordion has a multifield, a hidden input and two selects for
 * ./expandedItems. Keep the first visible definition and take over what the others add.
 */
function mergeDuplicate(prev: FieldSchema, fresh: FieldSchema) {
  if (prev.widget === "hidden" && fresh.widget !== "hidden") {
    const hiddenValue = prev.hiddenValue;
    Object.assign(prev, fresh);
    prev.hiddenValue ??= hiddenValue;
    return;
  }
  if (!prev.options && fresh.options) prev.options = fresh.options;
  if (fresh.dynamicOptions) prev.dynamicOptions = true;
  if (fresh.hiddenValue !== undefined) prev.hiddenValue ??= fresh.hiddenValue;
  if (fresh.rich) prev.rich = true;
  prev.label ??= fresh.label;
}
