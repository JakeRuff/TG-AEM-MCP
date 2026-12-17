import { verifyAuthored } from "./parity.js";
import { load } from "cheerio";
import { z } from "zod";
import type { Builder } from "./build.js";
import type { BuildPlan } from "./plan.js";
import type { AemClient } from "./aem.js";
import { markupChecks, verifyMarkup } from "./markup.js";

export type Checks = z.infer<typeof markupChecks>;
type Options = { task: string; dryRun: boolean; expect?: Checks; full?: boolean };
type Change = Parameters<Builder["update"]>[1][number];
export type Operation = { kind: "build"; plan: BuildPlan } | { kind: "update"; page: string; changes: Change[] };

export async function checkHtml(client: AemClient, page: string, expect?: Checks, selector?: string, index = 0, compare = false) {
  const p = page.replace(/\.html$/, "");
  const { status, text } = await client.getText(p + ".html", "wcmmode=disabled");
  const errors = [...text.matchAll(/(Error (?:during include|while processing)[^<]{0,200}|[a-zA-Z.]+(?:Exception|Error):[^<]{0,200})/g)].map(m => m[1].trim());
  if (expect) errors.push(...verifyMarkup(text, expect));
  let markup;
  if (selector) {
    if (status !== 200 || selector.trim().startsWith("<")) throw Error("Expected a CSS selector on a successful response");
    const $ = load(text);
    $("script,style,noscript,template").remove();
    $("input").removeAttr("value");
    const matches = $(selector);
    if (index >= matches.length) throw Error("Found " + matches.length + " matches for " + selector + ". Choose a matching selector and zero-based index.");
    markup = { selector, index, matches: matches.length, html: $.html(matches.eq(index)) };
  }
  const parity = compare && status===200 ? await client.getJson(p+"/jcr:content","infinity")
    .then(node=>verifyAuthored(node,text)).catch(()=>({status:"unverified", reason:"Cannot compare the current authored tree and HTML."})) : undefined;
  return { ...markup, parity, status, assertions: expect?.length ?? 0, ok: status >= 200 && status < 300 && !errors.length,
    title: text.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim(), bytes: Buffer.byteLength(text),
    errors: [...new Set(errors)].slice(0, 20), previewUrl: client.url(p + ".html", "wcmmode=disabled") };
}

// The preview store owns lifetime and one-shot consumption. Only its closure retains fingerprints.
export class AuthorSession {
  constructor(private builder: Builder, private client: AemClient) {}

  async apply(operation: Operation, task: string, expect: Checks | undefined, fingerprints: string[]) {
    if (operation.kind === "update") {
      const { page, changes } = operation;
      const preflight = await this.builder.update(page, changes, { task, dryRun: true, review: { expected: fingerprints } });
      if (!preflight.results.every(r => r.action === "would update")) return { ...preflight, applied: false };
    }
    return this.run(operation, { task, dryRun: false, expect }, fingerprints);
  }

  async run(op: Operation, opts: Options, fingerprints: string[]) {
    const { task, dryRun, full, expect } = opts;
    if (expect) verifyMarkup("<html></html>", expect); // parse selectors before writing
    const page = op.kind === "build" ? op.plan.page : op.page;
    const review = dryRun ? { capture: fingerprints } : { expected: fingerprints };
    const result = op.kind === "build"
      ? await this.builder.build(op.plan, { task, dryRun, review })
      : await this.builder.update(page, op.changes, { task, dryRun, review });
    if (dryRun) {
      const valid = "valid" in result ? result.valid : "results" in result && result.results.every(r => r.action === "would update");
      if (!valid) {
        if (!full && "tree" in result) {
          const { tree, ...report } = result;
          return report;
        }
        return result;
      }
      const context = { task, checks: expect?.length };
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
    let verification, parity;
    if (expect) {
      try {
        const check = await checkHtml(this.client, page, expect, undefined, 0, true);
        parity=check.parity;
        verification = !full && check.ok ? { ok: true, assertions: check.assertions } : check;
      } catch (e) {
        verification = { ok: false, error: String(e) };
      }
    }
    const next = verification && !verification.ok
      ? "Saved. Inspect the failed checks and receipt before any further write."
      : verification ? "Check visible changes in fresh renders." : undefined;
    if (!full && "results" in result && result.results.length > 4 && verification?.ok !== false) {
      return { dryRun, updated: result.results.length, readback: { ok: true }, receipt: result.receipt, parity,
        warnings: [...new Set(result.results.flatMap(r => r.warnings ?? []))], verification };
    }
    return { ...result, parity, verification, ...(next ? { next } : {}) };
  }
}
