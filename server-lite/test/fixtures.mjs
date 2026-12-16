// Load FileVault "DocView" content packages (the .content.xml trees AEM projects keep in git)
// into the JSON shape the mock AEM serves. Lets the tests run against real dialogs, templates and
// policies (Adobe Core Components, WKND) instead of hand-written ones.
import * as cheerio from "cheerio";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const unescapeName = (n) => n.replace(/_x([0-9a-fA-F]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** Directory names mangle the namespace prefix: _cq_dialog → cq:dialog, _jcr_content → jcr:content. */
export function fsNameToJcr(name) {
  const m = name.match(/^_([a-z]+)_(.+)$/);
  return m ? `${m[1]}:${m[2]}` : name;
}

function parseValue(raw) {
  let type = "String";
  let v = raw;
  const tm = v.match(/^\{([A-Za-z]+)\}/);
  if (tm) {
    type = tm[1];
    v = v.slice(tm[0].length);
  }
  const conv = (s) => {
    if (type === "Boolean") return s === "true";
    if (type === "Long") return parseInt(s, 10);
    if (type === "Double" || type === "Decimal") return parseFloat(s);
    return s;
  };
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1);
    if (inner === "") return [];
    const parts = [];
    let cur = "";
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (c === "\\" && i + 1 < inner.length) cur += inner[++i];
      else if (c === ",") {
        parts.push(cur);
        cur = "";
      } else cur += c;
    }
    parts.push(cur);
    return parts.map(conv);
  }
  if (v.startsWith("\\")) v = v.slice(1);
  return conv(v);
}

function elementToNode(el) {
  const node = {};
  for (const [k, v] of Object.entries(el.attribs ?? {})) {
    if (k.startsWith("xmlns")) continue;
    node[k] = parseValue(v);
  }
  for (const child of el.children ?? []) {
    if (child.type !== "tag") continue;
    node[unescapeName(child.name)] = elementToNode(child);
  }
  return node;
}

export function docviewToJson(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const root = $.root().children().filter((_, e) => e.type === "tag")[0];
  return elementToNode(root);
}

function merge(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== "object" || Array.isArray(target[k])) target[k] = {};
      merge(target[k], v);
    } else target[k] = v;
  }
  return target;
}

/** Read a jcr_root sub-directory into a node tree. */
export function loadDir(dir) {
  const node = {};
  const content = join(dir, ".content.xml");
  if (existsSync(content)) merge(node, docviewToJson(readFileSync(content, "utf8")));
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      const name = fsNameToJcr(entry);
      node[name] = merge(node[name] ?? {}, loadDir(p));
    } else if (entry.endsWith(".xml") && entry !== ".content.xml") {
      // serialized single node, e.g. _cq_editConfig.xml
      try {
        const name = fsNameToJcr(entry.slice(0, -4));
        node[name] = merge(node[name] ?? {}, docviewToJson(readFileSync(p, "utf8")));
      } catch {
        /* not a docview file */
      }
    }
  }
  if (!node["jcr:primaryType"]) node["jcr:primaryType"] = "nt:folder";
  return node;
}

/** Mount a directory at a JCR path inside a repo object. */
export function mount(repo, jcrPath, dir) {
  let n = repo;
  const segs = jcrPath.split("/").filter(Boolean);
  for (const s of segs.slice(0, -1)) n = n[s] ??= { "jcr:primaryType": "nt:folder" };
  const last = segs[segs.length - 1];
  n[last] = merge(n[last] ?? {}, loadDir(dir));
  return repo;
}

/** Build a repo from local clones of adobe/aem-core-wcm-components and adobe/aem-guides-wknd. */
export function wkndRepo({ core, wknd }) {
  const repo = { "jcr:primaryType": "rep:root" };
  mount(repo, "/apps/core/wcm/components", join(core, "content/src/content/jcr_root/apps/core/wcm/components"));
  mount(repo, "/apps/wknd/components", join(wknd, "ui.apps/src/main/content/jcr_root/apps/wknd/components"));
  mount(repo, "/conf/wknd", join(wknd, "ui.content/src/main/content/jcr_root/conf/wknd"));
  const pages = join(wknd, "ui.content.sample/src/main/content/jcr_root/content/wknd");
  if (existsSync(pages)) mount(repo, "/content/wknd", pages);
  return repo;
}
