// Move or remove a component that is already on a page, the way the page editor does:
// Sling's own move, order and delete operations on the component node.
import { AemClient, AemError } from "./aem.js";
import { Builder, Receipt, digest, flattenTree, sameTree } from "./build.js";
import { ComponentRegistry } from "./dialog.js";
import { trimJcr } from "./jcr.js";
import { PolicyResolver } from "./policy.js";

const isNode = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const children = (node: Record<string, any>) => Object.keys(node).filter(key => isNode(node[key]));
const isPanel = (chain: string[]) => chain.some(rt => /^core\/wcm\/components\/(accordion|tabs|carousel)\//.test(rt));

export class Arrange {
  constructor(private aem: AemClient, private builder: Builder, private registry: ComponentRegistry, private policies: PolicyResolver) {}

  /** The component and where it sits: its parent, and the sibling that follows it. */
  private async locate(page: string, section: string) {
    if (!section.includes("/")) throw new AemError(`${section} is the page's root. Choose a component inside a container, e.g. root/container/teaser.`);
    const path = `${page}/jcr:content/${section}`;
    this.aem.assertWritable(path);
    const parentPath = path.slice(0, path.lastIndexOf("/"));
    const name = path.slice(path.lastIndexOf("/") + 1);
    let parent: Record<string, any>;
    try { parent = await this.aem.getJson(parentPath, 1); } catch { throw new AemError(`Component not found: ${path}`); }
    const siblings = children(parent);
    if (!siblings.includes(name)) throw new AemError(`Component not found: ${path}`);
    const content = trimJcr(await this.aem.getJson(path, "infinity"));
    return { path, parentPath, name, siblings, next: siblings[siblings.indexOf(name) + 1], content, type: content["sling:resourceType"] as string | undefined };
  }

  /**
   * Delete one component and everything inside it. The receipt keeps the content, so undo can put
   * it back; a version of the page is also saved first where AEM allows it.
   */
  async remove(args: { page: string; section: string; task: string; dryRun: boolean; expected?: string }) {
    const { page, section, task, dryRun } = args;
    const at = await this.locate(page, section);
    const fingerprint = digest(["remove", at.path, at.content]);
    const inside = JSON.stringify(at.content).match(/"sling:resourceType"/g)?.length ?? 1;
    const warnings = inside > 1 ? [`This also removes the ${inside - 1} component(s) inside it.`] : [];
    const plan = { removes: at.path, type: at.type ?? null, title: at.content["jcr:title"] ?? at.content.title, warnings };
    if (dryRun) return { ...plan, fingerprint };
    if (args.expected !== fingerprint) throw new AemError("The component changed since preview.");

    const label = `before-remove-${task}-${Date.now()}`.replace(/[^\w.-]/g, "-").slice(0, 80);
    const receipt = this.builder.newReceipt("remove", task, page);
    receipt.removed = { path: at.path, version: label, next: at.next, snapshot: at.content };
    receipt.error = "Removal pending or interrupted. Read the page before retrying.";
    this.builder.saveReceipt(receipt);
    let version: string | null = label;
    try {
      await this.aem.postForm("/bin/wcmcommand", { cmd: "createVersion", path: page, label, comment: `Before removing ${section}` });
    } catch { version = null; }
    receipt.removed.version = version;
    await this.aem.postForm(at.path, { ":operation": "delete" });
    const gone = !(await this.aem.exists(at.path));
    receipt.readback = { ok: gone, mismatches: gone ? [] : [`${at.path} still exists`] };
    if (gone) delete receipt.error; else receipt.error = "AEM accepted the request but the component is still there.";
    const file = this.builder.saveReceipt(receipt);
    return { removed: at.path, readback: receipt.readback, versionSaved: version, receipt: { task, id: receipt.id, file },
      toRestore: `aem_preview undo with receiptId ${receipt.id} puts it back.` + (version ? ` AEM also saved page version '${version}' (Timeline).` : " AEM did not save a page version.") };
  }

  /** Put a removed component back from its receipt, in its old position. */
  async undoRemove(receipt: Receipt, task: string, dryRun: boolean, expected?: string) {
    const removed = receipt.removed;
    if (!removed || !receipt.readback.ok) throw new AemError("Only a verified removal can be undone.");
    this.aem.assertWritable(removed.path);
    const parentPath = removed.path.slice(0, removed.path.lastIndexOf("/"));
    const name = removed.path.slice(parentPath.length + 1);
    const errors: string[] = [];
    const siblings = await this.aem.getJson(parentPath, 1).then(children).catch(() => null);
    if (!siblings) errors.push(`Container ${parentPath} is no longer there.`);
    else if (siblings.includes(name)) errors.push(`${removed.path} exists again.`);
    const position = removed.next && siblings?.includes(removed.next) ? `before ${removed.next}` : "last";
    const fingerprint = digest([removed, siblings]);
    if (dryRun || errors.length) return { valid: !errors.length, errors, restores: removed.path, position, fingerprint };
    if (expected !== fingerprint) throw new AemError("The container changed since preview.");
    const back = this.builder.newReceipt("undo", task, receipt.page);
    back.nodes = [{ path: removed.path, intended: removed.snapshot, status: "unknown" }];
    back.error = "Restore pending or interrupted.";
    this.builder.saveReceipt(back);
    await this.aem.postParams(parentPath, flattenTree(`./${name}`, removed.snapshot));
    await this.aem.postParams(removed.path, [[":order", position]]);
    const mismatches = sameTree(removed.snapshot, trimJcr(await this.aem.getJson(removed.path, "infinity")));
    const order = children(await this.aem.getJson(parentPath, 1));
    if (position !== (order[order.indexOf(name) + 1] ? "before " + order[order.indexOf(name) + 1] : "last"))
      mismatches.push("Restored component is out of order.");
    if (!mismatches.length) {
      delete back.error;
      back.nodes[0].status = "created";
    }
    back.readback = { ok: !mismatches.length, mismatches: mismatches.slice(0, 20) };
    const file = this.builder.saveReceipt(back);
    return { restored: removed.path, position, readback: back.readback, receipt: { task, id: back.id, file } };
  }

  /** Move a component to another container on the same page, or to another position in its own. */
  async move(args: { page: string; section: string; parent?: string; before?: string; task: string; dryRun: boolean; expected?: string }) {
    const { page, section, task, dryRun } = args;
    const at = await this.locate(page, section);
    const destParent = args.parent ? `${page}/jcr:content/${args.parent}` : at.parentPath;
    this.aem.assertWritable(destParent);
    if (destParent === at.path || destParent.startsWith(at.path + "/")) throw new AemError("A component cannot be moved into itself.");
    const sameParent = destParent === at.parentPath;
    const errors: string[] = [];
    const warnings: string[] = [];
    let dest: Record<string, any> | undefined;
    try { dest = await this.aem.getJson(destParent, 1); } catch { errors.push(`Container not found: ${destParent}`); }
    const destKids = dest ? children(dest).filter(kid => !(sameParent && kid === at.name)) : [];
    if (args.before && !destKids.includes(args.before)) errors.push(`'${args.before}' is not a component in ${destParent}. Components there: ${destKids.join(", ") || "none"}.`);
    if (sameParent && !args.before && !at.next) errors.push("The component is already last in its container. Give before, or another parent.");
    if (dest && !sameParent) {
      const ctx = await this.policies.pageContext(page, "infinity");
      const rel = destParent.slice(`${page}/jcr:content/`.length);
      const info = typeof dest["sling:resourceType"] === "string" ? await this.registry.component(dest["sling:resourceType"]) : null;
      if (!info?.isContainer) errors.push(`${destParent} is not a container.`);
      else {
        const own = await this.policies.policyFor(ctx, rel, dest["sling:resourceType"]);
        const child = await this.policies.childPolicy(ctx, rel, own, isPanel(info.chain));
        const allowed = child ? (await this.policies.allowedComponents(child.node)).resourceTypes : null;
        if (!allowed) warnings.push("The destination has no readable policy, so whether it allows this component could not be checked.");
        else if (at.type && !allowed.includes(at.type)) errors.push(`${at.type} is not allowed in this container. Allowed: ${allowed.join(", ")}.`);
      }
    }
    // Keep the name unless the destination already has one like it.
    let name = at.name;
    for (let n = 1; !sameParent && destKids.includes(name); n++) name = `${at.name}_${n}`;
    const to = `${destParent}/${name}`;
    const position = args.before ? `before ${args.before}` : "last";
    const fingerprint = digest(["move", at.path, at.content, at.siblings, to, destKids, position]);
    const plan = { moves: at.path, to, position, type: at.type ?? null, warnings };
    if (dryRun || errors.length) return { valid: !errors.length, errors, ...plan, fingerprint };
    if (args.expected !== fingerprint) throw new AemError("The component or its containers changed since preview.");

    const receipt = this.builder.newReceipt("move", task, page);
    receipt.moved = { from: at.path, to, previousNext: at.next };
    receipt.error = "Move pending or interrupted. Read the page before retrying.";
    this.builder.saveReceipt(receipt);
    await this.place(at.path, to, position);
    const stored = await this.aem.getJson(destParent, 1).catch(() => ({}));
    const order = children(stored);
    const mismatches = [
      ...(order.includes(name) ? [] : [`${to} does not exist`]),
      ...(!sameParent && await this.aem.exists(at.path) ? [`${at.path} still exists`] : []),
      ...(args.before && order[order.indexOf(name) + 1] !== args.before ? [`${name} is not directly before ${args.before}`] : []),
    ];
    receipt.readback = { ok: !mismatches.length, mismatches };
    if (!mismatches.length) delete receipt.error; else receipt.error = "The move did not end where it was meant to.";
    const file = this.builder.saveReceipt(receipt);
    return { moved: at.path, to, order, readback: receipt.readback, receipt: { task, id: receipt.id, file } };
  }

  private async place(from: string, to: string, position: string) {
    if (from !== to) await this.aem.postForm(from, { ":operation": "move", ":dest": to });
    await this.aem.postParams(to, [[":order", position]]);
  }

  /** Put a moved component back where it was, unless something changed at either end since. */
  async undoMove(receipt: Receipt, task: string, dryRun: boolean, expected?: string) {
    const moved = receipt.moved;
    if (!moved || !receipt.readback.ok) throw new AemError("Only a verified move can be undone.");
    this.aem.assertWritable(moved.from);
    this.aem.assertWritable(moved.to);
    const errors: string[] = [];
    if (!(await this.aem.exists(moved.to))) errors.push(`${moved.to} is no longer there.`);
    if (moved.from !== moved.to && await this.aem.exists(moved.from)) errors.push(`${moved.from} exists again.`);
    const oldParent = moved.from.slice(0, moved.from.lastIndexOf("/"));
    const siblings = children(await this.aem.getJson(oldParent, 1));
    const position = moved.previousNext && siblings.includes(moved.previousNext) ? `before ${moved.previousNext}` : "last";
    const snapshot = errors.length ? null : trimJcr(await this.aem.getJson(moved.to, "infinity"));
    const fingerprint = digest([moved, snapshot, siblings]);
    if (dryRun || errors.length) return { valid: !errors.length, errors, moves: moved.to, to: moved.from, position, fingerprint };
    if (expected !== fingerprint) throw new AemError("The moved component or its container changed since preview.");
    const back = this.builder.newReceipt("undo", task, receipt.page);
    back.moved = { from: moved.to, to: moved.from };
    back.error = "Undo move pending or interrupted.";
    this.builder.saveReceipt(back);
    await this.place(moved.to, moved.from, position);
    const order = children(await this.aem.getJson(oldParent, 1));
    const index = order.indexOf(moved.from.slice(oldParent.length + 1));
    const ok = index >= 0 && (moved.from === moved.to || !(await this.aem.exists(moved.to))) &&
      position === (order[index + 1] ? "before " + order[index + 1] : "last");
    if (ok) delete back.error;
    back.readback = { ok, mismatches: ok ? [] : [`${moved.from} was not restored at the expected position`] };
    const file = this.builder.saveReceipt(back);
    return { moved: moved.to, to: moved.from, readback: back.readback, receipt: { task, id: back.id, file } };
  }
}
