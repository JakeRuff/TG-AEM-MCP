import { load } from "cheerio";
import { z } from "zod";
import type { Page } from "puppeteer-core";
import type { StyleGroup } from "./policy.js";

export const placeholder = /\[(?:support |contact |insert |your )?(?:email|phone|number|address|link|url|name|tbd|todo)\]|\*{4,}@|\b(?:lorem ipsum|TBD|TODO)\b/i;

// Content warnings are separate from policy validity. A button can legitimately have a JS action.
export function contentWarnings(node: Record<string, unknown>, path: string) {
  const warnings: string[] = [];
  const type = String(node["sling:resourceType"]);
  if (["text", "jcr:title", "description"].some(k => typeof node[k] === "string" && placeholder.test(node[k])))
    warnings.push(path + ": possible placeholder or masked content. Confirm the actual copy.");
  if (/\/button$/.test(type) && !/\/form\/button$/.test(type) && !node.linkURL && !node.link && !node.url && String(node.modalOpen) !== "true")
    warnings.push(path + ": no button destination. Verify an intentional action or supply the link.");
  if (node.type === "password")
    warnings.push(path + ": credential input. Confirm the native sign-in integration. Keep simulated credentials out of saved content.");
  return warnings;
}

export function teaserCandidate(tree: any, allowed: string[] | null) {
  const types = Object.values<any>(tree).map(child => child?.["sling:resourceType"]?.split("/").pop());
  if (types.includes("title") && types.includes("button") && (types.includes("image") || types.includes("text")))
    return allowed?.find(rt => rt.endsWith("/teaser"));
}

export function inspectTree(tree: any, path: string, inForm: boolean, errors: string[], warnings: string[]) {
  const type = tree["sling:resourceType"];
  if (typeof type !== "string") return;
  warnings.push(...contentWarnings(tree, path));
  if (tree.type === "password" && /\/form\/text$/.test(type) && !inForm)
    errors.push(path + ": standalone password field outside a form. Inspect the native login component or keep the sign-in mockup in a preview.");
  const children = Object.entries<any>(tree).filter(([, v]) => typeof v?.["sling:resourceType"] === "string");
  for (const [key, child] of children)
    inspectTree(child, path + "/" + key, inForm || /\/form\/container$/.test(type), errors, warnings);
}

const px = z.number().min(0).max(100000).optional();
export const targetStyle = z.strictObject({
  width: px, height: px, x: z.number().optional(), y: z.number().optional(), fontSize: px, lineHeight: px,
  fontStyle: z.enum(["normal", "italic", "oblique"]).optional(),
  fontFamily: z.string().trim().min(1).max(150).optional(),
  fontWeight: z.number().int().min(1).max(1000).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  background: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), gap: px
}).refine(v => Object.keys(v).length > 0, "Give at least one design value.");
export const designChecks = z.array(z.strictObject({
  width: z.number().int().min(240).max(2560), selector: z.string().min(1).max(500), expected: targetStyle
})).min(1).max(40);
type Target = z.infer<typeof targetStyle>;
type Actual = Record<string, string | number | null>;

function differences(actual: Actual, expected: Target) {
  return Object.entries(expected).flatMap(([property, wanted]) => {
    const value = actual[property];
    const delta = typeof wanted === "number" && typeof value === "number" ? Math.abs(value - wanted) : undefined;
    const equal = delta === undefined ? String(value).toLowerCase() === String(wanted).toLowerCase()
      : delta <= (property === "fontWeight" ? 0 : 1);
    return equal ? [] : [{ property, expected: wanted, actual: value,
      distance: delta === undefined ? 1 : Math.min(1, delta / Math.max(1, Math.abs(Number(wanted)))) }];
  });
}

// Executed in the isolated page. No field values or free text are collected.
export async function pageReview(tab: Page, checks: z.infer<typeof designChecks>) {
  const { issues, measured, truncated } = await tab.evaluate((checks, pattern) => {
    const findings = new Set<string>();
    if (document.documentElement.scrollWidth > innerWidth + 1) findings.add("Page wider than the viewport");
    const candidates = document.querySelectorAll<HTMLElement>("body *:not(script,style,link,svg,svg *,template,noscript)");
    const canvas = document.createElement("canvas").getContext("2d");
    const placeholder = new RegExp(pattern, "i");
    for (const el of Array.from(candidates).slice(0, 6000)) {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
      const name = el.id ? "#" + CSS.escape(el.id) : el.localName + Array.from(el.classList).slice(0, 2).map(c => "." + CSS.escape(c)).join("");
      const where = name + " at y=" + Math.round(el.getBoundingClientRect().y + scrollY);
      const style = getComputedStyle(el);
      if (el.clientWidth && el.scrollWidth > el.clientWidth + 1 && !["auto", "scroll"].includes(style.overflowX) &&
          !Array.from(el.children).some(c => c.clientWidth && c.scrollWidth > c.clientWidth + 1))
        findings.add("Check horizontal overflow in " + where);
      if (el instanceof HTMLInputElement) {
        if (el.type === "password" && !el.disabled && !el.readOnly)
          findings.add((el.form ? "Sign-in integration unverified" : "Enabled password field outside a form") + " in " + where);
        if (el.placeholder && canvas && el.clientWidth) {
          const css = getComputedStyle(el, "::placeholder");
          canvas.font = css.font || style.font;
          if (canvas.measureText(el.placeholder).width > el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1)
            findings.add("Placeholder may be clipped in " + where);
        }
      }
      if (el instanceof HTMLAnchorElement && /^(?:#|javascript:void\(0\);?)?$/i.test(el.getAttribute("href")?.trim() ?? ""))
        findings.add("Check missing link destination in " + where);
      if (el instanceof HTMLAnchorElement && el.hash && el.href.split("#")[0] === location.href.split("#")[0] &&
          document.getElementById(el.hash.slice(1))?.contains(el))
        findings.add("Check link targeting its own section in " + where);
      if (el instanceof HTMLButtonElement && !el.disabled && !el.form && el.matches(".cmp-button") && !el.hasAttribute("aria-controls"))
        findings.add("Verify standalone button action in " + where);
      if (Array.from(el.childNodes).some(n => n.nodeType === 3 && placeholder.test(n.textContent ?? "")))
        findings.add("Possible placeholder copy in " + where);
    }
    const measured = checks.map(c => {
      try {
        const nodes = document.querySelectorAll(c.selector);
        if (nodes.length !== 1 || !nodes[0].getClientRects().length) return null;
        const el = nodes[0], s = getComputedStyle(el), box = el.getBoundingClientRect();
        if (s.visibility === "hidden") return null;
        return { width: box.width, height: box.height, x: box.x + scrollX, y: box.y + scrollY,
          fontSize: parseFloat(s.fontSize), lineHeight: parseFloat(s.lineHeight), fontWeight: Number(s.fontWeight),
          fontStyle: s.fontStyle, fontFamily: s.fontFamily.split(",")[0].replace(/["']/g, "").trim(),
          color: s.color, background: s.backgroundColor, gap: parseFloat(s.gap) };
      } catch { return null; }
    });
    return { issues: Array.from(findings).slice(0, 25), measured, truncated: candidates.length > 6000 || findings.size > 25 };
  }, checks, placeholder.source);
  const design = checks.map(({ selector, expected }, i) => {
    const actual = measured[i];
    return actual ? { selector, differences: differences(normalize(actual), expected) } :
      { selector, error: "Expected one visible match. Check the selector." };
  });
  return { issues, truncated, design };
}

function normalize(values: Actual) {
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === "number" && !Number.isFinite(v)) values[k] = null;
    if (typeof v === "string" && /^rgb\(/.test(v))
      values[k] = "#" + v.match(/\d+/g)!.map(n => Number(n).toString(16).padStart(2, "0")).join("");
  }
  return values;
}

// Inspect actual text runs. An element's computed style can differ from every word inside it.
export async function typography(tab: Page, selector = "body", limit = 40) {
  return tab.evaluate((selector, limit) => {
    const root = document.querySelector(selector);
    if (!root) return [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const runs = [];
    const seen = new Set<string>();
    for (let n = walker.nextNode(); n && runs.length < limit; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest("script,style,noscript,textarea,select,svg") || !el.getClientRects().length) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden") continue;
      const trail = [];
      for (let node: Element | null = el; node && trail.length < 5; node = node.parentElement) {
        trail.unshift(node.localName + Array.from(node.classList).slice(0, 3).map(c => "." + CSS.escape(c)).join(""));
        if (node === root) break;
      }
      const signature = { element: trail.join(" > "), family: style.fontFamily, fontSize: style.fontSize,
        fontWeight: style.fontWeight, fontStyle: style.fontStyle, lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing, color: style.color };
      const key = JSON.stringify(signature);
      if (seen.has(key)) continue;
      seen.add(key);
      runs.push({ ...signature, y: Math.round(el.getBoundingClientRect().y + scrollY) });
    }
    return runs;
  }, selector, limit);
}

type Detail = { groups: StyleGroup[]; htmlId?: string; ids: string[] };

// Path and authored id are authoritative. A unique text + policy match is only a read-only hint.
export async function resolveElement(tab: Page, path: string, detail: Detail, selector?: string, text?: unknown) {
  const copy = typeof text === "string" ? load(text, null, false).root().text().replace(/\s+/g, " ").trim() : "";
  const classes = detail.groups.flatMap(g => g.styles.filter(s => detail.ids.includes(s.id)))
    .flatMap(s => s.classes.split(/\s+/).filter(Boolean));
  return tab.evaluate(({ path, htmlId, selector, copy, classes }) => {
    const pathSelector = ["data-cq-resource-path","data-cq-path","data-resource-path","data-path"]
      .map(k => "[" + k + '="' + CSS.escape(path) + '"]').join(",");
    const paths = document.querySelectorAll(pathSelector);
    const id = htmlId ? "#" + CSS.escape(htmlId) : "";
    let root = paths.length === 1 ? paths[0] : id && document.querySelectorAll(id).length === 1 ? document.querySelector(id) : null;
    const evidence = paths.length === 1 ? "repository path" : root ? "authored id" : "selector only";
    let inferred = false;
    if (!root && !paths.length && copy && classes.length) {
      const candidates = Array.from(document.getElementsByClassName(classes.join(" "))).filter(el =>
        el.getClientRects().length && el.textContent?.replace(/\s+/g, " ").trim() === copy);
      if (candidates.length === 1 && !candidates[0].matches("[data-cq-resource-path],[data-cq-path],[data-resource-path]")) {
        root = candidates[0];
        inferred = true;
      }
    }
    const matches = selector ? Array.from(document.querySelectorAll(selector)) :
      root ? [root] : Array.from(document.querySelectorAll("body [id], body [data-cq-resource-path]"));
    const scoped = root ? matches.filter(el => root.contains(el)) : matches;
    const chains = [];
    for (const el of [root, ...scoped.slice(0, 8)]) {
      const chain = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        if (n.id && document.querySelectorAll("#" + CSS.escape(n.id)).length === 1) {
          chain.unshift("#" + CSS.escape(n.id));
          break;
        }
        const index = n.parentElement ? Array.from(n.parentElement.children).indexOf(n) + 1 : 1;
        chain.unshift(n.localName + ":nth-child(" + index + ")");
      }
      chains.push(chain.join(" > "));
    }
    if ((selector || root) && scoped.length === 1)
      return { wrapper: chains[0], selector: chains[1], scoped: !!root,
        evidence: inferred ? "inferred from unique text and policy classes, verify visually" : evidence };
    return { matches: scoped.length, candidates: chains.slice(1) };
  }, { path, htmlId: detail.htmlId, selector, copy, classes });
}

// Try only policy alternatives from one group at a time, in a disposable browser.
export async function recommend(tab: Page, wrapper: string, selector: string, detail: Detail, expected: Target) {
  const choices = detail.groups.flatMap(group => group.styles.filter(s => !detail.ids.includes(s.id) && s.classes).map(s => ({
    add: s.id, remove: group.multiple ? [] : group.styles.filter(x => detail.ids.includes(x.id)).map(x => x.id),
    label: group.label + " / " + s.label
  })));
  const styles = detail.groups.flatMap(g => g.styles);
  if (detail.ids.some(id => !styles.some(s => s.id === id))) return { unavailable: "Refresh unresolved policy choices." };
  const classes = (ids: string[]) => styles.filter(s => ids.includes(s.id)).flatMap(s => s.classes.split(/\s+/).filter(Boolean));
  const current = classes(detail.ids);
  const variants = choices.slice(0, 100).map(c => {
    const ids = [...detail.ids.filter(id => !c.remove.includes(id)), c.add];
    return { ids, label: c.label, classes: classes(ids) };
  });
  const values = await tab.evaluate((wrapper, selector, current, variants) => {
    const root = document.querySelector(wrapper), node = document.querySelector(selector);
    if (!root || !node || !root.contains(node) || !current.every(c => root.classList.contains(c))) return [];
    const original = root.getAttribute("class");
    try {
      return [current, ...variants].map(list => {
        root.setAttribute("class", original ?? "");
        root.classList.remove(...current);
        root.classList.add(...list);
        if (!node.getClientRects().length || getComputedStyle(node).visibility === "hidden") return null;
        const s = getComputedStyle(node), b = node.getBoundingClientRect();
        return { width: b.width, height: b.height, x: b.x + scrollX, y: b.y + scrollY, fontSize: parseFloat(s.fontSize),
          lineHeight: parseFloat(s.lineHeight), fontWeight: Number(s.fontWeight), color: s.color,
          fontStyle: s.fontStyle, fontFamily: s.fontFamily.split(",")[0].replace(/["']/g, "").trim(),
          background: s.backgroundColor, gap: parseFloat(s.gap) };
      });
    } finally {
      if (original === null) root.removeAttribute("class");
      else root.setAttribute("class", original);
    }
  }, wrapper, selector, current, variants.map(v => v.classes));
  if (!values[0]) return { unavailable: "Verify the wrapper and its current policy classes." };
  const score = (v: Actual) => differences(normalize(v), expected).reduce((n,d) => n + d.distance, 0);
  const before = score(values[0]);
  const closer = variants.flatMap(({ ids, label }, i) => {
    const actual = values[i+1];
    if (!actual) return [];
    const distance = score(actual);
    return distance < before ? [{ ids, label, distance, remaining: differences(actual, expected) }] : [];
  }).sort((a,b) => a.distance - b.distance).slice(0,3);
  return { previewOnly: true, before: differences(values[0], expected), tested: variants.length, truncated: variants.length < choices.length, closer };
}
