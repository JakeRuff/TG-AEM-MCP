import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import puppeteer, { type ElementHandle, type Page } from "puppeteer-core";
import { PNG } from "pngjs";
import { z } from "zod";
import { checkPurchaseTarget, preparePurchase } from "./purchase-preview.js";
import type { PurchaseScenario } from "./purchase-fixtures.js";
import { designChecks, pageReview, typography } from "./quality.js";
import { AemClient } from "./aem.js";

const width = z.number().int().min(240).max(2560);
export const shot = { selector: z.string().min(1).default("body").describe("CSS selector matching exactly one element, e.g. '#hero' or '[data-cq-resource-path$=\"/teaser\"]'"), width: width.default(1440).describe("Viewport width in pixels") };
export const widths = z.array(width).min(1).max(5).default([1440, 390]).describe("Viewport widths to capture, in pixels");
export const captureId = z.string().uuid().describe("Capture ID from aem_visual");

// Only local layout and paint properties. No markup, arbitrary scripts or stylesheet injection.
const property = z.enum([
  "color", "background-color", "font-size", "font-weight", "line-height", "letter-spacing",
  "text-align", "border-radius", "border-color", "border-width", "border-style", "box-shadow",
  "padding", "margin", "gap", "row-gap", "column-gap", "width", "height", "max-width", "min-height",
  "display", "flex-direction", "flex-wrap", "align-items", "justify-content", "grid-template-columns",
  "object-fit", "object-position", "order"
]);
export const previewChanges = z.array(z.strictObject({
  selector: z.string().min(1).max(500),
  atWidths: z.array(width).min(1).max(5).optional().describe("Only apply at these requested capture widths"),
  open: z.boolean().optional().describe("Set the open state of a native details element"),
  styles: z.partialRecord(property, z.string().min(1).max(160).regex(/^[\w\s.,%#()+-]+$/)
    .refine(value => !/url\s*\(/i.test(value), "External resources are disabled")).optional(),
  text: z.string().max(1000).optional(),
}).refine(change => change.open !== undefined || change.text !== undefined || Object.keys(change.styles ?? {}).length > 0,
  "Provide styles, text or open")).min(1).max(30);

export async function applyPreview(tab: Page, changes: z.infer<typeof previewChanges>) {
  await tab.evaluate(async edits => {
    for (const edit of edits) {
      const matches = document.querySelectorAll(edit.selector);
      const el = matches[0];
      if (matches.length !== 1 || !(el instanceof HTMLElement) || !document.body.contains(el))
        throw new Error("Choose one body element for " + edit.selector);
      if (edit.open !== undefined) {
        if (!(el instanceof HTMLDetailsElement)) throw new Error("Only native details supports open");
        el.open = edit.open;
      }
      if (edit.text !== undefined) {
        if (el.childElementCount || !el.matches("h1,h2,h3,h4,h5,h6,p,span,small,strong,em,a,button,label,li,div"))
          throw new Error("Choose a plain text leaf for " + edit.selector);
        el.textContent = edit.text;
      }
      for (const [key, value] of Object.entries(edit.styles ?? {})) {
        if (!CSS.supports(key, value)) throw new Error("Invalid CSS for " + key);
        el.style.setProperty(key, value, "important");
      }
    }
    await document.fonts.ready;
  }, changes);
}

const CAPTURE_MAX_AGE_MS = 7 * 24 * 3600_000;
const PRUNE_INTERVAL_MS = 3600_000;

export class Visual {
  private pruned = 0;
  /** Capture IDs that must outlive the age limit, such as samples in learned profiles. */
  keep: () => Iterable<string> = () => [];

  constructor(private client: AemClient, private directory: string) {}

  save(data: Uint8Array) {
    const id = randomUUID();
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.directory, id + ".png"), data, { mode: 0o600 });
    this.prune();
    return id;
  }

  /** Delete captures older than a week unless something still refers to them. Never fails a capture. */
  private prune() {
    if (Date.now() - this.pruned < PRUNE_INTERVAL_MS) return;
    this.pruned = Date.now();
    try {
      const keep = new Set(this.keep());
      for (const name of readdirSync(this.directory)) {
        const id = name.slice(0, -4);
        if (!name.endsWith(".png") || !captureId.safeParse(id).success || keep.has(id)) continue;
        const file = join(this.directory, name);
        if (Date.now() - statSync(file).mtimeMs > CAPTURE_MAX_AGE_MS) rmSync(file, { force: true });
      }
    } catch {
      /* Housekeeping only: retried on a later capture. */
    }
  }

  read(id: string) {
    const file = join(this.directory, captureId.parse(id) + ".png");
    if (!existsSync(file)) throw Object.assign(new Error(`Capture ${id} not found. Capture or import it again with aem_visual.`), { code: "ENOENT" });
    const data = readFileSync(file);
    if (data.readUInt32BE(16) * data.readUInt32BE(20) > 16_000_000) throw new Error("Choose a smaller section.");
    return PNG.sync.read(data);
  }

  /** Register a PNG saved on disk (a design screenshot) as a capture. Only from folders the caller names. */
  importFile(path: string, roots: string[]) {
    if (!isAbsolute(path)) throw new Error("Use the absolute path of the downloaded PNG.");
    let file: string;
    try { file = realpathSync(resolve(path)); } catch { throw new Error(`File not found: ${path}`); }
    const allowed = roots.flatMap(dir => { try { return [realpathSync(dir)]; } catch { return []; } });
    if (!allowed.some(root => file === root || file.startsWith(root + sep)))
      throw new Error("Save the PNG in the task folder, the temp directory or the project, then import it.");
    if (!statSync(file).isFile()) throw new Error("Expected a PNG file.");
    const data = new Uint8Array(readFileSync(file));
    if (data.length > 4_000_000) throw new Error("Reference exceeds 4 MB. Request a smaller section or a lower maxDimension.");
    if (data.length < 24 || !Buffer.from(data.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("Expected a PNG file.");
    const view = Buffer.from(data.subarray(16, 24));
    const size = { width: view.readUInt32BE(0), height: view.readUInt32BE(4) };
    if (size.width * size.height > 16_000_000) throw new Error("Choose a smaller section.");
    return { captureId: this.save(data), ...size };
  }

  /** Capture one element at each width. With edits it is a mockup: applied in the browser only. */
  async render(page: string, selector: string, widths: number[], opts: { purchaseScenario?: PurchaseScenario; preview?: z.infer<typeof previewChanges>; baseline?: boolean; detail?: boolean; images?: boolean; design?: z.infer<typeof designChecks> }) {
    const { purchaseScenario: scenario, preview, baseline, detail, images = true } = opts;
    const full = ["body", "html"].includes(selector.trim());
    if (opts.design?.some(c => !widths.includes(c.width))) throw Error("Include each design viewport in widths.");
    if (baseline && !preview) throw new Error("baseline requires preview edits.");
    if (preview?.some(edit => edit.atWidths?.some(w => !widths.includes(w)))) throw new Error("Every atWidths value must be in widths.");
    return this.browser(page, async open => {
      const pngs: { type: "image"; mimeType: string; data: string }[] = [];
      const reports: unknown[] = [];
      for (const width of widths) {
        const tab = await open(width);
        const edits = preview?.filter(edit => !edit.atWidths || edit.atWidths.includes(width)) ?? [];
        const capture = async (previewOnly: boolean) => {
          const element = await this.captureTarget(tab, selector);
          const report = await this.measure(tab, element, detail ? 101 : 1, full);
          const checks = opts.design?.filter(c => c.width === width) ?? [];
          const review = full || checks.length ? await pageReview(tab, checks) : undefined;
          const textStyles = full || detail ? await typography(tab, selector) : undefined;
          const warnings = scenario && await tab.evaluate(() => {
              const icons = Array.from(document.fonts).some(font => font.family.includes("Material Symbols") && font.status === "loaded");
              return icons ? [] : ["Material Symbols unavailable. Some icons may display as text in this isolated preview."];
            });
          if (warnings && page.endsWith("/payment")) warnings.push("Layout only. Payment services are offline.");
          if (warnings && page.endsWith("/policy-documentation")) warnings.push("Document delivery is offline.");
          if (warnings && page.endsWith("/confirmation")) warnings.push("Synthetic example only. No policy was issued.");
          const captures = [];
          for (const part of report.parts) {
            const data = full ? await tab.screenshot({ type: "png", clip: part, captureBeyondViewport: true })
              : await element.screenshot({ type: "png" });
            captures.push({ ...part, captureId: this.save(data) });
            if (images) pngs.push({ type: "image", mimeType: "image/png", data: Buffer.from(data).toString("base64") });
          }
          const coverage = { scope: full ? "page" : "section", ...report.bounds, tiles: captures.length };
          const problems = review?.issues.length || review?.design.some(c => c.error || c.differences?.length);
          reports.push({ width, metrics: report.metrics, coverage, previewOnly, textStyles,
            ...(scenario ? { purchaseScenario: scenario, synthetic: true, warnings } : {}),
            ...(review ? { review: { ...review, status: problems ? "needs revision" :
              review.truncated ? "incomplete" : "inspect images", behavior: "unverified" } } : {}),
            ...(captures.length === 1 ? { captureId: captures[0].captureId } : { tiles: captures }) });
        };
        if (baseline && edits.length) await capture(false);
        if (edits.length) await applyPreview(tab, edits);
        await capture(edits.length > 0);
        await tab.close();
      }
      return { reports, images: pngs };
    }, scenario);
  }

  executablePath() {
    return [process.env.AEM_CHROME_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "C:/Program Files/Google/Chrome/Application/chrome.exe"]
      .find(p => p && existsSync(p));
  }

  async browser<T>(page: string, run: (open: (width: number) => Promise<Page>) => Promise<T>, scenario?: PurchaseScenario) {
    if (scenario) checkPurchaseTarget(this.client.cfg.url, page);
    const executablePath = this.executablePath();
    if (!executablePath) throw new Error("Set AEM_CHROME_PATH to Chrome or Chromium.");
    // Scenario pages receive intercepted responses only. Direct connections, including
    // from popups outside the intercepted tab, must fail closed.
    const args = scenario ? ["--proxy-server=http://127.0.0.1:0", "--proxy-bypass-list=<-loopback>"] : [];
    const browser = await puppeteer.launch({ executablePath, headless: true, args });
    try {
      return await run(async width => {
        const tab = scenario ? await (await browser.createBrowserContext()).newPage() : await browser.newPage();
        await tab.setCacheEnabled(false);
        const url = this.client.url(page + ".html", "wcmmode=disabled");
        const origin = new URL(url).origin;
        await tab.setBypassServiceWorker(true);
        await tab.setRequestInterception(true);
        const ready = scenario && await preparePurchase(tab, this.client, page, url, scenario);
        if (!scenario) tab.on("request", request => {
          const target = new URL(request.url());
          const same = target.origin === origin;
          const blocked = (!same && request.redirectChain().length > 0) || request.method() !== "GET" || (!same && request.isNavigationRequest());
          const action = blocked ? request.abort() : request.continue(same ? {
            headers: { ...request.headers(), ...this.client.authHeaders() },
          } : {});
          void action.catch(() => undefined);
        });
        await tab.setViewport({ width, height: 900 });
        const response = await tab.goto(url, { waitUntil: "load" });
        if (!response?.ok() || response.url() !== url) throw new Error("Author preview failed or redirected. Check the session.");
        if (ready) await ready();
        await tab.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation-play-state: paused !important; scroll-behavior: auto !important; }" });
        return tab;
      });
    } finally {
      await browser.close();
    }
  }

  async conventions(page: string, widths: number[]) {
    return this.browser(page, async open => {
      const profiles = [];
      for (const width of widths) {
        const tab = await open(width);
        const tokens = await tab.evaluate(async () => {
          await document.fonts.ready;
          const counts: Record<string, Map<string, number>> = {};
          const layouts = new Map<string,object>();
          for (const node of Array.from(document.querySelectorAll("body, body *")).slice(0, 2000)) {
            if (!node.getClientRects().length) continue;
            const css = getComputedStyle(node);
            if (css.visibility === "hidden") continue;
            if (node.matches(".container > .cmp-container") && layouts.size < 24) {
              const outer = node.parentElement!;
              const b = node.getBoundingClientRect();
              const contentWidth = Math.round(b.width-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)
                -parseFloat(css.borderLeftWidth)-parseFloat(css.borderRightWidth));
              const insetLeft = Math.round(b.left+parseFloat(css.paddingLeft)+parseFloat(css.borderLeftWidth));
              const classes = Array.from(outer.classList).join(" ");
              const measurement = {classes,contentWidth,insetLeft,insetRight:innerWidth-insetLeft-contentWidth};
              layouts.set(JSON.stringify(measurement),measurement);
            }
            const text = Array.from(node.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim());
            const values = {
              typography: text ? [css.fontFamily + " " + css.fontWeight + " " + css.fontSize + "/" + css.lineHeight] : [],
              colors: text ? [css.color] : [],
              surfaces: [css.backgroundColor],
              spacing: [css.paddingTop, css.paddingLeft, css.marginBottom, css.rowGap, css.columnGap],
              layouts: [css.display === "grid" ? "grid " + css.gridTemplateColumns : css.display === "flex" ? "flex " + css.flexDirection : ""],
            };
            for (const [key, list] of Object.entries(values)) {
              const group = counts[key] ??= new Map();
              for (const item of list) {
                if (!item || ["0px", "normal", "rgba(0, 0, 0, 0)"].includes(item)) continue;
                group.set(item, (group.get(item) ?? 0) + 1);
              }
            }
          }
          const media = new Set<string>();
          for (const sheet of Array.from(document.styleSheets)) {
            try {
              for (const rule of Array.from(sheet.cssRules)) {
                if (rule instanceof CSSMediaRule && /width/i.test(rule.conditionText)) media.add(rule.conditionText);
                if (media.size >= 40) break;
              }
            } catch { /* Cross-origin stylesheet rules are inaccessible. */ }
            if (media.size >= 40) break;
          }
          counts.mediaQueries = new Map([...media].map(query => [query, Number(matchMedia(query).matches)]));
          return { containers: [...layouts.values()], ...Object.fromEntries(Object.entries(counts).map(([key, group]) =>
            [key, [...group].sort((a,b) => b[1] - a[1]).slice(0, 8).map(([value]) => value)])) };
        });
        profiles.push({ width, ...tokens, textStyles: await typography(tab, "body", 20) });
        await tab.close();
      }
      return profiles;
    });
  }

  async captureTarget(tab: Page, selector: string) {
    const el = await tab.waitForSelector(selector, { visible: true, timeout: 5000 });
    if (!el) throw new Error("Section missing");
    if ((await tab.$$(selector)).length !== 1) throw new Error("Choose a unique selector.");
    return el;
  }

  async capture(tab: Page, target: string | ElementHandle<Element>, metricLimit = 101) {
    const width = tab.viewport()!.width;
    const el = typeof target === "string" ? await this.captureTarget(tab, target) : target;
    if (typeof target !== "string" && !(await el.isVisible())) throw new Error("The comparison crop must stay visible.");
    const { metrics } = await this.measure(tab, el, metricLimit, false);
    const data = await el.screenshot({ type: "png" });
    return { width, metrics, data };
  }

  private async measure(tab: Page, el: ElementHandle<Element>, metricLimit: number, full: boolean) {
    if (full) await tab.evaluate(() => window.scrollTo(0, 0));
    else await el.scrollIntoView();
    const { metrics, bounds } = await el.evaluate(async (root, limit, full) => {
      const images = Array.from(root.querySelectorAll("img"));
      if (root instanceof HTMLImageElement) images.unshift(root);
      const visible = images.filter(img => img.getClientRects().length && (img.currentSrc || img.src || img.srcset));
      for (const img of visible) img.loading = "eager";
      const ready = Promise.all([document.fonts.ready, ...visible.map(img => img.decode().catch(() => {
        throw new Error("A visible image failed to decode. Check asset access before comparing.");
      }))]);
      let timer: number | undefined;
      try {
        await Promise.race([ready, new Promise((_, reject) => {
          timer = window.setTimeout(() => reject(new Error("Timed out waiting for images and fonts.")), 10000);
        })]);
      } finally {
        clearTimeout(timer);
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const nodes = limit === 1 ? [root] : [root, ...Array.from(root.querySelectorAll("*:not(script,link,style,noscript,template,svg *)")).filter(n => n.getClientRects().length).slice(0, limit - 1)];
      const metrics = nodes.map(n => {
        const style = getComputedStyle(n);
        const { x, y, width, height } = n.getBoundingClientRect();
        return { tag: n.tagName, classes: n.className.toString(), x: x + scrollX, y: y + scrollY, width, height,
          fontWeight: style.fontWeight, fontStyle: style.fontStyle, fontSize: style.fontSize, lineHeight: style.lineHeight,
          textAlign: style.textAlign, alignItems: style.alignItems, justifyContent: style.justifyContent,
          objectPosition: style.objectPosition, font: style.font, color: style.color, background: style.backgroundColor, padding: style.padding,
          margin: style.margin, gap: style.gap, display: style.display, objectFit: style.objectFit,
          overflow: n.scrollWidth > n.clientWidth && n.clientWidth > 0 };
      });
      const box = root.getBoundingClientRect();
      const doc = document.documentElement;
      const bounds = full ? { x: 0, y: 0, width: Math.max(innerWidth, doc.scrollWidth, document.body.scrollWidth),
        height: Math.max(innerHeight, doc.scrollHeight, document.body.scrollHeight) } :
        { x: Math.max(0, box.x + scrollX), y: Math.max(0, box.y + scrollY), width: box.width, height: box.height };
      return { metrics, bounds };
    }, metricLimit, full);
    const { width, height } = bounds;
    const tile = full ? Math.min(12000, Math.floor(16_000_000 / width)) : height;
    if (height <= 0 || width <= 0 || (full ? width > 12000 || height > tile * 8 : width * height > 16_000_000)) throw Error("Capture too large. Review smaller sections through the footer.");
    const parts = [];
    for (let y = 0; y < height; y += tile)
      parts.push({ ...bounds, y: bounds.y + y, height: Math.min(tile, height - y) });
    return { metrics, bounds, parts };
  }

  compare(reference: string, actual: string) {
    return this.difference(this.read(reference), this.read(actual));
  }

  difference(a: PNG, b: PNG) {
    const width = Math.max(a.width, b.width);
    const height = Math.max(a.height, b.height);
    if (width * height > 16_000_000) throw new Error("Choose comparable section sizes.");
    let changed = 0;
    let distance = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let delta = 255;
        if (x < a.width && y < a.height && x < b.width && y < b.height) {
          delta = 0;
          for (let c = 0; c < 4; c++) {
            delta = Math.max(delta, Math.abs(a.data[(y * a.width + x) * 4 + c] - b.data[(y * b.width + x) * 4 + c]));
          }
        }
        if (delta > 12) changed++;
        distance += delta;
      }
    }
    return { widthDelta: b.width - a.width, heightDelta: b.height - a.height,
      changedFraction: changed / (width * height), error: distance / (255 * width * height) };
  }
}
