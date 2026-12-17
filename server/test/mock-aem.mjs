// In-memory AEM 6.5 author mock: Sling GET/POST, WCMCommand, QueryBuilder, CSRF, Assets API, replication.
import http from "node:http";

const T = "nt:unstructured";
const tabs = (fields) => ({ "jcr:primaryType": T, "sling:resourceType": "cq/gui/components/authoring/dialog", content: { "jcr:primaryType": T, items: { "jcr:primaryType": T, tabs: { "jcr:primaryType": T, "sling:resourceType": "granite/ui/components/coral/foundation/tabs", items: { "jcr:primaryType": T, properties: { "jcr:primaryType": T, "jcr:title": "Properties", "sling:resourceType": "granite/ui/components/coral/foundation/container", items: { "jcr:primaryType": T, ...fields } } } } } } });
const F = (rt, props) => ({ "jcr:primaryType": T, "sling:resourceType": `granite/ui/components/coral/foundation/form/${rt}`, ...props });
const comp = (title, group, superType, extra = {}) => ({ "jcr:primaryType": "cq:Component", "jcr:title": title, componentGroup: group, ...(superType ? { "sling:resourceSuperType": superType } : {}), ...extra });

export function initialRepo() {
  return {
    apps: {
      "jcr:primaryType": "nt:folder",
      core: { "jcr:primaryType": "nt:folder", wcm: { "jcr:primaryType": "nt:folder", components: {
        "jcr:primaryType": "nt:folder",
        title: { "jcr:primaryType": "nt:folder", v2: { "jcr:primaryType": "nt:folder", title: { ...comp("Title", ".core-wcm"), _cq_dialog: tabs({
          title: F("textfield", { name: "./jcr:title", fieldLabel: "Title" }),
          type: F("select", { name: "./type", fieldLabel: "Type", items: { "jcr:primaryType": T, h1: { "jcr:primaryType": T, value: "h1", text: "H1" }, h2: { "jcr:primaryType": T, value: "h2", text: "H2" }, h3: { "jcr:primaryType": T, value: "h3", text: "H3" } } }),
          link: F("pathfield", { name: "./linkURL", fieldLabel: "Link" }),
        }) } } },
        text: { "jcr:primaryType": "nt:folder", v2: { "jcr:primaryType": "nt:folder", text: { ...comp("Text", ".core-wcm"), _cq_dialog: tabs({
          text: { "jcr:primaryType": T, "sling:resourceType": "cq/gui/components/authoring/dialog/richtext", name: "./text", required: true },
          rich: F("hidden", { name: "./textIsRich", value: "true" }),
        }) } } },
        image: { "jcr:primaryType": "nt:folder", v3: { "jcr:primaryType": "nt:folder", image: { ...comp("Image", ".core-wcm"), _cq_dialog: tabs({
          file: { "jcr:primaryType": T, "sling:resourceType": "cq/gui/components/authoring/dialog/fileupload", name: "./file", fileReferenceParameter: "./fileReference" },
          alt: F("textfield", { name: "./alt", fieldLabel: "Alt" }),
          isDecorative: F("checkbox", { name: "./isDecorative", value: "true", uncheckedValue: "false" }),
          altFromDam: F("checkbox", { name: "./altValueFromDAM", value: "true", uncheckedValue: "false", checked: true }),
          fromPage: F("checkbox", { name: "./imageFromPageImage", value: "true", uncheckedValue: "false" }),
        }) } } },
        container: { "jcr:primaryType": "nt:folder", v1: { "jcr:primaryType": "nt:folder", container: { ...comp("Container", ".core-wcm", null, { "cq:isContainer": true }), _cq_dialog: tabs({
          layout: F("select", { name: "./layout", items: { "jcr:primaryType": T, s: { "jcr:primaryType": T, value: "simple" }, g: { "jcr:primaryType": T, value: "responsiveGrid" } } }),
          id: F("textfield", { name: "./id" }),
        }) } } },
        accordion: { "jcr:primaryType": "nt:folder", v1: { "jcr:primaryType": "nt:folder", accordion: { ...comp("Accordion", ".core-wcm", null, { "cq:isContainer": true }), _cq_dialog: tabs({
          single: F("checkbox", { name: "./singleExpansion", value: "true", uncheckedValue: "false" }),
        }) } } },
      } } },
      tg: { "jcr:primaryType": "nt:folder", components: {
        "jcr:primaryType": "nt:folder",
        title: comp("Title", "TG Content", "core/wcm/components/title/v2/title"),
        text: comp("Text", "TG Content", "core/wcm/components/text/v2/text"),
        image: comp("Image", "TG Content", "core/wcm/components/image/v3/image"),
        container: comp("Container", "TG Content", "core/wcm/components/container/v1/container"),
        accordion: comp("Accordion", "TG Content", "core/wcm/components/accordion/v1/accordion"),
        linklist: { ...comp("Link list", "TG Content"), _cq_dialog: tabs({
          items: { "jcr:primaryType": T, "sling:resourceType": "granite/ui/components/coral/foundation/form/multifield", composite: true, fieldLabel: "Links",
            field: { "jcr:primaryType": T, "sling:resourceType": "granite/ui/components/coral/foundation/container", name: "./items", items: { "jcr:primaryType": T,
              url: F("pathfield", { name: "./linkURL", required: true }), text: F("textfield", { name: "./text" }) } } },
        }) },
        page: comp("Page", ".hidden"),
      } },
    },
    conf: { "jcr:primaryType": "sling:Folder", tg: { "jcr:primaryType": "sling:Folder", settings: { "jcr:primaryType": "sling:Folder", wcm: { "jcr:primaryType": "cq:Page",
      templates: { "jcr:primaryType": "cq:Page", "content-page": { "jcr:primaryType": "cq:Template",
        "jcr:content": { "jcr:primaryType": T, "jcr:title": "Content Page", status: "enabled" },
        structure: { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": T, "sling:resourceType": "tg/components/page",
          root: { "jcr:primaryType": T, "sling:resourceType": "tg/components/container", layout: "responsiveGrid",
            container: { "jcr:primaryType": T, "sling:resourceType": "tg/components/container", layout: "responsiveGrid", editable: true } } } },
        policies: { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": T,
          root: { "jcr:primaryType": T, "cq:policy": "tg/components/container/policy_root",
            container: { "jcr:primaryType": T, "cq:policy": "tg/components/container/policy_main",
              tg: { "jcr:primaryType": T, components: { "jcr:primaryType": T,
                title: { "jcr:primaryType": T, "cq:policy": "tg/components/title/policy_title" },
                container: { "jcr:primaryType": T, "cq:policy": "tg/components/container/policy_nested" },
                accordion: { "jcr:primaryType": T, "cq:policy": "tg/components/accordion/policy_acc" } } } } } } },
      } },
      policies: { "jcr:primaryType": T, tg: { "jcr:primaryType": T, components: { "jcr:primaryType": T,
        container: { "jcr:primaryType": T,
          policy_root: { "jcr:primaryType": T, "jcr:title": "Root", components: [] },
          policy_main: { "jcr:primaryType": T, "jcr:title": "Main", components: ["group:TG Content"] },
          policy_nested: { "jcr:primaryType": T, "jcr:title": "Nested", components: ["/apps/tg/components/title", "/apps/tg/components/text", "/apps/tg/components/image", "/apps/tg/components/linklist"] } },
        accordion: { "jcr:primaryType": T, policy_acc: { "jcr:primaryType": T, components: ["/apps/tg/components/container"] } },
        title: { "jcr:primaryType": T, policy_title: { "jcr:primaryType": T, "jcr:title": "Title",
          "cq:styleDefaultClasses": "heading heading-base",
          "cq:styleGroups": { "jcr:primaryType": T, item0: { "jcr:primaryType": T, "cq:styleGroupLabel": "Size", "cq:styleGroupMultiple": false,
            "cq:styles": { "jcr:primaryType": T, item0: { "jcr:primaryType": T, "cq:styleId": "1001", "cq:styleLabel": "Display", "cq:styleClasses": "cmp-title--display" },
              item1: { "jcr:primaryType": T, "cq:styleId": "1002", "cq:styleLabel": "Small", "cq:styleClasses": "cmp-title--small" } } },
            item1: { "jcr:primaryType": T, "cq:styleGroupLabel": "Color", "cq:styleGroupMultiple": false,
              "cq:styles": { "jcr:primaryType": T, item0: { "jcr:primaryType": T, "cq:styleId": "2001", "cq:styleLabel": "Brand", "cq:styleClasses": "cmp-title--brand" } } } } } } } } },
    } } } },
    content: { "jcr:primaryType": "sling:Folder",
      tg: { "jcr:primaryType": "cq:Page", us: { "jcr:primaryType": "cq:Page", en: { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": "cq:PageContent", "jcr:title": "English" } } } },
      other: { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": "cq:PageContent" } },
      dam: { "jcr:primaryType": "sling:Folder", tg: { "jcr:primaryType": "sling:Folder", "hero.jpg": { "jcr:primaryType": "dam:Asset", "jcr:content": { "jcr:primaryType": "dam:AssetContent", metadata: { "jcr:primaryType": T, "dc:format": "image/jpeg", "prism:expirationDate": "Thu Dec 31 2026 00:00:00 GMT+0000", "tiff:ImageWidth": 1600, "tiff:ImageLength": 900 } } } } },
      experience: { "jcr:primaryType": "sling:Folder", tg: { "jcr:primaryType": "cq:Page", footer: { "jcr:primaryType": "cq:Page", master: { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": "cq:PageContent", root: { "jcr:primaryType": T, "sling:resourceType": "tg/components/container", t: { "jcr:primaryType": T, "sling:resourceType": "tg/components/text", text: "<p>Footer</p>" } } } } } } },
      legacy: { "jcr:primaryType": "cq:Page", old: { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": "cq:PageContent", "jcr:title": "Old", par: { "jcr:primaryType": T, "sling:resourceType": "foundation/components/parsys",
        t: { "jcr:primaryType": T, "sling:resourceType": "foundation/components/text", text: "<p>Hi</p>" },
        form: { "jcr:primaryType": T, "sling:resourceType": "tg/legacy/quoteform", serviceUrl: "/bin/quote", fields: { "jcr:primaryType": T, f0: { "jcr:primaryType": T, name: "tripCost" } } },
        xf: { "jcr:primaryType": T, "sling:resourceType": "cq/experience-fragments/editor/components/experiencefragment", fragmentVariationPath: "/content/experience/tg/footer/master" } } } } },
    },
  };
}

const isNode = (v) => v && typeof v === "object" && !Array.isArray(v);

/**
 * @param repo        initial content (defaults to the small hand-written site)
 * @param maxResults  Sling GET servlet "json.maximumresults" (AEM default 200): deeper reads that
 *                    touch more nodes answer 300 with the depths that are allowed
 */
/**
 * @param mappingServlet  AEM renders policy mapping nodes (wcm/core/components/policies/mapping)
 *                    as JSON with the referenced policy's properties in place of cq:policy, as seen on
 *                    a real 6.5 author. JCR queries still see the raw cq:policy property.
 */
export function startMockAem({ user = "agent", password = "pw", repo = initialRepo(), maxResults = 200, mappingServlet = true } = {}) {
  const token = "csrf-" + Math.random().toString(36).slice(2);
  const log = [];
  let clock = 0;
  const stamp = () => new Date(Date.UTC(2026, 11, 9, 0, 0, clock++)).toISOString();

  const mangled = (seg) => {
    const m = seg.match(/^_([a-z]+)_(.+)$/);
    return m ? `${m[1]}:${m[2]}` : seg;
  };
  const getRaw = (path) => {
    if (path === "/" || path === "") return repo;
    let n = repo;
    for (const seg of path.split("/").filter(Boolean)) {
      if (!isNode(n)) return undefined;
      const next = isNode(n[seg]) ? n[seg] : n[mangled(seg)];
      if (!isNode(next)) return undefined;
      n = next;
    }
    return n;
  };
  const get = (path) => {
    // Sling Resource Merger search-path view
    if (path.startsWith("/mnt/overlay/")) return getRaw("/apps/" + path.slice(13)) ?? getRaw("/libs/" + path.slice(13));
    return getRaw(path);
  };
  const parentOf = (path) => [path.slice(0, path.lastIndexOf("/")) || "/", path.slice(path.lastIndexOf("/") + 1)];
  const ensure = (path) => {
    let n = repo;
    for (const seg of path.split("/").filter(Boolean)) {
      if (!isNode(n[seg])) n[seg] = { "jcr:primaryType": T };
      n = n[seg];
    }
    return n;
  };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const rawProps = (n) => Object.fromEntries(Object.entries(n).filter(([, v]) => !isNode(v)));
  const isMapping = (n) => /^wcm\/core\/components\/policies\/mappings?$/.test(String(n["sling:resourceType"] ?? ""));
  let renderPath = "";
  const props = (n) => {
    if (!mappingServlet || !isMapping(n) || typeof n["cq:policy"] !== "string") return rawProps(n);
    const conf = renderPath.match(/^\/conf\/[^/]+/)?.[0];
    const policy = conf && (getRaw(`${conf}/settings/wcm/policies/${n["cq:policy"]}`) ?? getRaw(`/conf/global/settings/wcm/policies/${n["cq:policy"]}`));
    if (!policy) return rawProps(n);
    const { "cq:policy": _p, ...rest } = rawProps(n);
    return { ...rest, ...rawProps(policy) };
  };
  /**
   * Mirrors org.apache.sling.servlets.get ResourceTraversor: breadth-first, counts every child,
   * and stops with the deepest fully-served level once the count passes maxResults. Depth 1 is
   * always served (SLING-2320).
   */
  const traverse = (root, maxLevels) => {
    let count = 0;
    const out = props(root);
    let current = [];
    let next = [];
    const collectChildren = (res, json, level) => {
      if (maxLevels === -1 || level < maxLevels) {
        for (const [k, v] of Object.entries(res)) {
          if (!isNode(v)) continue;
          count++;
          if (count > maxResults && maxLevels !== 1) return level;
          const cj = props(v);
          json[k] = cj;
          next.push([v, cj]);
        }
      }
      return -1;
    };
    let level = 0;
    let r = collectChildren(root, out, 0);
    if (r !== -1) return { allowed: r };
    while (current.length || next.length) {
      if (!current.length) {
        level++;
        current = next;
        next = [];
      }
      const [res, json] = current.shift();
      r = collectChildren(res, json, level);
      if (r !== -1) return { allowed: r };
    }
    return { json: out };
  };
  const touch = (n) => {
    n["jcr:lastModified"] = stamp();
  };

  const faults = {};
  const versions = {};
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const path = decodeURIComponent(url.pathname);
    const send = (status, body, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const auth = req.headers.authorization;
    // Any login-token cookie is a session of the same user, as after signing in again.
    const session = /(?:^|;\s*)login-token=\S+/.test(req.headers.cookie ?? "");
    if (!session && auth !== "Basic " + Buffer.from(`${user}:${password}`).toString("base64")) return send(401, "unauthorized", "text/plain");

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    log.push({ method: req.method, path, search: url.search, body: req.method === "GET" ? undefined : raw.toString() });

    if (faults.unavailable === path) {
      delete faults.unavailable;
      return send(503, "temporarily unavailable", "text/plain");
    }
    if (req.method === "GET") {
      if (faults.beforeGet) await faults.beforeGet(path);
      if (path === "/libs/granite/csrf/token.json") return send(200, { token });
      if (path === "/libs/granite/security/currentuser.json") return send(200, { authorizableId: user, home: "/home/users/a/" + user });
      if (path === "/bin/querybuilder.json") return send(200, query(url.searchParams));
      if (path.startsWith("/mnt/override")) return send(404, "nope", "text/html");
      if (path.endsWith(".html")) {
        const p = path.replace(/\.html$/, "");
        const n = get(p);
        if (!n) return send(404, "<html><title>404</title></html>", "text/html");
        if (n.testHtml) return send(200, n.testHtml, "text/html");
        return send(200, `<html><head><title>${n["jcr:content"]?.["jcr:title"] ?? ""}</title></head><body>${JSON.stringify(n).length}</body></html>`, "text/html");
      }
      if (path === faults.failedPath) {
        delete faults.failedPath;
        return send(500, "readback failed");
      }
      if (path.endsWith(".json")) {
        const p = path.slice(0, -5);
        let n = get(p);
        let depth = 0;
        if (!n) {
          const dot = p.lastIndexOf(".");
          const sel = p.slice(dot + 1);
          n = get(p.slice(0, dot));
          depth = sel === "infinity" ? 99 : Number(sel);
          if (!n || Number.isNaN(depth)) return send(404, "not found", "text/html");
        }
        renderPath = depth === 0 && getRaw(p) ? p : p.slice(0, p.lastIndexOf("."));
        const t = traverse(n, depth === 99 ? -1 : depth);
        if (t.json) return send(200, t.json);
        const base = path.replace(/\.(infinity|-?\d+)\.json$/, "").replace(/\.json$/, "");
        const alts = [];
        for (let l = t.allowed; l >= 0; l--) alts.push(`${base}.${l}.json`);
        return send(300, alts);
      }
      return send(404, "not found", "text/html");
    }

    if (req.method === "POST" || req.method === "PUT") {
      if (req.headers["csrf-token"] !== token) return send(403, "CSRF", "text/html");
      if (path.startsWith("/api/assets/")) {
        const dam = "/content/dam/" + path.slice("/api/assets/".length);
        const [pp, name] = parentOf(dam);
        if (req.headers["content-type"] === "application/json") {
          if (get(dam)) return send(409, "exists", "text/html");
          get(pp)[name] = { "jcr:primaryType": "sling:Folder" };
          return send(201, {});
        }
        if (req.method === "POST" && get(dam)) return send(409, "exists", "text/html");
        const parent = get(pp);
        if (!parent) return send(404, "no folder", "text/html");
        parent[name] = { "jcr:primaryType": "dam:Asset", "jcr:content": { "jcr:primaryType": "dam:AssetContent", metadata: { "jcr:primaryType": T, "dc:format": req.headers["content-type"], size: raw.length } } };
        return send(req.method === "PUT" ? 200 : 201, {});
      }
      const form = new URLSearchParams(raw.toString());
      if (faults.concurrentChild && form.has("./" + faults.concurrentChild + "/jcr:primaryType")) {
        get(path)[faults.concurrentChild] = { "jcr:primaryType": T, "sling:resourceType": "tg/components/title", "jcr:title": "Other author" };
        return send(409, "Another author created the node", "text/plain");
      }
      // A request that carries this marker fails as a whole, like a JCR constraint violation would.
      if (raw.includes("__FAIL__")) return send(500, "<div id=Status>500</div><div id=Message>javax.jcr.nodetype.ConstraintViolationException</div>", "text/html");
      if (path === "/bin/wcmcommand" && form.get("cmd") === "createVersion") {
        if (faults.noVersions || !get(form.get("path"))) return send(500, "<div id=Status>500</div><div id=Message>Cannot create version</div>", "text/html");
        (versions[form.get("path")] ??= []).push(form.get("label"));
        return send(200, "<div id=Status>200</div>", "text/html");
      }
      if (path === "/bin/wcmcommand") {
        const parent = get(form.get("parentPath"));
        const tpl = get(form.get("template"));
        if (!parent || !tpl) return send(500, "<div id=Status>500</div><div id=Message>bad parent/template</div>", "text/html");
        // Editable templates supply structure and initial content. Static ones (the Experience Fragment itself) carry jcr:content.
        const jc = clone(tpl.structure ? tpl.structure["jcr:content"] : tpl["jcr:content"] ?? {});
        const strip = (n) => { delete n.editable; for (const v of Object.values(n)) if (isNode(v)) strip(v); };
        strip(jc);
        for (const k of Object.keys(jc)) if (/^cq:last/.test(k)) delete jc[k];
        const initial = tpl.initial?.["jcr:content"] ?? {};
        for (const [k, v] of Object.entries(initial)) if (!isNode(v) && !k.startsWith("jcr:") && !/^cq:last/.test(k)) jc[k] = clone(v);
        Object.assign(jc, { "jcr:primaryType": "cq:PageContent", "jcr:title": form.get("title"), "cq:template": form.get("template"),
          "sling:resourceType": tpl.structure ? "tg/components/page" : jc["sling:resourceType"] });
        parent[form.get("label")] = { "jcr:primaryType": "cq:Page", "jcr:content": jc };
        return send(200, "<div id=Status>200</div><div id=Message>Page created</div>", "text/html");
      }
      // AEM's "Export to Adobe Target". It refuses a fragment that inherits no Target cloud configuration.
      if (path === "/libs/cq/experience-fragments/content/commons/targetexporter.html") {
        const page = form.get("path");
        const jc = get(page + "/jcr:content");
        if (!jc) return send(404, "no such fragment", "text/plain");
        let configured = false;
        for (let at = page; at.length > 1; at = at.slice(0, at.lastIndexOf("/"))) {
          const node = get(at);
          if (/testandtarget/.test(JSON.stringify([node?.["cq:cloudserviceconfigs"], node?.["jcr:content"]?.["cq:cloudserviceconfigs"]]))) configured = true;
        }
        if (!configured) return send(500, "<div id=Status>500</div><div id=Message>No Adobe Target configuration applies to this fragment</div>", "text/html");
        // Real AEM records the export on the variation. The property name here is the mock's own.
        if (form.get("action") === "delete") delete jc["mock:exportedToTarget"]; else jc["mock:exportedToTarget"] = stamp();
        return send(200, { success: true, action: form.get("action"), path: page });
      }
      if (path === "/bin/replicate.json") return send(200, { ok: true });

      const op = form.get(":operation");
      if (op === "import") {
        const parent = get(path);
        if (!parent) return send(404, "no parent", "text/html");
        const name = form.get(":name");
        if (parent[name] && form.get(":replace") !== "true") return send(500, "<div id=Status>500</div><div id=Message>Node exists</div>", "text/html");
        const content = JSON.parse(form.get(":content"));
        const stampAll = (n) => { n["jcr:created"] = stamp(); for (const v of Object.values(n)) if (isNode(v)) stampAll(v); };
        stampAll(content);
        parent[name] = content;
        touch(parent);
        return send(201, { changes: [] });
      }
      if (op === "move") {
        const [pp, name] = parentOf(path);
        const [dp, dname] = parentOf(form.get(":dest"));
        const from = get(pp), to = get(dp);
        if (!from?.[name] || !to) return send(404, "missing", "text/html");
        if (to[dname]) return send(412, "<div id=Status>412</div><div id=Message>Destination exists</div>", "text/html");
        to[dname] = from[name];
        delete from[name];
        touch(from); touch(to);
        return send(201, {});
      }
      if (op === "delete") {
        const [pp, name] = parentOf(path);
        const parent = get(pp);
        if (!parent?.[name]) return send(404, "missing", "text/html");
        delete parent[name];
        touch(parent);
        return send(200, {});
      }
      if (form.has(":order")) {
        const [pp, name] = parentOf(path);
        const parent = get(pp);
        if (faults.ignoreOrder) return send(200, {});
        if (faults.failReadback) faults.failedPath = pp + ".1.json";
        const pos = form.get(":order");
        const props = Object.entries(parent).filter(([, v]) => !isNode(v));
        let kids = Object.entries(parent).filter(([, v]) => isNode(v));
        const me = kids.find(([k]) => k === name);
        kids = kids.filter(([k]) => k !== name);
        if (pos === "first") kids.unshift(me);
        else if (pos === "last") kids.push(me);
        else {
          const [where, ref] = pos.split(" ");
          const i = kids.findIndex(([k]) => k === ref);
          kids.splice(where === "before" ? i : i + 1, 0, me);
        }
        for (const k of Object.keys(parent)) delete parent[k];
        Object.assign(parent, Object.fromEntries([...props, ...kids]));
        touch(parent);
        return send(200, {});
      }
      // plain property write: deletes first, then values with type hints
      const node = get(path) ?? ensure(path);
      const keys = [...new Set([...form.keys()])].filter((k) => !k.startsWith(":") && k !== "_charset_");
      const rel = (k) => k.replace(/^\.\//, "");
      for (const k of keys.filter((k) => k.endsWith("@Delete"))) {
        const p = rel(k.slice(0, -7));
        const [pp, name] = p.includes("/") ? [p.slice(0, p.lastIndexOf("/")), p.slice(p.lastIndexOf("/") + 1)] : ["", p];
        const target = pp ? get(`${path}/${pp}`) : node;
        if (target) delete target[name];
      }
      for (const k of keys.filter((k) => !k.includes("@"))) {
        const p = rel(k);
        const hint = form.get(`${k}@TypeHint`);
        let vals = form.getAll(k);
        let v = hint === "String[]" ? vals : vals.length > 1 ? vals : vals[0];
        if (hint === "Boolean") v = v === "true";
        if (hint === "Long" || hint === "Double") v = Number(v);
        if (hint === "Date") {
          // Sling's JSON renders dates like "Sat Dec 12 2026 10:00:00 GMT+0000", without milliseconds.
          const [day, date, month, year, time] = new Date(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toUTCString().replace(",", "").split(" ");
          v = `${day} ${month} ${date} ${year} ${time} GMT+0000`;
        }
        const [pp, name] = p.includes("/") ? [p.slice(0, p.lastIndexOf("/")), p.slice(p.lastIndexOf("/") + 1)] : ["", p];
        const target = pp ? ensure(`${path}/${pp}`) : node;
        target[name] = v;
      }
      touch(node);
      return send(200, { changes: [] });
    }
    send(405, "method", "text/plain");
  });

  function query(params) {
    const root = params.get("path") ?? "/";
    const type = params.get("type");
    const prop = params.get("property");
    const val = params.get("property.value");
    const limit = Number(params.get("p.limit") ?? 10);
    const selected = (params.get("p.properties") ?? "").split(" ").filter(Boolean);
    const hits = [];
    const walk = (n, p) => {
      if (type && n["jcr:primaryType"] === type || !type) {
        const exists = params.get("property.operation") === "exists";
        if (!prop || (exists ? getProp(n, prop) !== undefined && !isNode(getProp(n, prop)) : String(getProp(n, prop)) === val)) {
          if (p !== root || !type) {
            const h = { path: p, "jcr:path": p };
            for (const s of selected) {
              if (s === "jcr:path") continue;
              const v = getProp(n, s);
              if (v === undefined) continue;
              const segs = s.split("/");
              let o = h;
              for (const seg of segs.slice(0, -1)) o = o[seg] ??= {};
              o[segs[segs.length - 1]] = v;
            }
            if (type || prop) hits.push(h);
          }
        }
      }
      for (const [k, v] of Object.entries(n)) if (isNode(v)) walk(v, `${p}/${k}`);
    };
    const getProp = (n, rel) => rel.split("/").reduce((x, k) => x?.[k], n);
    const start = get(root);
    if (start) walk(start, root);
    const sliced = limit < 0 ? hits : hits.slice(0, limit);
    return { success: true, results: sliced.length, total: hits.length, hits: sliced };
  }

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, repo, get, log, faults, versions, close: () => server.close() });
    });
  });
}
