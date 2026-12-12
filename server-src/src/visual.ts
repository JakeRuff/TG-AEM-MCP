import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import puppeteer, { type Page } from "puppeteer-core";
import { PNG } from "pngjs";
import { z } from "zod";
import { AemClient } from "./aem.js";

const width = z.number().int().min(240).max(2560);
export const shot = { selector: z.string().min(1).default("body"), width: width.default(1440) };
export const widths = z.array(width).min(1).max(5).default([1440, 768, 390]);
export const captureId = z.string().uuid();

export class Visual {
  constructor(private client: AemClient, private directory: string) {}

  save(data: Uint8Array) {
    const id = randomUUID();
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.directory, id + ".png"), data, { mode: 0o600 });
    return id;
  }

  read(id: string) {
    const data = readFileSync(join(this.directory, captureId.parse(id) + ".png"));
    if (data.readUInt32BE(16) * data.readUInt32BE(20) > 16_000_000) throw new Error("Choose a smaller section.");
    return PNG.sync.read(data);
  }

  executablePath() {
    return [process.env.AEM_CHROME_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe"]
      .find(p => p && existsSync(p));
  }

  async browser<T>(page: string, run: (open: (width: number) => Promise<Page>) => Promise<T>) {
    const executablePath = this.executablePath();
    if (!executablePath) throw new Error("Set AEM_CHROME_PATH to Chrome or Chromium.");
    const browser = await puppeteer.launch({ executablePath, headless: true });
    try {
      return await run(async width => {
        const tab = await browser.newPage();
        await tab.setCacheEnabled(false);
        const url = this.client.url(page + ".html", "wcmmode=disabled");
        const origin = new URL(url).origin;
        await tab.setBypassServiceWorker(true);
        await tab.setRequestInterception(true);
        tab.on("request", request => {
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
        await tab.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation-play-state: paused !important; scroll-behavior: auto !important; }" });
        return tab;
      });
    } finally {
      await browser.close();
    }
  }

  async capture(tab: Page, selector: string) {
    const width = tab.viewport()!.width;
    const el = await tab.waitForSelector(selector, { visible: true, timeout: 5000 });
    if (!el) throw new Error("Section missing");
    if ((await tab.$$(selector)).length !== 1) throw new Error("Choose a unique selector.");
    await el.scrollIntoView();
    const metrics = await el.evaluate(async (root) => {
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
      const nodes = [root, ...Array.from(root.querySelectorAll("*")).slice(0, 100)];
      return nodes.map(n => {
        const style = getComputedStyle(n);
        const { x, y, width, height } = n.getBoundingClientRect();
        return { tag: n.tagName, classes: n.className.toString(), x: x + scrollX, y: y + scrollY, width, height,
          font: style.font, color: style.color, background: style.backgroundColor, padding: style.padding,
          margin: style.margin, gap: style.gap, display: style.display, objectFit: style.objectFit,
          overflow: n.scrollWidth > n.clientWidth && n.clientWidth > 0 };
      });
    });
    if (metrics[0].width * metrics[0].height > 16_000_000) throw new Error("Choose a smaller section.");
    const data = await el.screenshot({ type: "png" });
    return { width, metrics, data };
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
