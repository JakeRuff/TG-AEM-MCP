// Experience Fragments, their export to Adobe Target, and page properties.
// Everything here uses what AEM itself does: the page-creation command the consoles call, the
// properties stored on jcr:content, and the product's own "Export to Adobe Target" servlet.
import { AemClient, AemError } from "./aem.js";
import { Builder, digest } from "./build.js";
import { ComponentRegistry } from "./dialog.js";
import { nodeName } from "./jcr.js";
import { NodeEditor } from "./node-edit.js";

export const XF_ROOT = "/content/experience-fragments";
/** The template AEM's own wizard uses for the fragment itself. Variations use a site template. */
const XF_TEMPLATE = "/libs/cq/experience-fragments/components/experiencefragment/template";
const XF_TYPE = "cq/experience-fragments/components/experiencefragment";
/** AEM's "Export to Adobe Target" action posts here (com.adobe.cq.xf exporter). */
export const TARGET_EXPORTER = "/libs/cq/experience-fragments/content/commons/targetexporter.html";

/** Properties AEM or the template owns. Changing them breaks the page rather than editing it. */
const OWNED = /^(cq:template|cq:templateType|cq:xfVariantType|cq:xfMasterVariation|cq:lastModified|cq:lastModifiedBy|cq:lastReplicat.*|cq:lastRolledout.*|cq:exportedToTarget)$/;

const own = (node: Record<string, unknown>) => Object.fromEntries(Object.entries(node ?? {})
  .filter(([, v]) => v === null || typeof v !== "object" || Array.isArray(v)));

export class Fragments {
  constructor(
    private aem: AemClient, private builder: Builder, private registry: ComponentRegistry,
    private editor: NodeEditor, private allowTargetExport: boolean,
  ) {}

  private async content(page: string) {
    try { return await this.aem.getJson(`${page}/jcr:content`, 1); } catch { return undefined; }
  }

  /** A page's or fragment's own properties, with what a fragment needs for a Target export. */
  async properties(page: string) {
    const jc = await this.content(page);
    if (!jc) throw new AemError(`Page not found: ${page}`);
    // Versioning and node-type bookkeeping is not something an author reads or sets.
    const noise = /^(jcr:(primaryType|mixinTypes|uuid|isCheckedOut|baseVersion|predecessors|versionHistory|created|createdBy)|cq:lastRolledout.*)$/;
    const result: any = { page, properties: Object.fromEntries(Object.entries(own(jc)).filter(([key]) => !noise.test(key))) };
    if (page.startsWith(XF_ROOT + "/")) result.fragment = await this.describe(page, jc);
    return result;
  }

  private async describe(page: string, jc: Record<string, any>) {
    if (jc["sling:resourceType"] === XF_TYPE) {
      const node = await this.aem.getJson(page, 2);
      const variations = Object.entries<any>(node).filter(([, v]) => v?.["jcr:primaryType"] === "cq:Page")
        .map(([name, v]) => ({ path: `${page}/${name}`, title: v["jcr:content"]?.["jcr:title"], type: v["jcr:content"]?.["cq:xfVariantType"], master: v["jcr:content"]?.["cq:xfMasterVariation"] === true || v["jcr:content"]?.["cq:xfMasterVariation"] === "true" || undefined }));
      return { kind: "experience fragment", variations, target: await this.targetSettings(page) };
    }
    return { kind: "variation", type: jc["cq:xfVariantType"] ?? null, master: jc["cq:xfMasterVariation"] === true || jc["cq:xfMasterVariation"] === "true",
      target: await this.targetSettings(page) };
  }

  /** Cloud configuration and export settings are inherited from the fragment and its folders. */
  private async targetSettings(page: string) {
    const found: Record<string, unknown> = {};
    let from: string | undefined;
    for (let path = page; path.length > XF_ROOT.length; path = path.slice(0, path.lastIndexOf("/"))) {
      for (const holder of [`${path}/jcr:content`, path]) {
        let node: Record<string, unknown>;
        try { node = own(await this.aem.getJson(holder, 0)); } catch { continue; }
        for (const [key, value] of Object.entries(node)) {
          const relevant = /target/i.test(key) || (key === "cq:cloudserviceconfigs" && /target/i.test(JSON.stringify(value))) || key === "cq:externalizerName";
          if (relevant && !(key in found)) { found[key] = value; from ??= holder; }
        }
      }
    }
    return Object.keys(found).length ? { ...found, inheritedFrom: from } : null;
  }

  /**
   * The Adobe Target settings of a fragment that already exports, to give another fragment the same.
   * Read from the fragment and its folders, never from a variation: a variation carries the record of
   * its own export, which must not be copied.
   */
  async targetSettingsOf(source: string, destination: string) {
    const kind = async (page: string) => (await this.content(page))?.["cq:xfVariantType"] ? "variation" : "other";
    if (await kind(destination) === "variation") throw new AemError(`Target settings belong on the fragment or its folder, not on a variation. Use ${destination.slice(0, destination.lastIndexOf("/"))}.`);
    const from = await kind(source) === "variation" ? source.slice(0, source.lastIndexOf("/")) : source;
    const found = await this.targetSettings(from);
    const settings = Object.fromEntries(Object.entries(found ?? {}).filter(([key]) => key !== "inheritedFrom" && !/offer|exported|lastExport|exportDate|exportTime/i.test(key)));
    if (!Object.keys(settings).length) throw new AemError(`No Adobe Target settings found on ${from} or its folders.`);
    return settings as Record<string, string | number | boolean | string[]>;
  }

  /** Change page or fragment properties: a reviewed diff on jcr:content, with a receipt. */
  async setProperties(args: { page: string; task: string; set: Record<string, string | number | boolean | string[]>; dryRun: boolean; expected?: string }) {
    const jc = await this.content(args.page);
    if (!jc || !jc["jcr:primaryType"]) throw new AemError(`Page not found: ${args.page}`);
    const owned = Object.keys(args.set).filter(key => OWNED.test(key));
    if (owned.length) throw new AemError(`Not editable as a page property: ${owned.join(", ")}. AEM or the template owns these.`);
    const nested = Object.keys(args.set).filter(key => key.includes("/"));
    if (nested.length) throw new AemError(`Only properties stored directly on the page are supported, not ${nested.join(", ")}.`);
    const result: any = await this.editor.edit({ ...args, path: `${args.page}/jcr:content` });
    if (args.dryRun) {
      // The dialog is the list of properties an author can see. Anything else is stored but invisible there.
      const type = jc["sling:resourceType"];
      const fields = typeof type === "string" ? await this.registry.fields(type).catch(() => []) : [];
      const known = new Set(fields.map(f => f.property));
      const unknown = known.size ? Object.keys(args.set).filter(key => !known.has(key)) : [];
      if (unknown.length) result.note = `Not a field in this page's properties dialog: ${unknown.join(", ")}. It will be stored, but authors will not see it there. Check the name.`;
    }
    return { page: args.page, ...result };
  }

  /**
   * Under a folder: a new Experience Fragment with its first (master) variation.
   * Under an existing fragment: one more variation.
   */
  async create(args: { parentPath: string; name?: string; title: string; template: string; task: string; dryRun: boolean; expected?: string }) {
    const { parentPath, title, template, task, dryRun } = args;
    if (parentPath !== XF_ROOT && !parentPath.startsWith(XF_ROOT + "/")) throw new AemError(`Experience Fragments live under ${XF_ROOT}.`);
    const label = nodeName(args.name ?? title);
    if (!label) throw new AemError("Give a name or title with letters or digits.");
    const errors: string[] = [];
    const warnings: string[] = [];
    const parent = await this.aem.getJson(parentPath, 1).catch(() => undefined);
    if (!parent) errors.push(`Parent not found: ${parentPath}`);
    const addVariation = parent?.["jcr:content"]?.["sling:resourceType"] === XF_TYPE;
    if (parent?.["jcr:content"]?.["cq:xfVariantType"]) errors.push(`${parentPath} is a variation. Use its Experience Fragment as the parent to add a variation, or a folder to create a new fragment.`);
    const fragment = addVariation ? parentPath : `${parentPath}/${label}`;
    const variation = addVariation ? `${parentPath}/${label}` : `${fragment}/master`;
    this.aem.assertWritable(fragment);
    if (await this.aem.exists(addVariation ? variation : fragment)) errors.push(`Already exists: ${addVariation ? variation : fragment}`);
    const initial = await this.aem.getJson(`${template}/initial/jcr:content`, 0).catch(() => undefined);
    if (!(await this.aem.exists(template))) errors.push(`Template not found: ${template}`);
    else if (!initial) errors.push(`${template} is not an editable template. Variations need an Experience Fragment variation template.`);
    const variantType = initial?.["cq:xfVariantType"];
    if (initial && !variantType) errors.push(`${template} is not an Experience Fragment variation template (its initial content sets no cq:xfVariantType). Find one with aem_find templates.`);
    if (variantType && variantType !== "web") warnings.push(`This is a '${variantType}' variation. Only web variations can be exported to Adobe Target.`);
    const plan = { creates: addVariation ? [variation] : [fragment, variation], template, variationType: variantType ?? null, warnings };
    const fingerprint = digest([plan, initial]);
    if (dryRun || errors.length) return { dryRun: true, valid: !errors.length, errors, fingerprint, ...plan };
    if (args.expected !== fingerprint) throw new AemError("Fragment destination or template changed since preview.");

    const receipt = this.builder.newReceipt("page", task, fragment);
    receipt.error = "Fragment creation pending. Check the fragment and variations before retrying.";
    const created = async (path: string, fields: Record<string, string>) => {
      receipt.nodes.push({ path, intended: fields, status: "unknown" });
      this.builder.saveReceipt(receipt);
      await this.aem.postForm("/bin/wcmcommand", { cmd: "createPage", ...fields });
      const ok = await this.aem.exists(path);
      receipt.nodes.at(-1)!.status = ok ? "created" : "missing";
      this.builder.saveReceipt(receipt);
      if (!ok) {
        receipt.error = `AEM accepted the request but ${path} does not exist (the template may not be allowed under this parent).`;
        this.builder.saveReceipt(receipt);
        throw new AemError(`${receipt.error} Already created: ${receipt.nodes.filter(n => n.status === "created").map(n => n.path).join(", ") || "nothing"}.`);
      }
    };
    if (!addVariation) await created(fragment, { parentPath, label, title, template: XF_TEMPLATE });
    await created(variation, { parentPath: fragment, label: addVariation ? label : "master", title, template });
    // The wizard marks the first variation as master. Later variations are not.
    if (!addVariation) {
      await this.aem.postParams(`${variation}/jcr:content`, [["./cq:xfMasterVariation@TypeHint", "Boolean"], ["./cq:xfMasterVariation", "true"]]);
    }
    const stored = (await this.content(variation)) ?? {};
    receipt.readback.mismatches = [
      ...(variantType && stored["cq:xfVariantType"] !== variantType ? [`${variation}: cq:xfVariantType is ${stored["cq:xfVariantType"] ?? "missing"}`] : []),
      ...(!addVariation && String(stored["cq:xfMasterVariation"]) !== "true" ? [`${variation}: not marked as master`] : []),
    ];
    receipt.readback.ok = !receipt.readback.mismatches.length;
    if (receipt.readback.ok) delete receipt.error;
    const file = this.builder.saveReceipt(receipt);
    return { created: plan.creates, variation, variationType: stored["cq:xfVariantType"] ?? null, readback: receipt.readback, warnings,
      receipt: { task, id: receipt.id, file }, editorUrl: `${this.aem.cfg.url}/editor.html${variation}.html`,
      next: "Run aem_inventory on the variation, then add components to it like any page." };
  }

  /** AEM's own "Export to Adobe Target" for one web variation. Offers appear in Target on its next import. */
  async exportToTarget(args: { page: string; action: "export" | "update" | "delete"; task: string; dryRun: boolean; expected?: string }) {
    const { page, action, task, dryRun } = args;
    if (!this.allowTargetExport) throw new AemError("Export to Adobe Target is disabled (AEM_ALLOW_TARGET_EXPORT is not true).");
    if (!page.startsWith(XF_ROOT + "/")) throw new AemError(`Only Experience Fragment variations under ${XF_ROOT} can be exported.`);
    this.aem.assertWritable(page);
    const before = await this.content(page);
    if (!before) throw new AemError(`Page not found: ${page}`);
    const errors: string[] = [];
    const warnings: string[] = [];
    if (before["sling:resourceType"] === XF_TYPE) errors.push("This is the fragment itself. Give the path of one of its variations (aem_read with view properties lists them).");
    else if (before["cq:xfVariantType"] !== "web") errors.push(`Only web variations can be exported. This one is '${before["cq:xfVariantType"] ?? "not a variation"}'.`);
    const target = await this.targetSettings(page);
    if (!target) warnings.push("No Adobe Target cloud configuration was found on this fragment or its folders. AEM refuses the export without one. It is set in the fragment's or folder's properties, Cloud Services tab.");
    if (action !== "delete" && before["cq:lastReplicationAction"] !== "Activate")
      warnings.push("The variation is not published. The offer will reference pages and assets that visitors cannot load until the fragment and its assets are published.");
    const fingerprint = digest([target, action, await this.aem.getJson(page + "/jcr:content", "infinity")]);
    const plan = { fingerprint, would: `${action} in Adobe Target`, page, targetSettings: target, warnings };
    if (dryRun || errors.length) return { dryRun: true, valid: !errors.length, errors, ...plan };

    if (args.expected !== fingerprint) throw new AemError("Variation or Target settings changed since preview.");
    const receipt = this.builder.newReceipt("export", task, page);
    receipt.updates = [{ path: page, before: {}, after: { action } }];
    receipt.error = "Export pending or unverified. Check the offer in Adobe Target before repeating it.";
    this.builder.saveReceipt(receipt);
    let response: Awaited<ReturnType<AemClient["postForm"]>>;
    try {
      response = await this.aem.postForm(TARGET_EXPORTER, { path: page, action });
    } catch (error) {
      receipt.error = String(error);
      this.builder.saveReceipt(receipt);
      throw error;
    }
    const after = (await this.content(page)) ?? before;
    const changed = Object.fromEntries(Object.keys({ ...own(before), ...own(after) })
      .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]) && !/^jcr:lastModified|^cq:lastModified/.test(key))
      .map(key => [key, after[key] ?? null]));
    receipt.readback.ok = Object.keys(changed).some(key => /target|offer|export/i.test(key));
    if (receipt.readback.ok) delete receipt.error;
    else receipt.error = "AEM accepted the export but no changed export markers were observed. Check Target.";
    receipt.updates = [{ path: page, before: {}, after: { action, ...changed } }];
    const file = this.builder.saveReceipt(receipt);
    return { accepted: true, offerVerified: false, readback: receipt.readback, done: `${action} in Adobe Target`, page, aemResponse: (response.json ? JSON.stringify(response.json) : response.text ?? "").slice(0, 300) || `HTTP ${response.status}`,
      markersSetByAem: Object.keys(changed).length ? changed : "none seen", warnings, receipt: { task, id: receipt.id, file },
      next: "AEM accepted the request. Confirm the offer in Adobe Target (Offers, type Experience Fragment) before building an activity on it. Allow time for Target to list it. After later content changes, export again with action update." };
  }
}
