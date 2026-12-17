import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AemClient } from "./aem.js";
import { Builder, compareTree, digest, sameTree } from "./build.js";
import { trimJcr } from "./jcr.js";
import { BuildPlan } from "./plan.js";
import { PolicyResolver } from "./policy.js";

interface Job {
  target: string;
  task: string;
  entries: { plan: BuildPlan; fingerprint: string }[];
}

export class Batch {
  constructor(private client: AemClient, private builder: Builder, private policies: PolicyResolver, private dir: string) {}

  async preview(task: string, plans: BuildPlan[]) {
    if (new Set(plans.map(p => p.page)).size !== plans.length) throw new Error("Combine components into one plan per page.");
    this.policies.clear();
    const job: Job = { target: this.client.cfg.url, task, entries: [] };
    const pages = [];
    for (const plan of plans) {
      const capture: string[] = [];
      const preview = await this.builder.build(plan, { task, dryRun: true, review: { capture } });
      if (!("valid" in preview)) throw new Error("Expected build preview.");
      const { tree, dryRun, ...summary } = preview;
      pages.push(summary);
      job.entries.push({ plan, fingerprint: capture[0] });
    }
    if (pages.some(p => !p.valid)) return { valid: false, pages };
    const jobId = randomUUID();
    const folder = join(this.dir, jobId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "job.json"), JSON.stringify(job), { flag: "wx", mode: 0o600 });
    return { jobId, valid: true, pages, fingerprint: digest(job) };
  }

  async resume(jobId: string, dryRun: boolean, expected?: string) {
    const folder = join(this.dir, jobId);
    if (!existsSync(join(folder, "job.json"))) throw new Error(`Job ${jobId} not found. Preview the plans again to start a new job.`);
    const job: Job = JSON.parse(readFileSync(join(folder, "job.json"), "utf8"));
    const fingerprint = digest(job);
    if (!dryRun && fingerprint !== expected) throw new Error("Job changed since preview.");
    if (job.target !== this.client.cfg.url) throw new Error("Job belongs to a different AEM instance.");
    const pages = [];
    if (dryRun) this.policies.clear();
    for (const [index, { plan, fingerprint }] of job.entries.entries()) {
      const marker = join(folder, String(index));
      const page = plan.page;
      try {
        if (existsSync(marker)) {
          const id = readFileSync(marker, "utf8");
          const receipt = this.builder.loadReceipt(job.task, id);
          if (receipt.target !== job.target || receipt.page !== page || receipt.kind !== "build") throw new Error("Receipt mismatch.");
          for (const n of receipt.nodes) {
            this.client.assertWritable(n.path);
            const current = trimJcr(await this.client.getJson(n.path, "infinity"));
            const differences = n.snapshot ? sameTree(n.snapshot, current) : compareTree(n.intended, current, n.path);
            if (differences.length) throw new Error("Existing content differs. Review " + differences[0]);
          }
          if (!receipt.readback.ok) throw new Error("Write outcome or placement unverified. Inspect the receipt before continuing.");
          if (!receipt.parentPath || !receipt.verifiedOrder) throw new Error("Missing placement evidence.");
          const parent = await this.client.getJson(receipt.parentPath, 1);
          const order = Object.keys(parent).filter(k => parent[k] && typeof parent[k] === "object" && !Array.isArray(parent[k]));
          if (JSON.stringify(order) !== JSON.stringify(receipt.verifiedOrder)) throw new Error("Parent order changed since verification.");
          pages.push({ page, action: "verified", receiptId: id });
          continue;
        }
        // Each pending page is a separate write. Its shared policy may have changed mid-job.
        if (!dryRun) this.policies.clear();
        const result = await this.builder.build(plan, {
          task: job.task, dryRun, review: { expected: [fingerprint] },
          // Exclusive reservation before the POST prevents duplicate submissions across processes.
          onPending: id => writeFileSync(marker, id, { flag: "wx", mode: 0o600 }),
        });
        if ("valid" in result) {
          pages.push({ page, action: "pending", plan, valid: result.valid, errors: result.errors, warnings: result.warnings });
        } else {
          pages.push({ page, action: result.readback.ok ? "written" : "inspect", receipt: result.receipt, error: result.error, readback: result.readback });
          if (!result.readback.ok) break;
        }
      } catch (error) {
        pages.push({ page, action: "blocked", error: String(error), receiptId: existsSync(marker) ? readFileSync(marker, "utf8") : undefined });
        break;
      }
    }
    const complete = pages.length === job.entries.length && pages.every(p => ["written", "verified"].includes(p.action));
    return { jobId, task: job.task, complete, fingerprint, pages, total: job.entries.length };
  }
}
