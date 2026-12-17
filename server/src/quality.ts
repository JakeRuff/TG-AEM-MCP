import { z } from "zod";
import type { Page } from "puppeteer-core";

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
  contentWidth: px, insetLeft: px, insetRight: px, paddingLeft: px, paddingRight: px, paddingTop: px, paddingBottom: px,
  rowGap: px, textAlign: z.enum(["left","center","right","start","end","justify"]).optional(),
  width: px, height: px, x: z.number().optional(), y: z.number().optional(), fontSize: px, lineHeight: px,
  fontStyle: z.enum(["normal", "italic", "oblique"]).optional(),
  fontFamily: z.string().trim().min(1).max(150).optional(),
  fontWeight: z.number().int().min(1).max(1000).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  background: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), gap: px
}).refine(v => Object.keys(v).length > 0, "Give at least one design value.");
export const designChecks = z.array(z.strictObject({
  width: z.number().int().min(240).max(2560), selector: z.string().min(1).max(500), word:z.string().trim().min(1).max(160).optional(), expected: targetStyle
})).min(1).max(40);
export type Target = z.infer<typeof targetStyle>;
export type Actual = Record<string, string | number | null>;

export function differences(actual: Actual, expected: Target) {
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
  const { issues, measured, truncated, emphasis } = await tab.evaluate((checks, pattern) => {
    const findings = new Set<string>();
    if (document.documentElement.scrollWidth > innerWidth + 1) findings.add("Page wider than the viewport");
    const typographyWarnings = new Set<string>();
    let wordBudget = 1800;
    const candidates = document.querySelectorAll<HTMLElement>("body *:not(script,style,link,svg,svg *,template,noscript)");
    const canvas = document.createElement("canvas").getContext("2d");
    const placeholder = new RegExp(pattern, "i");
    for (const el of Array.from(candidates).slice(0, 6000)) {
      if (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
      const name = el.id ? "#" + CSS.escape(el.id) : el.localName + Array.from(el.classList).slice(0, 2).map(c => "." + CSS.escape(c)).join("");
      const where = name + " at y=" + Math.round(el.getBoundingClientRect().y + scrollY);
      const style = getComputedStyle(el);
      if (el.matches("h1,h2,h3,h4,h5,h6")) {
        for (const child of el.querySelectorAll("span,b,strong")) {
          if (!child.getClientRects().length || !Array.from(child.childNodes).some(n=>n.nodeType===3 && n.textContent?.trim())) continue;
          const weight = getComputedStyle(child).fontWeight;
          if (weight !== style.fontWeight)
            typographyWarnings.add(where + " uses " + style.fontWeight + " with nested weight " + weight +
              " on " + child.localName + "." + Array.from(child.classList).join(".") +
              ". If the heading weight is intended, remove the override and verify the word.");
        }
      }
      if (el instanceof HTMLElement && innerWidth <= 800 && el.matches("p,h1,h2,h3,h4,h5,h6,a,button,.cmp-teaser__description")) {
        const r = el.getBoundingClientRect();
        const available = r.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        if (available < innerWidth * .4 && el.innerText.trim().length > 55 && r.height > parseFloat(style.fontSize)*7)
          findings.add("Narrow text column (" + Math.round(available) + "px) in " + where + ". Check ancestor padding.");
        if (r.height > parseFloat(style.fontSize)*1.8 && wordBudget>0) {
          const walker = document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          outer: for (let n=walker.nextNode(); n; n=walker.nextNode()) {
            for (const match of (n.textContent ?? "").matchAll(/[A-Za-zÀ-ž0-9]{4,}/g)) {
              if (--wordBudget<0) break outer;
              range.setStart(n, match.index!);
              range.setEnd(n, match.index!+match[0].length);
              const rects = Array.from(range.getClientRects()).filter(v=>v.width>0);
              if (rects.some(v=>Math.abs(v.y-rects[0].y)>2)) {
                findings.add("Word split across lines in " + where + ". Check available width.");
                break outer;
              }
            }
          }
        }
      }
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
        const runs = c.word ? [nodes[0],...nodes[0].querySelectorAll("*")].filter(el=>Array.from(el.childNodes)
          .some(n=>n.nodeType===3 && n.textContent?.replace(/\s+/g," ").includes(c.word!))) : [nodes[0]];
        if (runs.length !== 1 || !runs[0].getClientRects().length) return null;
        const el = runs[0], s = getComputedStyle(el), box = el.getBoundingClientRect();
        const inner = el.querySelector(":scope > .cmp-container") ?? el;
        const layout = inner.getBoundingClientRect(), css = getComputedStyle(inner);
        const left = layout.left + parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth);
        const right = layout.right - parseFloat(css.paddingRight) - parseFloat(css.borderRightWidth);
        if (s.visibility === "hidden") return null;
        return { width: box.width, height: box.height, x: box.x + scrollX, y: box.y + scrollY,
          fontSize: parseFloat(s.fontSize), lineHeight: parseFloat(s.lineHeight), fontWeight: Number(s.fontWeight),
          fontStyle: s.fontStyle, fontFamily: s.fontFamily.split(",")[0].replace(/["']/g, "").trim(),
          contentWidth:right-left,insetLeft:left,insetRight:innerWidth-right,textAlign:s.textAlign,
          paddingLeft:left-box.left,paddingRight:box.right-right,paddingTop:layout.top-box.top+parseFloat(css.paddingTop),
          paddingBottom:box.bottom-layout.bottom+parseFloat(css.paddingBottom),
          color: s.color, background: s.backgroundColor, gap: parseFloat(css.columnGap), rowGap:parseFloat(css.rowGap) };
      } catch { return null; }
    });
    return { emphasis: [...typographyWarnings].slice(0,12), issues: Array.from(findings).slice(0, 25), measured, truncated: candidates.length > 6000 || findings.size > 25 };
  }, checks, placeholder.source);
  const design = checks.map(({ selector, expected }, i) => {
    const actual = measured[i];
    if (actual) {
      const values = normalize(actual);
      return { selector, word:checks[i].word, actual:Object.fromEntries(Object.keys(expected).map(k=>[k,values[k]])), differences:differences(values,expected) };
    }
    return { selector, error: "Expected one visible match. Check the selector." };
  });
  return { issues, truncated, design, emphasis };
}

export function normalize(values: Actual) {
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
