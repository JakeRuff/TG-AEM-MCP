import { contentWarnings } from "./quality.js";
import { formScope, checkConditions } from "./conditions.js";
import { renameSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { AemClient, AemError, orderedReads } from "./aem.js";
import { ComponentRegistry } from "./dialog.js";
import { type PageContext, PolicyResolver } from "./policy.js";
import { inheritanceFields, BuildPlan, Compiled, PlanCompiler, checkSwatches, checkReferences, collectIds, convertField, getDeep, newSink, reserveHtmlId } from "./plan.js";
import { trimJcr } from "./jcr.js";

export interface Receipt {
  id: string;
  kind: "build" | "update" | "page" | "node" | "snapshot" | "export" | "move" | "remove" | "publish" | "upload" | "undo";
  task: string;
  createdAt: string;
  target: string;
  page: string;
  parentPath?: string;
  verifiedOrder?: string[];
  contentAccepted?: boolean;
  nodes: { path: string; intended: any; snapshot?: any; status: "created" | "missing" | "unknown" }[];
  updates?: { path: string; before: Record<string, unknown>; after: Record<string, unknown>; error?: string }[];
  moved?: { from: string; to: string; previousNext?: string };
  removed?: { path: string; version: string | null; next?: string; snapshot: unknown };
  readback: { ok: boolean; mismatches: string[] };
  error?: string;
}

const META = /^(jcr:(created|createdBy|lastModified|lastModifiedBy|uuid|mixinTypes)|cq:(lastModified|lastModifiedBy)|:)/;
/** Sling refuses requests with more than 10,000 parameters by default; stay well below. */
const MAX_PARAMS = 8000;

const isNode = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** Compare intended values against what AEM stored. Returns human-readable mismatches. */
export function compareTree(intended: any, actual: any, path: string, out: string[] = []): string[] {
  if (actual === undefined) {
    out.push(`${path}: missing`);
    return out;
  }
  const intendedChildren: string[] = [];
  for (const [k, v] of Object.entries(intended)) {
    if (META.test(k)) continue;
    if (isNode(v)) {
      intendedChildren.push(k);
      compareTree(v, actual?.[k], `${path}/${k}`, out);
    } else if (!sameValue(v, actual?.[k])) out.push(`${path}@${k}: expected ${JSON.stringify(v)}, found ${JSON.stringify(actual?.[k])}`);
  }
  if (intendedChildren.length > 1) {
    const actualOrder = Object.keys(actual ?? {}).filter((k) => intendedChildren.includes(k));
    if (actualOrder.join("|") !== intendedChildren.join("|")) out.push(`${path}: child order ${actualOrder.join(", ")} (expected ${intendedChildren.join(", ")})`);
  }
  return out;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const aa = Array.isArray(a) ? a : a === undefined || a === null ? [] : [a];
    const bb = Array.isArray(b) ? b : b === undefined || b === null ? [] : [b];
    return aa.length === bb.length && aa.every((x, i) => String(x) === String(bb[i]));
  }
  if (a === undefined || a === null || b === undefined || b === null) return (a ?? undefined) === (b ?? undefined);
  return String(a) === String(b);
}

/** Deep equality ignoring authoring metadata. */
export function sameTree(a: any, b: any): string[] {
  const diffs: string[] = [];
  const childNames = (node: any) => Object.keys(node ?? {}).filter(k => isNode(node[k]));
  const walk = (x: any, y: any, p: string) => {
    if (JSON.stringify(childNames(x)) !== JSON.stringify(childNames(y))) diffs.push(`${p}: child names or order changed`);
    const keys = new Set([...Object.keys(x ?? {}), ...Object.keys(y ?? {})].filter((k) => !META.test(k)));
    for (const k of keys) {
      const xv = x?.[k];
      const yv = y?.[k];
      if (isNode(xv) || isNode(yv)) {
        if (!isNode(xv) || !isNode(yv)) diffs.push(`${p}/${k}: ${isNode(xv) ? "removed" : "added"}`);
        else walk(xv, yv, `${p}/${k}`);
      } else if (!sameValue(xv, yv)) diffs.push(`${p}@${k}: ${JSON.stringify(xv)} → ${JSON.stringify(yv)}`);
    }
  };
  walk(a, b, "");
  return diffs;
}

/** Multifield rows in order, without node names or node types (authors' rows are not always item0..n). */
export function rows(node: any): any[] {
  if (!isNode(node)) return [];
  return Object.values(node)
    .filter(isNode)
    .map((r) => {
      const { "jcr:primaryType": _t, ...rest } = trimJcr(r);
      return rest;
    });
}

function sameRows(a: any[], b: any[]): boolean {
  return a.length === b.length && a.every((r, i) => sameTree(r, b[i]).length === 0);
}

function pushValue(out: [string, string][], name: string, v: unknown) {
  if (v === null || v === undefined) out.push([`${name}@Delete`, ""]);
  else if (Array.isArray(v)) {
    // A multi-value property with no values cannot be posted; removing it is what clears it.
    if (!v.length) return void out.push([`${name}@Delete`, ""]);
    for (const x of v) out.push([name, String(x)]);
    out.push([`${name}@TypeHint`, "String[]"]);
  } else if (typeof v === "boolean") {
    out.push([name, String(v)], [`${name}@TypeHint`, "Boolean"]);
  } else if (typeof v === "number") {
    out.push([name, String(v)], [`${name}@TypeHint`, Number.isInteger(v) ? "Long" : "Double"]);
  } else out.push([name, String(v)]);
}

/**
 * Flatten a node tree into Sling POST parameters, in creation order: each node's type first, then
 * its properties, then its children. Posted in one request, Sling creates the whole tree in one
 * session save, so the tree is stored completely or not at all.
 */
export function flattenTree(prefix: string, tree: any, out: [string, string][] = []): [string, string][] {
  out.push([`${prefix}/jcr:primaryType`, String(tree["jcr:primaryType"] ?? "nt:unstructured")]);
  for (const [k, v] of Object.entries(tree)) if (k !== "jcr:primaryType" && !isNode(v) && v !== null && v !== undefined) pushValue(out, `${prefix}/${k}`, v);
  for (const [k, v] of Object.entries(tree)) if (isNode(v)) flattenTree(`${prefix}/${k}`, v, out);
  return out;
}

const newId = () => `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// One fingerprint per write unit: a whole build, or each component update.
type Review = { capture: string[] } | { expected: readonly string[] };

export class Builder {
  private compiler: PlanCompiler;

  constructor(private aem: AemClient, private registry: ComponentRegistry, private policies: PolicyResolver, private taskDir: string, private limits: { buildComponents: number; updateChanges: number }) {
    this.compiler = new PlanCompiler(aem, registry, policies, limits.buildComponents);
  }

  saveReceipt(r: Receipt): string {
    const dir = join(this.taskDir, safe(r.task), "receipts");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${r.id}.json`);
    const temporary = file + "." + randomUUID() + ".tmp";
    writeFileSync(temporary, JSON.stringify(r, null, 2), { mode: 0o600 });
    renameSync(temporary, file);
    return file;
  }

  newReceipt(kind: Receipt["kind"], task: string, page: string): Receipt {
    return { id: newId(), kind, task, createdAt: new Date().toISOString(), target: this.aem.cfg.url, page, nodes: [], readback: { ok: false, mismatches: [] } };
  }

  loadReceipt(task: string, id: string): Receipt {
    const file = join(this.taskDir, safe(task), "receipts", `${safe(id)}.json`);
    if (!existsSync(file)) throw new AemError(`Receipt not found: ${file}`);
    return JSON.parse(readFileSync(file, "utf8"));
  }

  listReceipts(task: string) {
    const dir = join(this.taskDir, safe(task), "receipts");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => {
        const r: Receipt = JSON.parse(readFileSync(join(dir, f), "utf8"));
        return { id: r.id, kind: r.kind, createdAt: r.createdAt, page: r.page, nodes: r.nodes.map((n) => n.path), updated: r.updates?.map((u) => u.path), moved: r.moved, removed: r.removed && { path: r.removed.path, version: r.removed.version }, readbackOk: r.readback.ok, error: r.error };
      });
  }

  /** A write whose receipt cannot be saved must not happen: check the folder first. */
  private assertCanRecord(task: string) {
    const dir = join(this.taskDir, safe(task), "receipts");
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, ".writable"), "");
    } catch (e: any) {
      throw new AemError(`Cannot write receipts to ${dir} (${e.code ?? e.message}). Set AEM_TASK_DIR to a writable folder; nothing was changed in AEM.`);
    }
  }

  saveEvidence(task: string, name: string, data: unknown): string {
    const dir = join(this.taskDir, safe(task));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, safe(name));
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2), { mode: 0o600 });
    return file;
  }

  async build(plan: BuildPlan, opts: { dryRun: boolean; task: string; review?: Review; onPending?: (id: string) => void }) {
    const compiled = await this.compiler.compile(plan);
    if (opts.review) {
      // JCR stores only IDs. Include selected classes in plan order, even for nested components.
      const fingerprint = digest([plan, compiled.parentSnapshot, compiled.nodes, ...compiled.styleClasses]);
      if ("capture" in opts.review) opts.review.capture[0] = fingerprint;
      else if (opts.review.expected[0] !== fingerprint) {
        compiled.errors.push("Compiled output or selected style classes changed since preview. Review a fresh dry run.");
      }
    }
    for (const n of compiled.nodes) {
      try {
        this.aem.assertWritable(`${compiled.parentPath}/${n.name}`);
      } catch (e: any) {
        compiled.errors.push(e.message);
      }
    }
    const params = compiled.nodes.reduce((n, node) => n + flattenTree(`./${node.name}`, node.tree).length, 0);
    if (params > MAX_PARAMS) compiled.errors.push(`Plan needs ${params} form parameters; the limit for one atomic request is ${MAX_PARAMS}. Split it.`);
    const report = {
      dryRun: opts.dryRun,
      valid: compiled.errors.length === 0,
      page: compiled.page,
      parent: compiled.parentPath,
      components: compiled.count,
      errors: compiled.errors,
      warnings: compiled.warnings,
      wouldCreate: compiled.nodes.map((n) => `${compiled.parentPath}/${n.name}`),
    };
    if (opts.dryRun) return { ...report, tree: compiled.nodes };
    if (!report.valid) throw new AemError(`Plan refused:\n- ${compiled.errors.join("\n- ")}`);
    this.assertCanRecord(opts.task);
    return this.write(compiled, plan, opts.task, opts.onPending);
  }

  private async write(c: Compiled, plan: BuildPlan, task: string, onPending?: (id: string) => void) {
    // Last-moment parent comparison: refuse if the container changed since validation.
    const now = await this.aem.getJson(c.parentPath, 1);
    const nowChildren = Object.keys(now).filter((k) => isNode(now[k]));
    if (nowChildren.join("|") !== c.parentSnapshot.children.join("|") || now["jcr:lastModified"] !== c.parentSnapshot.lastModified) {
      throw new AemError(`Parent ${c.parentPath} changed since validation (children now: ${nowChildren.join(", ") || "none"}). Re-run the dry run.`);
    }

    const receipt = this.newReceipt("build", task, c.page);
    receipt.parentPath = c.parentPath;
    receipt.nodes = c.nodes.map((n) => ({ path: `${c.parentPath}/${n.name}`, intended: n.tree, status: "unknown" as const }));

    receipt.error = "Build pending or interrupted. Inspect the page before retrying.";
    this.saveReceipt(receipt);
    onPending?.(receipt.id);
    try {
      // One request for the whole plan: all components are stored, or none.
      const pairs: [string, string][] = [];
      for (const n of c.nodes) flattenTree(`./${n.name}`, n.tree, pairs);
      await this.aem.postParams(c.parentPath, pairs);
      receipt.contentAccepted = true;
      delete receipt.error;
      // Placement is a separate step; content is already complete if it fails.
      if (plan.position && plan.position !== "last") {
        let prev: string | undefined;
        for (const n of c.nodes) {
          await this.aem.postParams(`${c.parentPath}/${n.name}`, [[":order", prev ? `after ${prev}` : plan.position]]);
          prev = n.name;
        }
      }
    } catch (e: any) {
      receipt.error = e.message;
    }

    // Readback also runs after a failure, so anything that does exist is recorded, not assumed absent.
    // Share the read limit even when Sling splits a large subtree.
    const reads = orderedReads(receipt.nodes, this.aem.readConcurrency, (node, slots) =>
      this.aem.getJson(node.path, "infinity", slots));
    for await (const [node, result] of reads) {
      try {
        if (result.status === "rejected") throw result.reason;
        const actual = result.value;
        node.snapshot = trimJcr(actual);
        node.status = receipt.contentAccepted ? "created" : "unknown";
        compareTree(node.intended, actual, node.path, receipt.readback.mismatches);
      } catch (e: any) {
        node.status = e.status === 404 ? "missing" : "unknown";
        if (!receipt.error) receipt.readback.mismatches.push(`${node.path}: not readable after write (${e.message})`);
      }
    }
    if (!receipt.error) {
      try {
        const parent = await this.aem.getJson(c.parentPath, 1);
        const actual = Object.keys(parent).filter((key) => isNode(parent[key]));
        const expected = [...nowChildren];
        const [placement, anchor] = (plan.position || "last").split(" ");
        let index = expected.length;
        if (placement === "first") index = 0;
        if (placement === "before") index = expected.indexOf(anchor);
        if (placement === "after") index = expected.indexOf(anchor) + 1;
        expected.splice(index, 0, ...c.nodes.map((node) => node.name));
        receipt.verifiedOrder = actual;
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          receipt.readback.mismatches.push(`${c.parentPath}: expected order ${expected.join(", ")}, found ${actual.join(", ")}`);
        }
      } catch (e: any) {
        receipt.readback.mismatches.push(`${c.parentPath}: could not verify order (${e.message})`);
      }
    }
    receipt.readback.ok = !receipt.error && receipt.readback.mismatches.length === 0;
    const file = this.saveReceipt(receipt);
    return {
      written: !receipt.error,
      error: receipt.error,
      created: receipt.nodes.filter((n) => n.status === "created").map((n) => n.path),
      readback: receipt.readback,
      warnings: c.warnings,
      receipt: { task, id: receipt.id, file },
      editorUrl: `${this.aem.cfg.url}/editor.html${c.page}.html`,
      next: receipt.readback.ok
        ? "Readback checks stored fields only. Run aem_check with expected markup, then verify with fresh aem_visual captures at the agreed widths, without preview edits."
        : "Inspect the receipt and current page before retrying. Content may already exist.",
    };
  }

  /** Delete what a build receipt created, keeping anything that changed since. */
  async remove(task: string, r: Receipt, dryRun: boolean, approved?: string[]) {
    const receiptId = r.id;
    if (r.kind !== "build") throw new AemError("Only build receipts can be removed.");
    if (r.target !== this.aem.cfg.url) throw new AemError(`This receipt was written against ${r.target}; the server is connected to ${this.aem.cfg.url}.`);
    const results: any[] = [];
    const rollback = this.newReceipt("undo", task, r.page);
    for (const n of r.nodes) {
      if (!n.snapshot || n.status !== "created" || (r.error && !r.contentAccepted)) {
        results.push({ path: n.path, action: "skip", reason: "creation by this build could not be verified" });
        continue;
      }
      this.aem.assertWritable(n.path);
      const check = async () => {
        try {
          return sameTree(n.snapshot, trimJcr(await this.aem.getJson(n.path, "infinity")));
        } catch (e: any) {
          if (e.status === 404) return null;
          throw e;
        }
      };
      const diffs = await check();
      if (diffs === null) results.push({ path: n.path, action: "skip", reason: "already gone" });
      else if (diffs.length) results.push({ path: n.path, action: "keep", reason: "changed since the build", diffs: diffs.slice(0, 20) });
      else if (dryRun) results.push({ path: n.path, action: "would delete" });
      else if (!approved?.includes(n.path)) results.push({ path: n.path, action: "keep", reason: "not approved in preview" });
      else {
        const again = await check(); // compare again immediately before deleting
        if (again && again.length === 0) {
          rollback.nodes.push({ path: n.path, intended: { deleteFromBuild: receiptId }, status: "unknown" });
          rollback.error = "Undo pending or interrupted. Check each path.";
          this.saveReceipt(rollback);
          await this.aem.postForm(n.path, { ":operation": "delete" });
          if (await this.aem.exists(n.path)) {
            results.push({ path: n.path, action: "failed", error: "Component still exists" });
            break;
          }
          rollback.nodes.at(-1)!.status = "missing";
          results.push({ path: n.path, action: "deleted" });
        } else results.push({ path: n.path, action: "keep", reason: "changed during removal", diffs: again?.slice(0, 20) });
      }
    }
    if (rollback.nodes.length) {
      rollback.readback.ok = rollback.nodes.every(n => n.status === "missing");
      if (rollback.readback.ok) delete rollback.error;
      this.saveReceipt(rollback);
    }
    return { dryRun, receipt: receiptId, undoId: rollback.nodes.length ? rollback.id : undefined, results };
  }

  /**
   * Update existing components. Every change states the value it expects to find; a component
   * whose current value differs is skipped. Each component is written with one request, and one
   * component failing does not stop the others or lose the record of what was done.
   */
  async update(
    page: string,
    changes: { path: string; set?: Record<string, { expected: unknown; value: unknown }>; styles?: { expected: string[]; value: string[] } }[],
    opts: { dryRun: boolean; task: string; review?: Review }
  ) {
    const total = changes.reduce((n, c) => n + Object.keys(c.set ?? {}).length + (c.styles ? 1 : 0), 0);
    if (total > this.limits.updateChanges) throw new AemError(`Update has ${total} changes; the limit is ${this.limits.updateChanges}.`);
    if (!opts.dryRun) this.assertCanRecord(opts.task);
    // Only assigning IDs needs a page-wide uniqueness check. Form rules can reuse that read.
    const assigningIds = changes.some(({ set }) => set?.id?.value != null && set.id.value !== "");
    const ctx = await this.policies.pageContext(page, assigningIds ? "infinity" : 0);
    const ids = collectIds(ctx.content);
    let formPage: PageContext | undefined = assigningIds ? ctx : undefined;
    const results: any[] = [];
    const receipt = this.newReceipt("update", opts.task, ctx.page);
    receipt.updates = [];
    receipt.readback.ok = true;

    for (const [index, ch] of changes.entries()) {
      const entry = { path: ch.path, before: {} as Record<string, unknown>, after: {} as Record<string, unknown>, error: undefined as string | undefined };
      let wrote = false;
      try {
        if (!ch.path.startsWith(`${ctx.page}/jcr:content/`)) {
          results.push({ path: ch.path, action: "refused", errors: [`not a component of ${ctx.page}`] });
          continue;
        }
        this.aem.assertWritable(ch.path);
        const rel = ch.path.slice(`${ctx.page}/jcr:content/`.length);
        const current = await this.aem.getJson(ch.path, "infinity");
        const rt: string | undefined = current["sling:resourceType"];
        if (!rt) {
          results.push({ path: ch.path, action: "refused", errors: ["not a component (no sling:resourceType)"] });
          continue;
        }
        const edits = Object.entries(ch.set ?? {});
        const stylesOnly = ch.styles && edits.length === 0;
        if (stylesOnly) await this.registry.requireComponent(rt);
        const fields = stylesOnly ? [] : await this.registry.fields(rt);
        const sink = newSink();
        for (const [source,flag] of inheritanceFields) {
          const schema = fields.find(f=>f.property===flag);
          if (!ch.set?.[source]?.value || !schema?.checkbox) continue;
          if (ch.set[flag]) {
            const v = ch.set[flag].value;
            if (v===true || String(v)===schema.checkbox.value)
              sink.warnings.push(flag + " may override explicit " + source + ".");
            continue;
          }
          if (current[flag] === undefined || String(current[flag]) === schema.checkbox.value) {
            edits.push([flag,{expected:current[flag] ?? null,value:false}]);
            sink.warnings.push("Disable " + flag + " for explicit " + source + ".");
          }
        }
        const checks: ((actual: any) => string | undefined)[] = []; // readback, one per change
        const pairs: [string, string][] = [];
        const stale: string[] = [];
        let nextId: unknown;

        for (const [prop, { expected, value }] of edits) {
          const schema = fields.find((f) => f.property === prop);
          if (!schema && !["id", "cq:panelTitle"].includes(prop)) {
            sink.errors.push(`"${prop}" is not a dialog field of ${rt}.`);
            continue;
          }
          const cur = getDeep(current, prop);
          entry.before[prop] = isNode(cur) ? rows(cur) : cur;
          entry.after[prop] = value;
          if (schema?.composite) {
            if (!sameRows(rows(convertField(schema, prop, expected ?? [], newSink(), ch.path)), rows(cur))) stale.push(prop);
            const node = convertField(schema, prop, value ?? [], sink, ch.path) as any;
            if (node) {
              // Sling applies @Delete before it writes, so the rows are replaced within one request.
              pairs.push([`./${prop}@Delete`, ""]);
              flattenTree(`./${prop}`, node, pairs);
              checks.push((actual) => (sameRows(rows(node), rows(getDeep(actual, prop))) ? undefined : `${ch.path}/${prop}: rows differ from what was written`));
            }
          } else {
            if (!sameValue(convertField(schema, prop, expected, newSink(), ch.path), cur)) stale.push(prop);
            const v = convertField(schema, prop, value, sink, ch.path);
            const stored = v === "" || v === undefined ? null : v;
            if (prop === "id") nextId = stored;
            pushValue(pairs, `./${prop}`, stored);
            if (schema?.rich && stored) pairs.push(["./textIsRich", "true"]);
            checks.push((actual) => {
              const a = getDeep(actual, prop);
              const cleared = stored === null || (Array.isArray(stored) && !stored.length);
              if (cleared) return a === undefined || (Array.isArray(a) && !a.length) ? undefined : `${ch.path}@${prop}: expected it to be removed, found ${JSON.stringify(a)}`;
              return sameValue(stored, a) ? undefined : `${ch.path}@${prop}: expected ${JSON.stringify(stored)}, found ${JSON.stringify(a)}`;
            });
          }
        }
        let styleClasses: [string[], string[]] | undefined;
        if (ch.styles) {
          const pol = await this.policies.policyFor(ctx, rel, rt);
          if (!pol) sink.errors.push(`The template maps no policy for ${rt} here; styles cannot be resolved.`);
          else {
            const groups = this.policies.styleGroups(pol.node);
            const exp = this.policies.resolveStyles(groups, ch.styles.expected);
            const val = this.policies.resolveStyles(groups, ch.styles.value);
            // An ID can keep its value while the policy changes what it renders.
            styleClasses = [exp.classes, val.classes];
            sink.errors.push(...exp.errors, ...val.errors);
            const curIds = [current["cq:styleIds"] ?? []].flat().map(String);
            if (!sameValue([...exp.ids].sort(), [...curIds].sort())) stale.push(`styles (current: ${this.policies.labelsFor(groups, curIds).join(", ") || "none"})`);
            pushValue(pairs, "./cq:styleIds", val.ids);
            checks.push((actual) => (sameValue(val.ids, actual?.["cq:styleIds"]) ? undefined : `${ch.path}@cq:styleIds: expected ${JSON.stringify(val.ids)}, found ${JSON.stringify(actual?.["cq:styleIds"])}`));
            entry.before["cq:styleIds"] = curIds;
            entry.after["cq:styleIds"] = val.ids;
          }
        }
        if (fields.some(f => f.widget === "colorfield" && Object.hasOwn(entry.after, f.property))) {
          const policy = await this.policies.policyFor(ctx, rel, rt);
          checkSwatches(fields, entry.after, policy?.node, sink, ch.path);
        }
        if (sink.conditions.length) {
          formPage ??= await this.policies.pageContext(page);
          checkConditions(sink.conditions, [formScope(formPage.content, rel)], sink.errors);
        }
        sink.warnings.push(...contentWarnings({ ...current, ...entry.after }, ch.path));
        if (entry.after.type === "password" && /\/form\/text$/.test(rt)) {
          formPage ??= await this.policies.pageContext(page);
          if (formScope(formPage.content, rel) === formPage.content)
            sink.errors.push(ch.path + ": standalone password field outside a form. Check the native login component.");
        }
        await checkReferences(this.aem, sink);

        // A prior component's write might fail, so keep its original ID reserved too.
        if (nextId != null && !stale.length && !sink.errors.length) reserveHtmlId(ids, nextId, ch.path, sink.errors, current.id);
        if (sink.errors.length) {
          results.push({ path: ch.path, action: "refused", errors: sink.errors, warnings: sink.warnings });
          continue;
        }
        if (stale.length) {
          results.push({ path: ch.path, action: "skipped", reason: `current value differs from expected: ${stale.join(", ")}` });
          continue;
        }
        // Bind the component and reviewed values to the exact Sling parameters.
        // Compare during both the whole-plan preflight and each component write.
        if (opts.review) {
          const fingerprint = digest([ch.path, rt, current.id, entry.before, pairs, styleClasses]);
          if ("capture" in opts.review) opts.review.capture[index] = fingerprint;
          else if (opts.review.expected[index] !== fingerprint) {
            results.push({ path: ch.path, action: "refused", errors: ["Resolved update changed since preview. Review a fresh dry run."] });
            continue;
          }
        }
        if (opts.dryRun) {
          results.push({ path: ch.path, action: "would update", set: entry.after, warnings: sink.warnings });
          continue;
        }

        // Re-read immediately before writing.
        const fresh = await this.aem.getJson(ch.path, "infinity");
        if (sameTree(trimJcr(current), trimJcr(fresh)).length) {
          results.push({ path: ch.path, action: "skipped", reason: "component changed during the update" });
          continue;
        }
        // Persist the before-image before each POST, even in a multi-component update.
        this.saveReceipt({
          ...receipt,
          updates: [...receipt.updates, entry],
          readback: { ok: false, mismatches: [...receipt.readback.mismatches] },
          error: "Update pending or interrupted. Inspect the component before retrying.",
        });
        wrote = true;
        await this.aem.postParams(ch.path, pairs);

        const readback = await this.aem.getJson(ch.path, "infinity");
        if (sink.conditions.length) sink.warnings.push("Verify saved conditions with aem_check and exercise the affected controls.");
        const mismatches = checks.map((c) => c(readback)).filter((m): m is string => !!m);
        receipt.readback.mismatches.push(...mismatches);
        receipt.updates.push(entry);
        results.push({ path: ch.path, action: "updated", warnings: sink.warnings, readback: mismatches.length ? mismatches : "ok" });
      } catch (e: any) {
        const msg = e instanceof Error ? e.message : String(e);
        if (wrote) {
          // The write may or may not have landed: record it so it can be checked by hand.
          entry.error = msg;
          receipt.updates.push(entry);
          receipt.readback.mismatches.push(`${ch.path}: ${msg}`);
        }
        results.push({ path: ch.path, action: "failed", error: msg, state: wrote ? "unknown — read the component before retrying" : "unchanged" });
      }
    }
    receipt.readback.ok = receipt.readback.mismatches.length === 0;
    let file: string | undefined;
    if (!opts.dryRun && receipt.updates.length) file = this.saveReceipt(receipt);
    return { dryRun: opts.dryRun, results, receipt: file ? { task: opts.task, id: receipt.id, file } : undefined };
  }
}

function safe(s: string) {
  if (s === "." || s === "..") throw new AemError("Invalid task or receipt name.");
  return s.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "default";
}
