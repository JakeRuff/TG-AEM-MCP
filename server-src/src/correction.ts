import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { z } from "zod";
import { Builder } from "./build.js";
import { PolicyResolver } from "./policy.js";
import { pagePath, relativePath, Sites } from "./sites.js";
import { captureId, shot, Visual } from "./visual.js";

const view = z.object({ width: shot.width, reference: captureId });
export const correction = z.object({
  page: pagePath, section: relativePath, selector: z.string().min(1),
  ...view.shape,
  otherViews: z.array(view).max(3).default([]).describe("Additional viewport widths and matching reference capture IDs. Every view must be at least as close as before."),
  candidates: z.array(z.array(z.string())).min(1).max(12),
  approvedStyles: z.array(z.string()).optional(),
});
type Args = z.infer<typeof correction> & { task: string; dryRun: boolean };


export class Correction {
  private previews = new Map<string, number>();

  constructor(private visual: Visual, private sites: Sites, private policies: PolicyResolver, private builder: Builder) {}

  async run(args: Args) {
    const { page, section, selector, task, dryRun, approvedStyles } = args;
    const views = [{ width: args.width, reference: args.reference }, ...args.otherViews];
    if (new Set(views.map(v => v.width)).size !== views.length) throw new Error("Use one reference per width.");
    this.policies.clear();
    const detail = await this.sites.describe(page, section);
    const { groups, ids } = detail;
    const options = groups.flatMap(g => g.styles);
    const classes = (selected: string[]) => selected.flatMap(id => {
      const option = options.find(s => s.id === id);
      if (!option) throw new Error("Unresolved policy style " + id);
      return option.classes.split(/\s+/).filter(Boolean);
    });
    const current = classes(ids);
    const candidates = args.candidates.map(requested => {
      const resolved = this.policies.resolveStyles(groups, requested);
      if (resolved.errors.length) throw new Error(resolved.errors.join(", "));
      return { ids: resolved.ids, classes: classes(resolved.ids) };
    });
    // Keep the existing approvedStyles API while binding it to a real preview in this session.
    const key = createHash("sha256").update(JSON.stringify({ page, section, selector, task, views, detail, candidates })).digest("hex");
    for (const [k, expires] of this.previews) if (expires <= Date.now()) this.previews.delete(k);
    if (!dryRun && !this.previews.delete(key)) throw new Error("Missing, stale or expired correction preview. Dry-run these exact inputs first.");

    const measure = (trial: boolean) => this.visual.browser(page, async open => {
      const results = [];
      let retainedBytes = 0;
      for (const view of views) {
        const reference = this.visual.read(view.reference);
        const tab = await open(view.width);
        const capture = async () => {
          const { data } = await this.visual.capture(tab, selector);
          retainedBytes += data.byteLength;
          if (retainedBytes > 96 * 1024 * 1024) throw new Error("Capture budget exceeded. Use smaller sections or fewer candidates.");
          return { data, ...this.visual.difference(reference, PNG.sync.read(Buffer.from(data))) };
        };
        const baseline = await capture();
        const attempts = [];
        if (trial) {
          const original = await tab.$eval(selector, el => el.getAttribute("class") ?? "");
          for (const candidate of candidates) {
            await tab.$eval(selector, (el, original, remove, add) => {
              el.setAttribute("class", original);
              if (!remove.every(c => el.classList.contains(c))) throw new Error("Selector does not match current style classes.");
              el.classList.remove(...remove);
              el.classList.add(...add);
            }, original, current, candidate.classes);
            attempts.push(await capture());
          }
        }
        await tab.close();
        results.push({ width: view.width, baseline, attempts });
      }
      return results;
    });

    const trials = await measure(true);
    let winner = -1;
    let gain = 0;
    for (const [i] of candidates.entries()) {
      const gains = trials.map(t => t.baseline.error - t.attempts[i].error);
      if (gains.some(g => g < 0)) continue;
      const total = gains.reduce((sum, g) => sum + g, 0);
      if (total > gain) {
        gain = total;
        winner = i;
      }
    }
    type Capture = typeof trials[number]["baseline"];
    const report = ({ data, ...metrics }: Capture) => ({ captureId: this.visual.save(data), ...metrics });
    const selected = winner < 0 ? ids : candidates[winner].ids;
    const comparisons = trials.map(t => {
      const baseline = report(t.baseline);
      const best = winner < 0 ? baseline : report(t.attempts[winner]);
      return { width: t.width, baseline, best: { ...best, ids: selected } };
    });
    const trial = { ...comparisons[0], views: comparisons };
    if (winner < 0) return { ...trial, action: "no improvement" };
    if (!dryRun && JSON.stringify(approvedStyles) !== JSON.stringify(selected)) throw new Error("Preview and approve the winning IDs first.");
    const path = page + "/jcr:content/" + section;
    const update = await this.builder.update(page, [{ path, styles: { expected: ids, value: selected } }], args);
    if (dryRun && update.results[0]?.action === "would update") this.previews.set(key, Date.now() + 600_000);
    if (dryRun || update.results[0]?.readback !== "ok") return { ...trial, update };
    try {
      const actualViews = (await measure(false)).map(t => ({ width: t.width, ...report(t.baseline) }));
      const gains = actualViews.map((v, i) => comparisons[i].baseline.error - v.error);
      const improved = gains.every(g => g >= 0) && gains.some(g => g > 0);
      return { ...trial, update, actual: actualViews[0], actualViews, improved,
        next: improved ? undefined : "Preview aem_rollback with the update receipt before continuing." };
    } catch (error) {
      return { ...trial, update, verificationError: String(error) };
    }
  }
}
