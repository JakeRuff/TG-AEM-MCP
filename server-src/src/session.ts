import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Builder } from "./build.js";
import { digest } from "./build.js";
import type { BuildPlan } from "./plan.js";
import type { AemClient } from "./aem.js";
import { markupChecks, verifyMarkup } from "./markup.js";

export type Checks = z.infer<typeof markupChecks>;
type Options = { task: string; dryRun: boolean; expect?: Checks; full?: boolean };
type Change = Parameters<Builder["update"]>[1][number];
export type Operation = { kind: "build"; plan: BuildPlan } | { kind: "update"; page: string; changes: Change[] };

export async function checkHtml(client: AemClient, page: string, expect?: Checks) {
  const p = page.replace(/\.html$/, "");
  const { status, text } = await client.getText(p + ".html", "wcmmode=disabled");
  const errors = [...text.matchAll(/(Error (?:during include|while processing)[^<]{0,200}|[a-zA-Z.]+(?:Exception|Error):[^<]{0,200})/g)].map(m => m[1].trim());
  if (expect) errors.push(...verifyMarkup(text, expect));
  return { status, assertions: expect?.length ?? 0, ok: status >= 200 && status < 300 && !errors.length,
    title: text.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim(), bytes: Buffer.byteLength(text),
    errors: [...new Set(errors)].slice(0, 20), previewUrl: client.url(p + ".html", "wcmmode=disabled") };
}

// One server process per connection. Never persist or transfer a pending write between sessions.
type Pending = {
  operation: Operation; task: string; expect?: Checks; expires: number;
  buildFingerprint?: string; updateFingerprints: string[];
};
export class AuthorSession {
  private pending = new Map<string, Pending>();
  constructor(private builder: Builder, private client: AemClient, private refresh: () => void) {}

  async apply(id: string, task: string, full: boolean) {
    const item = this.pending.get(id);
    if (!item || item.task !== task || item.expires <= Date.now()) throw Error("Missing, expired or mismatched preview. Review a fresh dry run.");
    this.pending.delete(id); // consume before any await, including failed attempts
    this.refresh();
    if (item.operation.kind === "update") {
      const { page, changes } = item.operation;
      const preflight = await this.builder.update(page, changes, { task, dryRun: true, review: { expected: item.updateFingerprints } });
      if (!preflight.results.every(r => r.action === "would update")) return { ...preflight, applied: false };
    }
    return this.run(item.operation, { task, full, dryRun: false, expect: item.expect }, item);
  }

  async run(op: Operation, opts: Options, reviewed?: Pending) {
    const { task, dryRun, full, expect } = opts;
    if (expect) verifyMarkup("<html></html>", expect); // parse selectors before writing
    const page = op.kind === "build" ? op.plan.page : op.page;
    const updateFingerprints: string[] = [];
    const result = op.kind === "build"
      ? await this.builder.build(op.plan, { task, dryRun, fingerprint: reviewed?.buildFingerprint })
      : await this.builder.update(page, op.changes, { task, dryRun,
          review: reviewed ? { expected: reviewed.updateFingerprints } : dryRun ? { capture: updateFingerprints } : undefined });
    if (dryRun) {
      const valid = "valid" in result ? result.valid : "results" in result && result.results.every(r => r.action === "would update");
      if (!valid) {
        if (!full && "tree" in result) {
          const { tree, ...report } = result;
          return report;
        }
        return result;
      }
      for (const [id, pending] of this.pending) if (pending.expires <= Date.now()) this.pending.delete(id);
      if (this.pending.size >= 8) this.pending.delete(this.pending.keys().next().value!);
      const previewId = randomUUID();
      this.pending.set(previewId, { operation: op, task, expect, expires: Date.now() + 600000,
        updateFingerprints, buildFingerprint: op.kind === "build" && "tree" in result ? digest([op.plan, result.tree]) : undefined });
      const next = "After review call aem_apply_plan with previewId, task and dryRun:false within 10 minutes.";
      const context = { previewId, task, next, checks: expect?.length };
      if (!full && "tree" in result) {
        const { tree, ...report } = result;
        return { ...report, ...context };
      }
      if (!full && "results" in result) {
        return { dryRun, results: result.results.map(({set, ...r}) => ({...r, fields: Object.keys(set ?? {})})), ...context };
      }
      return { ...result, ...context };
    }
    const saved = "written" in result ? result.written && result.readback.ok :
      "results" in result && result.results.every(r => r.action === "updated" && r.readback === "ok");
    if (!saved) return result; // retain partial failures, paths and receipt
    let verification;
    if (expect) {
      try {
        const check = await checkHtml(this.client, page, expect);
        verification = !full && check.ok ? { ok: true, assertions: check.assertions } : check;
      } catch (e) {
        verification = { ok: false, error: String(e) };
      }
    }
    const next = verification && !verification.ok
      ? "Saved. Inspect the failed checks and receipt before any further write."
      : verification ? "Check visible changes in fresh renders." : undefined;
    if (!full && "results" in result && result.results.length > 4 && verification?.ok !== false) {
      return { dryRun, updated: result.results.length, readback: { ok: true }, receipt: result.receipt,
        warnings: [...new Set(result.results.flatMap(r => r.warnings ?? []))], verification };
    }
    return { ...result, verification, ...(next ? { next } : {}) };
  }
}
