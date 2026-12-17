// Small page-level operations: listing, creating, publishing, undoing and reading served markup.
import { nodeName, trimJcr } from "./jcr.js";
import { getDeep } from "./plan.js";
import { AemClient, AemError } from "./aem.js";
import { Arrange } from "./arrange.js";
import { Builder, digest, rows, type Receipt } from "./build.js";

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
    const receipt = this.builder.newReceipt("page", task, pagePath);
    receipt.nodes = [{ path: pagePath, intended: { title, template }, status: "unknown" }];
    receipt.error = "Creation pending or unverified. Inspect the destination before retrying.";
    this.builder.saveReceipt(receipt);
    await this.aem.postForm("/bin/wcmcommand", { cmd: "createPage", parentPath, label, title, template });
    const saved = await this.aem.getJson(pagePath + "/jcr:content", 0);
    if (saved["jcr:title"] !== title) receipt.readback.mismatches.push("Page title differs.");
    if (saved["cq:template"] !== template) receipt.readback.mismatches.push("Page template differs.");
    receipt.readback.ok = !receipt.readback.mismatches.length;
    receipt.nodes[0].status = "created";
    if (receipt.readback.ok) delete receipt.error;
    const file = this.builder.saveReceipt(receipt);
    return { created: pagePath, readback: receipt.readback, receipt: { task, id: receipt.id, file }, editorUrl: `${this.aem.cfg.url}/editor.html${pagePath}.html` };
  }

  /** Remove what a build created, or restore what a change replaced. Anything edited since is kept and reported. */
  async undo(args: { task: string; receipt: Receipt; fingerprints: string[]; snapshotId?: string; dryRun: boolean; approved?: string[]; expected?: string }) {
    const { receipt, fingerprints } = args;
    if (receipt.target !== this.aem.cfg.url) throw new Error("Receipt belongs to a different instance.");
    if (receipt.kind === "build") return this.builder.remove(args.task, receipt, args.dryRun, args.approved);
    if (receipt.kind === "move") return this.arrange.undoMove(receipt, args.task, args.dryRun, args.expected);
    if (receipt.kind === "remove") return this.arrange.undoRemove(receipt, args.task, args.dryRun, args.expected);
    if (receipt.kind !== "update" || !receipt.readback.ok || !receipt.updates) throw new Error("Only a verified add, change, move or remove can be undone. For a property edit, preview a new change back to the before-values in its receipt.");
    const snapshot = args.snapshotId ? this.builder.loadReceipt(args.task, args.snapshotId) : undefined;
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
    const review = { expected: fingerprints };
    if (!args.dryRun) {
      const checked = await this.builder.update(receipt.page, changes, { task: args.task, dryRun: true, review });
      if (checked.results.some(r => r.action !== "would update")) return checked;
    }
    return this.builder.update(receipt.page, changes, { task: args.task, dryRun: args.dryRun,
      review: args.dryRun ? { capture: fingerprints } : review });
  }

  async snapshot(page: string, section: string, task: string) {
    const path = page + "/jcr:content/" + section;
    const snapshot = trimJcr(await this.aem.getJson(path, "infinity"));
    const receipt = this.builder.newReceipt("snapshot", task, page);
    receipt.nodes = [{ path, snapshot, intended: {}, status: "unknown" }];
    receipt.readback.ok = true;
    return { snapshotId: receipt.id, file: this.builder.saveReceipt(receipt), path };
  }

  async publish(args: { path: string; action: "Activate" | "Deactivate"; task: string; dryRun: boolean; expected?: string }) {
    if (!this.allowPublish) throw new AemError("Publishing is disabled (AEM_ALLOW_PUBLISH is not true).");
    this.aem.assertWritable(args.path);
    const fingerprint = digest(await this.aem.getJson(args.path + "/jcr:content", "infinity"));
    if (args.dryRun) return { would: args.action, path: args.path, fingerprint };
    if (args.expected !== fingerprint) throw new AemError("Page changed since preview.");
    const receipt = this.builder.newReceipt("publish", args.task, args.path);
    receipt.updates = [{ path: args.path, before: {}, after: { action: args.action } }];
    receipt.error = "Replication pending or unverified.";
    this.builder.saveReceipt(receipt);
    await this.aem.postForm("/bin/replicate.json", { cmd: args.action, path: args.path });
    receipt.error = "Request accepted. Delivery has not been verified.";
    const file = this.builder.saveReceipt(receipt);
    return { done: args.action, accepted: true, path: args.path, receipt: { task: args.task, id: receipt.id, file } };
  }
}
