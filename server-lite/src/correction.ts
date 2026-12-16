import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { z } from "zod";
import { Builder } from "./build.js";
import { PolicyResolver } from "./policy.js";
import { pagePath, relativePath, Sites } from "./sites.js";
import { captureId, shot, Visual } from "./visual.js";

const view = z.object({ width: shot.width, reference: captureId });
export const correction = z.object({
  page: pagePath, section: relativePath.describe("Component path below jcr:content, e.g. root/container/teaser"),
  selector: z.string().min(1).describe("CSS selector of that component's own rendered wrapper, e.g. an id or [data-cq-resource-path=\"...\"]"),
  ...view.shape,
  otherViews: z.array(view).max(3).default([]).describe("Additional viewport widths and matching reference capture IDs. Every view must be at least as close as before."),
  siteRoot: pagePath.optional().describe("Approved site root for reusing verified choices. Defaults to this page only."),
  compareSelector: z.string().min(1).optional().describe("Stable outer crop for checking offsets, alignment and image placement."),
  candidates: z.array(z.array(z.string())).min(1).max(12).optional().describe("Omit to try learned and available policy combinations automatically."),
  approvedStyles: z.array(z.string()).optional().describe("With dryRun:false only: best.ids from the dry run the user approved"),
});
type Args = z.infer<typeof correction> & { task: string; dryRun: boolean };
/** Smallest summed error reduction that counts as an improvement. Below this, sub-pixel rendering noise can win. */
export const MIN_GAIN = 0.0005;


export class Correction {
  private previews = new Map<string, { expires: number; fingerprints: string[] }>();

  constructor(private visual: Visual, private sites: Sites, private policies: PolicyResolver, private builder: Builder) {}

  async run(args: Args) {
    const { page, section, selector, task, dryRun, approvedStyles } = args;
    const views = [{ width: args.width, reference: args.reference }, ...args.otherViews];
    if (new Set(views.map(v => v.width)).size !== views.length) throw new Error("Use one reference per width.");
    this.policies.clear();
    const scope = { page, siteRoot: args.siteRoot ?? page };
    if (page !== scope.siteRoot && !page.startsWith(scope.siteRoot + "/")) throw new Error("Page outside siteRoot");
    const crop = args.compareSelector ?? selector;
    const path = page + "/jcr:content/" + section;
    const { ctx, detail } = await this.sites.describe(page, section);
    const { groups, ids } = detail;
    const options = groups.flatMap(g => g.styles);
    const classes = (selected: string[]) => selected.flatMap(id => {
      const option = options.find(s => s.id === id);
      if (!option) throw new Error("Unresolved policy style " + id);
      return option.classes.split(/\s+/).filter(Boolean);
    });
    const current = classes(ids);
    const suggest = async () => {
      const previous = await this.sites.priorStyles(ctx, scope.siteRoot, detail.type);
      const choices = new Map<string, string[]>();
      const add = (proposal: string[]) => {
        const resolved = this.policies.resolveStyles(groups, proposal);
        if (resolved.errors.length || choices.size >= 12) return;
        const key = [...resolved.ids].sort().join("|");
        if (key !== [...ids].sort().join("|")) choices.set(key, resolved.ids);
      };
      for (const saved of previous) add(saved);
      const variants = groups.map(group => {
        const members = new Set(group.styles.map(s => s.id));
        const rest = ids.filter(id => !members.has(id));
        const alternatives = group.styles.filter(s => s.classes && !ids.includes(s.id))
          .map(s => [...(group.multiple ? ids : rest), s.id]);
        if (rest.length !== ids.length) alternatives.push(rest);
        return alternatives;
      });
      // Include combinations when two independent groups need to change together.
      const first = variants.flatMap(group => group.length ? [group[0]] : []);
      for (const proposal of first) add(proposal);
      for (let i = 0; i < first.length && choices.size < 12; i++) {
        for (const other of first.slice(i + 1, i + 4)) {
          const pair = new Set([...first[i], ...other]);
          add([...pair].filter(id => !ids.includes(id) || (first[i].includes(id) && other.includes(id))));
        }
      }
      for (let i = 1; i < 12 && choices.size < 12; i++) {
        for (const group of variants) if (group[i]) add(group[i]);
      }
      if (!choices.size) throw new Error("No alternative style classes. Review the component style policy " + (detail.policy ?? "mapping") + " before proposing a shared change.");
      return [...choices.values()];
    };
    const candidates = (args.candidates ?? await suggest()).map(requested => {
      const resolved = this.policies.resolveStyles(groups, requested);
      if (resolved.errors.length) throw new Error(resolved.errors.join(", "));
      return { ids: resolved.ids, classes: classes(resolved.ids) };
    });
    // Keep the existing approvedStyles API while binding it to a real preview in this session.
    const key = createHash("sha256").update(JSON.stringify({ scope, section, selector, crop, task, views, detail, candidates })).digest("hex");
    for (const [k, pending] of this.previews) if (pending.expires <= Date.now()) this.previews.delete(k);
    const pending = this.previews.get(key);
    this.previews.delete(key);
    if (!dryRun && !pending) throw new Error("Missing, stale or expired correction preview. Dry-run these exact inputs first.");

    const measure = (trial: boolean) => this.visual.browser(page, async open => {
      const results = [];
      let retainedBytes = 0;
      for (const view of views) {
        const reference = this.visual.read(view.reference);
        const tab = await open(view.width);
        // Keep the same DOM nodes throughout the trial. A class change can make a
        // selector match a different sibling even when it still has exactly one match.
        const area = await this.visual.captureTarget(tab, crop);
        const wrapper = selector === crop ? area : await tab.$(selector);
        if (!wrapper) throw new Error("Component wrapper missing.");
        const capture = async () => {
          const { data } = await this.visual.capture(tab, area, 1);
          retainedBytes += data.byteLength;
          if (retainedBytes > 96 * 1024 * 1024) throw new Error("Capture budget exceeded. Use smaller sections or fewer candidates.");
          return { data, ...this.visual.difference(reference, PNG.sync.read(Buffer.from(data))) };
        };
        const baseline = await capture();
        const checkTarget = () => wrapper.evaluate((el, area, selector, crop, path, htmlId) => {
          const targets = document.querySelectorAll(selector);
          const crops = crop === selector ? targets : document.querySelectorAll(crop);
          if (targets.length !== 1 || targets[0] !== el || crops.length !== 1 || crops[0] !== area)
            throw new Error("Choose a stable selector for the component and comparison crop across style changes.");
          if (!area.contains(el)) throw new Error("The comparison crop must include the component.");
          const attributes = ["data-cq-resource-path", "data-cq-path", "data-resource-path"];
          const markers = attributes.map(name => el.getAttribute(name));
          const generic = el.getAttribute("data-path");
          if (markers.some(value => value !== null && value !== path) ||
              (generic?.includes("/jcr:content/") && generic !== path)) throw new Error("Wrapper path does not match the authored section.");
          if (markers.includes(path)) return true;
          if (!htmlId || el.id !== htmlId || document.querySelectorAll("#" + CSS.escape(htmlId)).length !== 1) return false;
          // AEM may put the path and authored ID on nested wrappers of the same component.
          const escaped = CSS.escape(path);
          const exactPath = attributes.map(name => `[${name}="${escaped}"]`).join(",");
          return Array.from(document.querySelectorAll(exactPath)).every(node => node.contains(el) || el.contains(node));
        }, area, selector, crop, path, detail.htmlId);
        const bound = await checkTarget();
        if (!bound && !dryRun) throw new Error("Cannot verify the wrapper belongs to " + path + " at " + view.width + "px.");
        const attempts = [];
        if (trial) {
          const original = await wrapper.evaluate(el => el.getAttribute("class") ?? "");
          for (const candidate of candidates) {
            await wrapper.evaluate((el, original, remove, add) => {
              el.setAttribute("class", original);
              if (!remove.every(c => el.classList.contains(c))) throw new Error("Selector does not match current style classes.");
              el.classList.remove(...remove);
              el.classList.add(...add);
            }, original, current, candidate.classes);
            attempts.push(await capture());
            if (await checkTarget() !== bound) throw new Error("Component identity changed during style trial.");
          }
        }
        await tab.close();
        results.push({ width: view.width, baseline, attempts, bound });
      }
      return results;
    });

    const trials = await measure(true);
    let winner = -1;
    let gain = MIN_GAIN;
    let fewestChanges = Infinity;
    for (const [i, candidate] of candidates.entries()) {
      const gains = trials.map(t => t.baseline.error - t.attempts[i].error);
      if (gains.some(g => g < 0)) continue;
      const total = gains.reduce((sum, g) => sum + g, 0);
      // For identical matches, minimize additions and removals of authored styles.
      const changes = ids.filter(id => !candidate.ids.includes(id)).length
        + candidate.ids.filter(id => !ids.includes(id)).length;
      if (total > gain || (total === gain && changes < fewestChanges)) {
        gain = total;
        fewestChanges = changes;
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
    if (winner < 0) return { ...trial, action: "no improvement", minimumGain: MIN_GAIN };
    const unverifiedWidths = trials.filter(t => !t.bound).map(t => t.width);
    if (unverifiedWidths.length) return { ...trial, previewOnly: true, unverifiedWidths,
      next: "Select the wrapper with the exact component path or an unambiguous authored ID. No write authorized." };
    if (!dryRun && JSON.stringify(approvedStyles) !== JSON.stringify(selected)) throw new Error("Preview and approve the winning IDs first.");
    const fingerprints: string[] = [];
    const review = !dryRun && pending ? { expected: pending.fingerprints } : { capture: fingerprints };
    const update = await this.builder.update(page, [{ path, styles: { expected: ids, value: selected } }], { task, dryRun, review });
    if (dryRun && update.results[0]?.action === "would update") this.previews.set(key, { fingerprints, expires: Date.now() + 600_000 });
    if (dryRun || update.results[0]?.readback !== "ok") return { ...trial, update };
    try {
      const actualViews = (await measure(false)).map(t => ({ width: t.width, ...report(t.baseline) }));
      const gains = actualViews.map((v, i) => comparisons[i].baseline.error - v.error);
      const improved = gains.every(g => g >= 0) && gains.reduce((sum, g) => sum + g, 0) >= MIN_GAIN;
      let learnedProfile;
      let learningError;
      if (improved) {
        try {
          learnedProfile = await this.sites.remember(scope, section, crop, gains, actualViews);
        } catch (error) {
          learningError = String(error);
        }
      }
      return { ...trial, update, actual: actualViews[0], actualViews, improved, learnedProfile, learningError,
        next: improved ? undefined : "Preview aem_write undo with the update receipt before continuing." };
    } catch (error) {
      return { ...trial, update, verificationError: String(error) };
    }
  }
}
