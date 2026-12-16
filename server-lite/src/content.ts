// Small page-level operations: listing, creating, publishing, undoing and reading served markup.
import { load } from "cheerio";
import { AemClient, AemError } from "./aem.js";
import { Arrange } from "./arrange.js";
import { Builder } from "./build.js";
import { nodeName } from "./jcr.js";

/** QueryBuilder returns relative p.properties nested ({"jcr:content":{"metadata":{…}}}); older setups flat. Read either. */
function hitProp(hit: any, rel: string): unknown {
  if (hit?.[rel] !== undefined) return hit[rel];
  return rel.split("/").reduce((n: any, k) => (n && typeof n === "object" ? n[k] : undefined), hit);
}

export class Content {
  constructor(private aem: AemClient, private builder: Builder, private arrange: Arrange, private allowPublish: boolean) {}

  async pages(path: string) {
    const node = await this.aem.getJson(path, 2);
    return Object.entries<any>(node)
      .filter(([, v]) => v?.["jcr:primaryType"] === "cq:Page")
      .map(([k, v]) => ({ path: `${path}/${k}`, title: v["jcr:content"]?.["jcr:title"], template: v["jcr:content"]?.["cq:template"] }));
  }

  async templates(confRoot: string) {
    const root = confRoot.replace(/\/settings\/wcm\/templates\/?$/, "");
    const tpl = await this.aem.getJson(`${root}/settings/wcm/templates`, 3);
    return Object.entries<any>(tpl)
      .filter(([, n]) => n && typeof n === "object" && n["jcr:content"])
      .map(([name, n]) => ({ path: `${root}/settings/wcm/templates/${name}`, title: n["jcr:content"]["jcr:title"], status: n["jcr:content"].status }));
  }

  async assets(root: string, text?: string, mimePrefix?: string, limit = 40) {
    const params: Record<string, string> = {
      path: root, type: "dam:Asset", "p.limit": String(limit), "p.hits": "selective",
      "p.properties": "jcr:path jcr:content/metadata/dc:format jcr:content/metadata/tiff:ImageWidth jcr:content/metadata/tiff:ImageLength jcr:content/metadata/dc:title",
      orderby: "@jcr:content/jcr:lastModified", "orderby.sort": "desc",
    };
    if (text) params.fulltext = text;
    if (mimePrefix) Object.assign(params, { property: "jcr:content/metadata/dc:format", "property.value": `${mimePrefix}%`, "property.operation": "like" });
    const result = await this.aem.queryBuilder(params);
    return (result.hits ?? []).map((h: any) => ({
      path: h["jcr:path"] ?? h.path, format: hitProp(h, "jcr:content/metadata/dc:format"),
      width: hitProp(h, "jcr:content/metadata/tiff:ImageWidth"), height: hitProp(h, "jcr:content/metadata/tiff:ImageLength"),
      title: hitProp(h, "jcr:content/metadata/dc:title"),
    }));
  }

  /** The HTML AEM serves for one element, without scripts, styles or input values. */
  async markup(page: string, selector: string, index = 0) {
    const path = page + ".html";
    const { status, text } = await this.aem.getText(path, "wcmmode=disabled");
    if (status !== 200) throw new AemError(`Page returned HTTP ${status}`);
    const $ = load(text);
    $("script,style,noscript,template").remove();
    $("input").removeAttr("value");
    const matches = $(selector);
    if (index >= matches.length) throw new AemError(`Found ${matches.length} matches for ${selector}. Choose a matching selector and zero-based index.`);
    return { selector, index, matches: matches.length, html: $.html(matches.eq(index)) };
  }

  async createPage(args: { parentPath: string; name?: string; title: string; template: string; task: string; dryRun: boolean }) {
    const { parentPath, title, template, task, dryRun } = args;
    const label = nodeName(args.name ?? title);
    const pagePath = `${parentPath}/${label}`;
    this.aem.assertWritable(pagePath);
    const errors: string[] = [];
    if (!(await this.aem.exists(parentPath))) errors.push(`Parent not found: ${parentPath}`);
    if (await this.aem.exists(pagePath)) errors.push(`Page already exists: ${pagePath}`);
    if (!(await this.aem.exists(template))) errors.push(`Template not found: ${template}`);
    if (dryRun || errors.length) return { valid: !errors.length, errors, creates: [pagePath], template };
    await this.aem.postForm("/bin/wcmcommand", { cmd: "createPage", parentPath, label, title, template });
    if (!(await this.aem.exists(pagePath))) throw new AemError(`AEM accepted the request but ${pagePath} does not exist (template may not be allowed under this parent).`);
    const receipt = this.builder.newReceipt("page", task, pagePath);
    receipt.nodes = [{ path: pagePath, intended: { title, template }, status: "created" }];
    receipt.readback.ok = true;
    const file = this.builder.saveReceipt(receipt);
    return { created: pagePath, receipt: { task, id: receipt.id, file }, editorUrl: `${this.aem.cfg.url}/editor.html${pagePath}.html` };
  }

  /** Remove what a build created, or restore what a change replaced. Anything edited since is kept and reported. */
  async undo(args: { task: string; receiptId: string; dryRun: boolean }) {
    const receipt = this.builder.loadReceipt(args.task, args.receiptId);
    if (receipt.target !== this.aem.cfg.url) throw new Error("Receipt belongs to a different instance.");
    if (receipt.kind === "build") return this.builder.remove(args.task, receipt.id, args.dryRun);
    if (receipt.kind === "move") return this.arrange.undoMove(receipt, args.task, args.dryRun);
    if (receipt.kind === "remove") return this.arrange.undoRemove(receipt, args.task, args.dryRun);
    if (receipt.kind !== "update" || !receipt.readback.ok || !receipt.updates) throw new Error("Only a verified add, change, move or remove can be undone. For a property edit, preview a new change back to the before-values in its receipt.");
    const changes = receipt.updates.map(entry => {
      const set: Record<string, { expected: unknown; value: unknown }> = {};
      let styles;
      for (const [key, expected] of Object.entries(entry.after)) {
        const value = entry.before[key] ?? null;
        if (key === "cq:styleIds") styles = { expected: expected as string[], value: value as string[] };
        else set[key] = { expected, value };
      }
      return { path: entry.path, set, styles };
    });
    return this.builder.update(receipt.page, changes, args);
  }

  async publish(args: { path: string; action: "Activate" | "Deactivate"; dryRun: boolean }) {
    if (!this.allowPublish) throw new AemError("Publishing is disabled (AEM_ALLOW_PUBLISH is not true).");
    this.aem.assertWritable(args.path);
    if (args.dryRun) return { would: args.action, path: args.path };
    await this.aem.postForm("/bin/replicate.json", { cmd: args.action, path: args.path });
    return { done: args.action, path: args.path };
  }
}
