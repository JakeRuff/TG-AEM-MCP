import * as cheerio from "cheerio";

const TAGS = new Set([
  "p", "br", "strong", "b", "em", "i", "u", "s", "sub", "sup", "a", "ul", "ol", "li",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "span",
  "table", "thead", "tbody", "tr", "th", "td",
]);
const ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "target", "rel", "title"]),
  span: new Set(["class"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  td: new Set(["colspan", "rowspan"]),
  "*": new Set(["style"]),
};

export interface RteResult {
  html: string;
  errors: string[];
  spanClasses: string[];
  links: string[];
}

/**
 * Validate rich text against an explicit tag/attribute allowlist. Unsafe or unknown markup is
 * refused (reported), not silently rewritten, so the plan author can fix the source.
 */
export function checkRte(html: string): RteResult {
  const errors: string[] = [];
  const spanClasses = new Set<string>();
  const links: string[] = [];
  const $ = cheerio.load(`<div id="__r">${html}</div>`, null, false);
  $("#__r *").each((_, el: any) => {
    const tag = el.tagName?.toLowerCase();
    if (!TAGS.has(tag)) {
      errors.push(`<${tag}> is not allowed in rich text`);
      return;
    }
    for (const [name, value] of Object.entries<string>(el.attribs ?? {})) {
      const n = name.toLowerCase();
      if (n.startsWith("on")) {
        errors.push(`event handler attribute ${n} on <${tag}>`);
        continue;
      }
      if (n === "style") {
        const decls = value.split(";").map((d) => d.trim()).filter(Boolean);
        if (decls.some((d) => !/^text-align\s*:\s*(left|right|center|justify)$/i.test(d))) errors.push(`style="${value}" on <${tag}> (only text-align is allowed)`);
        continue;
      }
      if (!(ATTRS[tag]?.has(n) || ATTRS["*"].has(n))) {
        errors.push(`attribute ${n} on <${tag}> is not allowed`);
        continue;
      }
      if (n === "href") {
        if (/^\s*(javascript|data|vbscript):/i.test(value)) errors.push(`unsafe link href="${value}"`);
        else links.push(value);
      }
      if (tag === "span" && n === "class") value.split(/\s+/).filter(Boolean).forEach((c) => spanClasses.add(c));
    }
  });
  return { html: html.trim(), errors, spanClasses: [...spanClasses], links };
}
