import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { load } from "cheerio";
import type { HTTPRequest, Page } from "puppeteer-core";
import type { AemClient } from "./aem.js";
import { purchaseFixture, purchaseStep, type PurchaseScenario } from "./purchase-fixtures.js";

// Pin the exact QA origin without publishing the internal author address.
const qa = "fd5f93ff0196c8037fe0a7d25c45def32e88384a6d4b1ec0b4fac6b85a202615";
export function checkPurchaseTarget(origin: string, page: string) {
  const url = new URL(origin);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && ["http:", "https:"].includes(url.protocol);
  if (origin !== url.origin || (!local && createHash("sha256").update(origin).digest("hex") !== qa))
    throw new Error("Purchase scenarios are restricted to QA Author or local AEM.");
  return purchaseStep(page);
}

// Chromium cannot forward a request. Fulfill only the document and presentation files
// through the existing authenticated AEM client, without importing browser cookies.
export function presentationAsset(url: URL, origin: string, type: string, page = "") {
  if (url.origin !== origin || url.username || url.password || url.hash ||
      (url.search && !/^\?(?:(?:v|ver|version|_)=)?[\w.-]{1,80}$/.test(url.search))) return false;
  const path = url.pathname;
  if (!/^\/[a-zA-Z0-9_./@,:-]+(?:%20[a-zA-Z0-9_./@,:-]+)*$/.test(path) || path.includes("//")) return false;
  const lib = path.startsWith("/etc.clientlibs/");
  const brand = path.startsWith("/content/dam/config/branding-stylesheets/");
  const dam = brand || path.startsWith("/content/dam/tg-direct/travelguard/") || path.startsWith("/content/dam/travelguard/");
  if (type === "script") return lib && path.endsWith(".js");
  if (type === "stylesheet") return (lib || brand) && path.endsWith(".css");
  if (type === "font") return (lib || dam) && /\.(woff2?|ttf|otf)$/i.test(path);
  const logo = path === "/content/dam/common-logos/travelguard/TravelGuard_RGB.svg" ||
    path === "/content/dam/common-logos/travelguard/TravelGuard_White.svg";
  return type === "image" && (lib || dam || logo || (page !== "" && path.startsWith(page + "/")) ||
    path.startsWith("/content/dam/site-images-docs/travelguard/images/") ||
    path === "/content/dam/site-images-docs/sandbox/plan-card-image-placeholder.jpg" ||
    path.startsWith("/content/experience-fragments/travelguard/us/purchase_new/")) &&
    /\.(png|jpe?g|svg|webp|gif|avif|ico)$/i.test(path);
}

// Local, fixed presentation asset. Do not forward font requests to a third party.
const icons = new URL(import.meta.url.endsWith("/aem-server.mjs") ? "./material-symbols/" :
  "../../plugins/aem-page-builder/server/material-symbols/", import.meta.url);

async function loadSymbols(tab: Page) {
  const font = readFileSync(new URL("material-symbols-rounded.woff2", icons)).toString("base64");
  const css = readFileSync(new URL("rounded.css", icons), "utf8")
    .replace(/@font-face\s*\{[^}]*\}/, "");
  await tab.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const face = new FontFace("Material Symbols Rounded", bytes.buffer, { weight: "100 700" });
    await face.load();
    document.fonts.add(face);
  }, font);
  await tab.addStyleTag({ content: css });
  await tab.evaluate(async () => {
    await document.fonts.ready;
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = '24px "Material Symbols Rounded"';
    if (ctx.measureText("check").width > 30) throw new Error("Local symbol font failed its ligature check");
  });
}

export async function preparePurchase(tab: Page, client: AemClient, page: string, documentUrl: string, scenario: PurchaseScenario) {
  const origin = new URL(documentUrl).origin;
  const step = checkPurchaseTarget(client.cfg.url, page);
  if (documentUrl !== client.url(page + ".html", "wcmmode=disabled")) throw new Error("Unexpected purchase URL.");
  const html = await client.request(page + ".html", {}, "wcmmode=disabled");
  if (html.status !== 200 || !html.headers.get("content-type")?.startsWith("text/html"))
    throw new Error("Purchase preview needs the authorized author page.");
  const body = new Uint8Array(await html.arrayBuffer());
  const images: string[] = [];
  if (step === "plans") {
    const $ = load(Buffer.from(body));
    $(".product-display-pct-image").each((_, el) => {
      const path = $(el).attr("data-path") || "";
      const index = ["deluxe", "preferred", "essential"].findIndex(label => path.endsWith("/" + label + "-plan.jpg"));
      const code = $(el).attr("data-product-code") || "";
      if (index >= 0 && /^[a-zA-Z0-9_-]{1,30}$/.test(code)) images[index] = code;
    });
  }
  const fixture = purchaseFixture(scenario, step, images);
  let documentRequested = false;
  async function fulfill(request: HTTPRequest) {
    const url = new URL(request.url());
    const document = request.isNavigationRequest();
    if (request.method() !== "GET" || request.redirectChain().length || request.frame() !== tab.mainFrame())
      return request.abort();
    if (document ? documentRequested || url.href !== documentUrl : !presentationAsset(url, origin, request.resourceType(), page))
      return request.abort();
    if (document) documentRequested = true;
    const response = document ? html : await client.request(decodeURIComponent(url.pathname), {}, url.search.slice(1));
    if (response.status !== 200 || (document && !response.headers.get("content-type")?.startsWith("text/html"))) {
      await response.body?.cancel();
      return request.abort();
    }
    // Keep browser security policies, never forward Set-Cookie or authentication headers.
    const headers: Record<string, string> = {};
    for (const key of ["content-type", "content-security-policy", "x-content-type-options", "cross-origin-resource-policy",
      "cross-origin-opener-policy", "cross-origin-embedder-policy", "permissions-policy"]) {
      const value = response.headers.get(key);
      if (value) headers[key] = value;
    }
    if (document) {
      const restrictions = "connect-src 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'self'";
      headers["content-security-policy"] = [headers["content-security-policy"], restrictions].filter(Boolean).join(", ");
    }
    await request.respond({ status: 200, headers, body: document ? body : new Uint8Array(await response.arrayBuffer()) });
  }
  tab.on("request", request => {
    void fulfill(request).catch(() => request.abort().catch(() => undefined));
  });
  await tab.evaluateOnNewDocument((target, state) => {
    if (window === window.top && location.href === target) {
      for (const [key, value] of Object.entries(state)) sessionStorage.setItem(key, value);
    }
  }, documentUrl, fixture.storage);

  return async () => {
    await loadSymbols(tab);
    try {
      const ready = await tab.waitForFunction(({ step, cards, total, plans, count }) => {
        if (document.querySelector(".pct-shell") || !document.body?.innerText.trim()) return false;
        if (step === "start-your-quote") return !!document.querySelector('[name="tripDepartureDate"]');
        if (step === "travelers" || step === "checkout") {
          const name = step === "travelers" ? "dateOfBirth" : "primaryTravalerFirstName";
          const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="' + name + '"]'));
          return inputs.filter(el => !!el.value).length >= count;
        }
        if (step === "plans") {
          const display = document.querySelector('[data-quote-key="initialQuoteResponse"]')?.closest(".product-display");
          const text = display?.textContent?.replaceAll(",", "") || "";
          return plans.every(p => text.includes(p.name) && text.includes(p.price)) && text.includes("Trip cancellation");
        }
        const summaries = document.querySelectorAll('[data-quote-key="selectedQuoteResponse"]');
        if (!summaries.length || !Array.from(summaries).some(key =>
          key.closest(".product-display")?.textContent?.replaceAll(",", "").includes(total))) return false;
        if (step === "confirmation") return document.body.innerText.includes("SAMPLE-PREVIEW-ONLY");
        if (step === "payment") return !!document.querySelector("#payment-details");
        if (step === "policy-documentation") return !!document.querySelector('[name="fulfillmentEmail"]');
        if (step === "travel-carriers") return !!document.querySelector('[name="airplane"]');
        const display = document.querySelector('[data-quote-key="allOptionalsResponse"]')?.closest(".product-display");
        if (!display || display.querySelectorAll('[id$="-remove"]').length !== cards.length) return false;
        return cards.every(({ code, name, price, checked }) => {
          const card = display.querySelector<HTMLElement>("#" + code + "-remove");
          const input = card?.querySelector<HTMLInputElement>('input[name="' + code + '_checkbox"]');
          return card && card.getClientRects().length && card.innerText.includes(name) &&
            card.innerText.replaceAll(",", "").includes(price) && !card.innerText.includes("{{") && input?.checked === checked;
        }) && Array.from(summaries).every(key => key.closest(".product-display")?.textContent?.replaceAll(",", "").includes(total));
      }, { timeout: 8000, polling: 100 }, { step, cards: fixture.cards, total: fixture.total, plans: fixture.plans, count: fixture.count });
      await ready.dispose();
    } catch {
      const status = await tab.evaluate(() => ({
        forms: document.forms.length, summaries: document.querySelectorAll('[data-quote-key="selectedQuoteResponse"]').length,
        shells: document.querySelectorAll(".pct-shell").length,
        travelers: document.querySelectorAll('[name="dateOfBirth"]').length,
        names: document.querySelectorAll('[name="primaryTravalerFirstName"]').length,
      })).catch(() => null);
      throw new Error("Synthetic " + step + " did not settle. Check native bindings and allowed assets. " + JSON.stringify(status));
    }
  };
}
