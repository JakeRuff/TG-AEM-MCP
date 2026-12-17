import { randomUUID } from "node:crypto";
import { AemError } from "./aem.js";

type Report = Record<string, any>;
type Entry = { expires: number; action: string; page?: string; apply: () => Promise<unknown> };
const lifetime = 10 * 60 * 1000;
const capacity = 16;
export const prune = (report: Report): Report =>
  Object.fromEntries(Object.entries(report).filter(([, value]) => !Array.isArray(value) || value.length));

const invalid = (r: Report) => r.valid === false || !!r.errors?.length || r.applied === false ||
  r.previewOnly || r.results?.some((item: Report) => item.error || ["refused", "skipped", "failed"].includes(item.action));

// The only store of live authorizations. Domain modules receive the captured input
// and fingerprints via closures. Persisted receipts and job IDs cannot authorize writes.
export class Previews {
  private entries = new Map<string, Entry>();

  offer = (action: string, report: Report, apply: Entry["apply"], page?: string) => {
    const { fingerprint, dryRun, next, ...rest } = prune(report);
    if (invalid(report) || report.error || report.results?.every((r: Report) => ["skip", "keep"].includes(r.action)))
      return { ...rest, applied: false, status: "rejected", next: "Nothing was written. Fix every reported item and preview again." };
    const now = Date.now();
    for (const [key, entry] of this.entries) if (entry.expires <= now) this.entries.delete(key);
    if (this.entries.size >= capacity) this.entries.delete(this.entries.keys().next().value!);
    const previewId = randomUUID();
    this.entries.set(previewId, { expires: now + lifetime, action, page, apply });
    return { ...rest, applied: false, previewId, expiresAt: new Date(now + lifetime).toISOString(),
      next: page && (action==="add" || action==="change") && !page.startsWith("/content/experience-fragments/") ?
        "Review warnings and scope. For an explicit build or edit on this named page, apply routine changes once with aem_apply without another prompt unless review was requested. Otherwise obtain approval." :
        "Show this preview to the user. After approval call aem_apply once with previewId within ten minutes." };
  };

  take(id: string) {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    if (!entry || entry.expires <= Date.now()) throw new AemError("Missing, expired or already used preview.");
    return entry;
  }
}

export function outcome(report: Report) {
  const r = report.update ?? report;
  if (r.accepted === true) return "unverified";
  if (r.pages) {
    if (r.complete) return "applied";
    if (r.pages.some((p: Report) => p.action === "written")) return "partial";
    return r.pages.some((p: Report) => p.action === "inspect" || p.receiptId) ? "unverified" : "rejected";
  }
  const successes = r.results?.filter((item: Report) => item.action === "deleted" ||
    item.action === "updated" && item.readback === "ok" || item.damPath).length ?? 0;
  if (successes && successes < r.results.length) return "partial";
  if (r.written === false || r.error || r.readback?.ok === false ||
      r.results?.some((item: Report) => item.state?.startsWith("unknown") || Array.isArray(item.readback))) {
    return successes ? "partial" : "unverified";
  }
  if (invalid(r) || r.dryRun || report.previewOnly) return "rejected";
  if (r.readback?.ok === true || successes > 0) return "applied";
  return "rejected";
}
