import * as cheerio from "cheerio";

export interface LegacyBlock {
  kind: "heading" | "text" | "image" | "link" | "list" | "table" | "embed" | "section";
  level?: number;
  text?: string;
  html?: string;
  src?: string;
  alt?: string;
  href?: string;
  items?: string[];
  cls?: string;
  children?: LegacyBlock[];
}

const RTE_TAGS = new Set(["p", "br", "strong", "b", "em", "i", "u", "a", "ul", "ol", "li", "sup", "sub", "h2", "h3", "h4"]);

/** Strip HTML down to what the AEM RTE accepts. */
export function cleanRte($: cheerio.CheerioAPI, el: any, base: string): string {
  const clone = $(el).clone();
  clone.find("script,style,noscript").remove();
  clone.find("*").each((_, n: any) => {
    const tag = n.tagName?.toLowerCase();
    const $n = $(n);
    if (!RTE_TAGS.has(tag)) {
      $n.replaceWith($n.contents());
      return;
    }
    const href = $n.attr("href");
    for (const attr of Object.keys(n.attribs ?? {})) $n.removeAttr(attr);
    if (tag === "a" && href) $n.attr("href", absolutize(href, base));
  });
  const rootTag = (clone[0] as any)?.tagName?.toLowerCase();
  const inner = (clone.html() ?? "").replace(/\s+/g, " ").trim();
  return rootTag && RTE_TAGS.has(rootTag) && rootTag !== "a" ? `<${rootTag}>${inner}</${rootTag}>` : inner;
}

function absolutize(u: string, base: string): string {
  try {
    return new URL(u, base).toString();
  } catch {
    return u;
  }
}

export function extractLegacyPage(html: string, baseUrl: string, selector?: string) {
  const $ = cheerio.load(html);
  const meta = {
    title: $("title").first().text().trim() || undefined,
    description: $('meta[name="description"]').attr("content"),
    ogTitle: $('meta[property="og:title"]').attr("content"),
    ogImage: $('meta[property="og:image"]').attr("content"),
    canonical: $('link[rel="canonical"]').attr("href"),
    lang: $("html").attr("lang"),
  };

  let root = selector ? $(selector).first() : $("main").first();
  if (!root.length) root = $("body");
  root = root.clone();
  root.find("script,style,noscript,template,svg").remove();
  if (!selector) root.find("header,footer,nav,[role=navigation],.cookie,#cookie-banner").remove();

  const images = new Set<string>();

  const walk = (el: any): LegacyBlock[] => {
    const blocks: LegacyBlock[] = [];
    $(el)
      .children()
      .each((_, child: any) => {
        const tag = child.tagName?.toLowerCase();
        const $c = $(child);
        if (/^h[1-6]$/.test(tag)) {
          blocks.push({ kind: "heading", level: Number(tag[1]), text: $c.text().trim() });
        } else if (tag === "p" || tag === "blockquote") {
          // a paragraph holding only an image is an image
          const img = $c.find("img");
          if (img.length && !$c.text().trim()) blocks.push(...walk(child));
          else if ($c.text().trim()) blocks.push({ kind: "text", html: cleanRte($, child, baseUrl) });
        } else if (tag === "img" || tag === "picture") {
          const img = tag === "img" ? $c : $c.find("img").first();
          const src = img.attr("src") || img.attr("data-src") || img.attr("srcset")?.split(/[ ,]/)[0];
          if (src) {
            const abs = absolutize(src, baseUrl);
            images.add(abs);
            blocks.push({ kind: "image", src: abs, alt: img.attr("alt") ?? "" });
          }
        } else if (tag === "ul" || tag === "ol") {
          blocks.push({ kind: "list", html: cleanRte($, child, baseUrl), items: $c.children("li").map((_, li) => $(li).text().trim()).get() });
        } else if (tag === "table") {
          blocks.push({ kind: "table", html: $.html(child).replace(/\s+/g, " ").slice(0, 4000) });
        } else if (tag === "iframe" || tag === "video") {
          blocks.push({ kind: "embed", src: absolutize($c.attr("src") || $c.find("source").attr("src") || "", baseUrl) });
        } else if (tag === "a" && !$c.children("div,section").length) {
          const href = $c.attr("href");
          if (href && $c.text().trim()) blocks.push({ kind: "link", text: $c.text().trim(), href: absolutize(href, baseUrl), cls: $c.attr("class") });
          $c.find("img").each((_, i) => {
            blocks.push(...walk($("<div>").append($(i).clone())[0]));
          });
        } else if ($c.children().length) {
          const kids = walk(child);
          if (kids.length === 1) blocks.push(kids[0]);
          else if (kids.length) blocks.push({ kind: "section", cls: [$c.attr("id") && `#${$c.attr("id")}`, $c.attr("class")].filter(Boolean).join(" ") || tag, children: kids });
        } else if ($c.text().trim()) {
          blocks.push({ kind: "text", html: `<p>${$c.text().trim()}</p>` });
        }
      });
    return blocks;
  };

  return { meta, blocks: walk(root[0]), images: [...images] };
}
