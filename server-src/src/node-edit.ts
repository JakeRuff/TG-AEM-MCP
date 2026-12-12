import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AemClient, AemError } from "./aem.js";
import { Builder } from "./build.js";

const value = z.union([z.string(), z.number().finite(), z.boolean(), z.array(z.string()).min(1)]);
export const nodeChanges = z.record(z.string(), value);
type Changes = z.infer<typeof nodeChanges>;
type Preview = { path: string; task: string; before: Record<string, unknown>; after: Changes; expires: number };

/** How Sling's JSON renders a Date property. The JSON carries no type, so the shape is the only signal. */
const JCR_DATE = /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{2} \d{4} \d{2}:\d{2}:\d{2} GMT[+-]\d{4}$/;
const isJcrDate = (v: unknown): v is string => typeof v === "string" && JCR_DATE.test(v);
const seconds = (v: unknown) => Math.floor(Date.parse(String(v)) / 1000);

function checkPath(path: string) {
  const segments = path.split("/").slice(1);
  if (!path.startsWith("/") || segments.some((s) => !s || s === "." || s === ".." || /[\\%?#;\x00-\x1f]/.test(s))) {
    throw new AemError("Use an absolute, unencoded JCR node path.");
  }
  if (/^\/(?:home|system|bin|api|libs|jcr:system)(?:\/|$)/.test(path) ||
      segments.some((s) => /^(rep:|oak:|jcr:data$|jcr:system$)/.test(s))) {
    throw new AemError("Protected repository or service path.");
  }
}

function checkName(name: string) {
  if (!/^[a-zA-Z_][\w.-]*(?::[\w.-]+)?$/.test(name) ||
      /^(?:rep:|oak:|jcr:(?!title$|description$|language$)|sling:(?:resourceType|resourceSuperType)$|__proto__$|constructor$|prototype$)/.test(name)) {
    throw new AemError(`Unsupported or protected property: ${name}`);
  }
}

function properties(node: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((key) => {
    const current = Object.hasOwn(node, key) ? node[key] : null;
    if (current !== null && !value.safeParse(current).success) throw new AemError(`${key} is a child node or unsupported value.`);
    return [key, current];
  }));
}

export class NodeEditor {
  private active = new Set<string>();
  private previews = new Map<string, Preview>();

  constructor(private client: AemClient, private builder: Builder, private invalidate: () => void) {}

  async inspect(path: string) {
    checkPath(path);
    const node = await this.client.getJson(path, 1);
    const children: string[] = [];
    const props: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(node)) {
      if (item && typeof item === "object" && !Array.isArray(item)) children.push(name);
      else props[name] = item;
    }
    return { path, properties: props, children };
  }

  async edit(args: { path: string; task: string; set: Changes; dryRun: boolean; previewId?: string }) {
    if (this.active.has(args.path)) throw new AemError("Another edit is running on this path. Preview again after it finishes.");
    this.active.add(args.path);
    try {
      return await this.editExclusive(args);
    } finally {
      this.active.delete(args.path);
    }
  }

  private async editExclusive(args: Parameters<NodeEditor["edit"]>[0]) {
    const { path, task, set, dryRun, previewId } = args;
    checkPath(path);
    this.client.assertWritable(path);
    const keys = Object.keys(set).sort();
    if (!keys.length || keys.length > 100) throw new AemError("Supply 1 to 100 direct properties.");
    for (const key of keys) checkName(key);
    const after = Object.fromEntries(keys.map((key) => [key, set[key]]));
    for (const [id, plan] of this.previews) if (plan.expires <= Date.now()) this.previews.delete(id);
    const plan = previewId && this.previews.get(previewId);
    if (!dryRun) {
      if (!plan || plan.path !== path || plan.task !== task || JSON.stringify(plan.after) !== JSON.stringify(after)) {
        throw new AemError("Missing, expired or different preview. Dry-run this exact edit again.");
      }
      this.previews.delete(previewId!);
    }
    const before = properties(await this.client.getJson(path, 1), keys);
    // Keep Date properties as dates: posting them as text would silently retype them to String.
    const dates = keys.filter((key) => isJcrDate(before[key]));
    for (const key of dates) {
      const item = after[key];
      if (typeof item !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(item) || !Number.isFinite(Date.parse(item))) {
        throw new AemError(`${key} is a Date property. Supply an ISO 8601 date such as 2026-01-31T09:00:00Z.`);
      }
    }
    if (dryRun) {
      const id = randomUUID();
      const expires = Date.now() + 600_000;
      if (this.previews.size >= 100) this.previews.delete(this.previews.keys().next().value!);
      this.previews.set(id, { path, task, before, after, expires });
      return { dryRun, path, before, after, dateProperties: dates.length ? dates : undefined, previewId: id, expiresAt: new Date(expires).toISOString(),
        warning: path.startsWith("/conf/") ? "Shared configuration can affect every page using it." : undefined };
    }
    if (!plan || JSON.stringify(before) !== JSON.stringify(plan.before)) throw new AemError("Node changed since preview. Dry-run again.");
    const pairs: [string, string][] = [];
    for (const [key, item] of Object.entries(after)) {
      if (dates.includes(key)) {
        // A format every Sling POST servlet version parses.
        pairs.push([`./${key}@TypeHint`, "Date"], [`./${key}`, new Date(String(item)).toISOString().replace("Z", "+0000")]);
        continue;
      }
      const hint = Array.isArray(item) ? "String[]" : typeof item === "boolean" ? "Boolean" :
        typeof item === "number" ? (Number.isInteger(item) ? "Long" : "Double") : "String";
      pairs.push([`./${key}@TypeHint`, hint]);
      for (const v of Array.isArray(item) ? item : [item]) pairs.push([`./${key}`, String(v)]);
    }
    const receipt = this.builder.newReceipt("node", task, path);
    receipt.updates = [{ path, before, after }];
    receipt.error = "Write pending or unverified. Inspect the node before retrying.";
    const file = this.builder.saveReceipt(receipt);
    try {
      await this.client.postParams(path, pairs);
      const actual = properties(await this.client.getJson(path, 1), keys);
      receipt.readback.mismatches = keys.filter((key) => dates.includes(key)
        ? seconds(actual[key]) !== seconds(after[key])
        : JSON.stringify(actual[key]) !== JSON.stringify(after[key]));
      receipt.readback.ok = !receipt.readback.mismatches.length;
      delete receipt.error;
    } catch (error) {
      receipt.error = String(error);
    } finally {
      this.invalidate();
    }
    this.builder.saveReceipt(receipt);
    return { path, readback: receipt.readback, error: receipt.error, receipt: { task, id: receipt.id, file } };
  }
}
