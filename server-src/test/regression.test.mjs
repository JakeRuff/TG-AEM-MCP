// Regression tests for the defects found in the v0.2 review. They run the server against the real
// WKND templates and policies and the real Core Component dialogs (test/fixtures), served by a mock
// that follows Sling's limits on deep JSON reads.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";
import { wkndSite, PAGE, MAIN, BIG_PAGE, LANDING, ASSET } from "./wknd-site.mjs";
import { AemClient } from "../dist/aem.js";
import { Visual } from "../dist/visual.js";

let aem, client;
const TASK = "regression";
const DIST = process.env.AEM_MCP_SERVER ?? new URL("../dist/index.js", import.meta.url).pathname;
const kids = (n) => Object.keys(n ?? {}).filter((k) => n[k] && typeof n[k] === "object" && !Array.isArray(n[k]));

async function connect(env = {}) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [DIST],
      env: { ...process.env, AEM_URL: aem.url, AEM_USER: "agent", AEM_PASSWORD: "pw", AEM_ALLOWED_ROOTS: "/content/wknd,/content/dam/wknd-shared", AEM_TASK_DIR: mkdtempSync(join(tmpdir(), "aem-mcp-")), ...env },
      stderr: "ignore",
    })
  );
  return c;
}
async function callOn(c, name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) return { error: text };
  return JSON.parse(text);
}
const call = (name, args) => callOn(client, name, args);
const dry = (parent, components, extra = {}) => call("aem_build", { page: PAGE, parent, components, full: true, ...extra });
const write = (parent, components, extra = {}) => call("aem_build", { page: PAGE, parent, components, dryRun: false, task: TASK, ...extra });

before(async () => {
  aem = await startMockAem({ repo: wkndSite() });
  client = await connect();
});
after(async () => {
  await client?.close();
  aem?.close();
});

test("parallel calls for the same component both get an answer", async () => {
  const cold = await connect(); // empty caches
  const [a, b, c] = await Promise.all([
    callOn(cold, "aem_get_component", { resourceType: "wknd/components/title", includeExample: false }),
    callOn(cold, "aem_get_component", { resourceType: "wknd/components/title", includeExample: false }),
    callOn(cold, "aem_inventory", { page: PAGE, includeFields: true }),
  ]);
  await cold.close();
  assert.equal(a.error, undefined);
  assert.equal(b.error, undefined);
  assert.equal(c.components["wknd/components/title"].error, undefined);
});

test("a page too large for one Sling read is still read completely", async () => {
  // the mock answers 300 for this page, like AEM's default json.maximumresults=200
  const res = await fetch(`${aem.url}${BIG_PAGE}/jcr:content.infinity.json`, { headers: { Authorization: "Basic " + Buffer.from("agent:pw").toString("base64") } });
  assert.equal(res.status, 300);
  const map = await call("aem_map_page", { path: BIG_PAGE });
  const teasers = map.components.filter((c) => c.resourceType === "wknd/components/teaser");
  assert.equal(teasers.length, 150);
  assert.ok(teasers.every((t) => t.props.actions.item1.text === "Two"));
  const inv = await call("aem_inventory", { page: BIG_PAGE, includeFields: false, includeStyles: false });
  assert.equal(inv.containers.find((c) => c.rel === "root/container/container").children.length, 150);
});

test("policy and field lookups and a single edit skip unrelated large page content", async () => {
  const page = BIG_PAGE;
  const component = "wknd/components/title";
  const container = "root/container/container";
  const start = aem.log.length;
  const policies = await call("aem_policy_groups", { page, component });
  const title = await call("aem_get_component", { page, resourceType: component, container, fields: ["type"] });
  assert.ok(title.policy.policy);
  assert.equal(title.policy.policy, policies.containers.find(c => c.container === container).policy);
  const layout = await call("aem_get_component", { page, resourceType: "wknd/components/container", container });
  assert.ok(layout.policy.allowedChildren.resourceTypes.includes(component));
  const path = page + "/jcr:content/" + container + "/teaser_2";
  const update = await call("aem_update", { page, changes: [
    { path, set: { "jcr:title": { expected: "Teaser 2", value: "Reviewed title" } } },
  ] });
  assert.ok(update.previewId, JSON.stringify(update));
  const reads = aem.log.slice(start).map(r => r.path).filter(p => p.startsWith(page + "/"));
  assert.equal(reads.length, 5, "one context per tool and one component read");
  assert.ok(!reads.some(p => p.endsWith("/jcr:content.infinity.json")));
});

test("Title: heading levels are checked against the real dialog's options", async () => {
  const bad = await dry("root/container/container", [{ type: "title", title: "Hello", level: "h9" }]);
  assert.match(bad.errors.join("\n"), /"h9" is not an option of type \(h1, h2, h3, h4, h5, h6; the policy may allow fewer\)/);
  const good = await dry("root/container/container", [{ type: "title", title: "Hello", level: "h2" }]);
  assert.equal(good.valid, true, good.errors.join("\n"));
});

test("Text: stores what the rich text editor stores", async () => {
  const r = await dry("root/container/container", [{ type: "text", text: "<p>Body <b>copy</b></p>" }]);
  assert.equal(r.valid, true, r.errors.join("\n"));
  assert.equal(r.tree[0].tree.textIsRich, "true"); // every authored Text, Teaser and Download in WKND has this
});

test("Image: decorative images need no alt; other images do", async () => {
  const decorative = await dry("root/container/container", [{ type: "image", image: ASSET, isDecorative: true }]);
  assert.equal(decorative.valid, true, decorative.errors.join("\n"));
  assert.equal(decorative.tree[0].tree.imageFromPageImage, "false"); // as the dialog's checkbox stores it
  const missing = await dry("root/container/container", [{ type: "image", image: ASSET }]);
  assert.match(missing.errors.join("\n"), /needs "alt" text/);
  const withAlt = await dry("root/container/container", [{ type: "image", image: ASSET, alt: "A beach" }]);
  assert.equal(withAlt.valid, true, withAlt.errors.join("\n"));
  assert.equal(withAlt.tree[0].tree.altValueFromDAM, "false");
});

test("Embed: a field the dialog only requires in another mode does not block the plan", async () => {
  const r = await dry("root/container/container", [{ type: "embed", fields: { type: "url", url: "https://www.youtube.com/watch?v=abc" } }]);
  assert.equal(r.valid, true, r.errors.join("\n"));
  assert.match(r.warnings.join("\n"), /html is required when the dialog shows it/);
});

test("Teaser: calls to action are authored as multifield rows", async () => {
  const r = await dry("root/container/container", [{ type: "teaser", title: "T", actions: [{ link: "/content/wknd/us/en/magazine/western-australia", text: "Read" }] }]);
  assert.equal(r.valid, true, r.errors.join("\n"));
  assert.deepEqual(r.tree[0].tree.actions.item0, { "jcr:primaryType": "nt:unstructured", link: "/content/wknd/us/en/magazine/western-australia", text: "Read" });
  const incomplete = await dry("root/container/container", [{ type: "teaser", title: "T", actions: [{ text: "Read" }] }]);
  assert.match(incomplete.errors.join("\n"), /actions\[0\]\.link is required/);
});

test("Teaser: image fields come from the Image dialog the Teaser includes", async () => {
  const inv = await call("aem_get_component", { resourceType: "wknd/components/teaser", includeExample: false });
  const props = inv.fields.map((f) => f.property);
  for (const p of ["fileReference", "alt", "isDecorative", "jcr:title", "actions"]) assert.ok(props.includes(p), `${p} missing from ${props.join(", ")}`);
  const r = await dry("root/container/container", [{ type: "teaser", title: "T", image: ASSET, alt: "A beach", description: "<p>Fresh <b>tracks</b></p>" }]);
  assert.equal(r.valid, true, r.errors.join("\n"));
  const t = r.tree[0].tree;
  assert.deepEqual([t.fileReference, t.alt, t["jcr:description"], t.textIsRich], [ASSET, "A beach", "<p>Fresh <b>tracks</b></p>", "true"]);
});

test("page pickers are checked like links", async () => {
  const r = await dry("root/container/container", [{ type: "list", listFrom: "static", pages: ["/content/wknd/us/en/nope"] }]);
  assert.match(r.errors.join("\n"), /Internal link target not found: \/content\/wknd\/us\/en\/nope/);
});

test("required fields: unconditional ones block, null leaves one empty on purpose", async () => {
  const r = await dry("root/container/container", [{ type: "promo" }]);
  assert.match(r.errors.join("\n"), /required field heading is missing/);
  const ack = await dry("root/container/container", [{ type: "promo", heading: null }]);
  assert.equal(ack.valid, true, ack.errors.join("\n"));
  assert.match(ack.warnings.join("\n"), /heading left empty on purpose/);
});

test("policy mappings are found although AEM's JSON shows the policy in their place", async () => {
  // like the real author: the mapping node's JSON carries the policy's title, not cq:policy
  const auth = { Authorization: "Basic " + Buffer.from("agent:pw").toString("base64") };
  const res = await fetch(`${aem.url}/conf/wknd/settings/wcm/templates/article-page-template/policies/jcr:content/root/container/container.0.json`, { headers: auth });
  const json = await res.json();
  assert.equal(json["cq:policy"], undefined);
  assert.ok(json["jcr:title"]);
  const inv = await call("aem_inventory", { page: PAGE, includeFields: false });
  const main = inv.containers.find((c) => c.rel === "root/container/container");
  assert.ok(inv.allowedSets[main.allowedSet].includes("wknd/components/text"), JSON.stringify(main));
});

test("styles come from the policy of the container the component goes into", async () => {
  // The article template maps Text to "Kitchen Sink" in the main container, and to a policy that
  // no longer exists one level up.
  const main = await dry("root/container/container", [{ type: "text", text: "<p>q</p>", styles: ["Quote Block"] }]);
  assert.equal(main.valid, true, main.errors.join("\n"));
  assert.deepEqual(main.tree[0].tree["cq:styleIds"], ["1570746601923"]);
  const outer = await dry("root/container", [{ type: "text", text: "<p>q</p>", styles: ["Quote Block"] }]);
  assert.match(outer.errors.join("\n"), /maps no policy for wknd\/components\/text here/);
  // two groups each have a "Default": the label alone is not enough
  const ambiguous = await dry("root/container/container", [{ type: "text", text: "<p>q</p>", styles: ["Default"] }]);
  assert.match(ambiguous.errors.join("\n"), /ambiguous: "Styles \/ Default", "Paragraph Size \/ Default"/);
  // a component nested in an authored container uses the nearest template container's mapping
  const nested = await call("aem_build", { page: LANDING, full: true, parent: "root/container", components: [{ type: "container", children: [{ type: "text", text: "<p>q</p>", styles: ["Paragraph Size / Large"] }] }] });
  assert.equal(nested.valid, true, nested.errors.join("\n"));
  assert.deepEqual(nested.tree[0].tree.text["cq:styleIds"], ["1571085385905"]);
  // Unmapped nested containers inherit the nearest child list, even in a new plan.
  const unmapped = await dry("root/container/container", [{ type: "container", children: [{ type: "title", title: "x" }] }]);
  assert.equal(unmapped.valid, true, unmapped.errors.join("\n"));
  assert.doesNotMatch(unmapped.warnings.join("\n"), /no policy mapping resolved/);
  const forbidden = await dry("root/container/container", [{ type: "container", children: [{ type: "wknd/components/page" }] }]);
  assert.match(forbidden.errors.join(" "), /not allowed in this container/);

  const inv = await call("aem_inventory", { page: PAGE, includeFields: true, includeStyles: true });
  const mainC = inv.containers.find((c) => c.rel === "root/container/container");
  const textPolicy = inv.stylePolicies[mainC.stylePolicy["wknd/components/text"]];
  assert.match(textPolicy.path, /text\/policy_1570746487640$/);
  assert.deepEqual(textPolicy.styles.map((g) => g.group), ["Styles", "Paragraph Size"]);
  assert.equal(inv.containers.find((c) => c.rel === "root/container").stylePolicy?.["wknd/components/text"], undefined);
  // the title policy's own settings are visible, e.g. which heading levels it allows
  assert.deepEqual(inv.stylePolicies[mainC.stylePolicy["wknd/components/title"]].settings.allowedTypes, ["h1", "h2", "h3", "h4", "h5", "h6"]);
  const titleFields = inv.components["wknd/components/title"].fields;
  assert.ok(titleFields.includes("type:select[h1|h2|h3|h4|h5|h6]~"), titleFields.join(" "));
});

test("accordion, tabs and carousel items follow the panel's own policy", async () => {
  const build = (components) => call("aem_build", { page: LANDING, full: true, parent: "root/container", components });
  // WKND's carousel policy allows teasers and images as slides, not Containers
  const carousel = await build([{ type: "carousel", children: [{ type: "teaser", title: "Slide", panelTitle: "One" }, { type: "image", image: ASSET, alt: "x", panelTitle: "Two" }] }]);
  assert.equal(carousel.valid, true, carousel.errors.join("\n"));
  assert.equal(carousel.tree[0].tree.teaser["cq:panelTitle"], "One");
  const wrong = await build([{ type: "carousel", children: [{ type: "title", title: "No", panelTitle: "One" }] }]);
  assert.match(wrong.errors.join("\n"), /no allowed component matches "title" \(allowed: wknd\/components\/experiencefragment, wknd\/components\/image, wknd\/components\/teaser\)/);
  const untitled = await build([{ type: "accordion", children: [{ type: "text", text: "<p>a</p>" }] }]);
  assert.match(untitled.errors.join("\n"), /panel items need panelTitle/);
  // no policy mapped for accordions in the article template: only Containers, by full resource type
  const unmapped = await dry("root/container/container", [{ type: "accordion", children: [{ type: "text", text: "<p>a</p>", panelTitle: "A" }] }]);
  assert.match(unmapped.errors.join("\n"), /maps no allowed components for this accordion, tabs or carousel/);
});

test("a dialog field on a child node is stored on that child node", async () => {
  const r = await write("root/container/container", [{ type: "promo", name: "promo", heading: "Hi", fields: { "image/fileReference": ASSET } }]);
  assert.equal(r.written, true, r.error);
  assert.deepEqual(r.readback, { ok: true, mismatches: [] });
  const image = aem.get(`${MAIN}/promo/image`);
  assert.equal(image.fileReference, ASSET);
  assert.equal(image["sling:resourceType"], "wknd/components/image"); // the dialog's hidden input
  const upd = await call("aem_update", { page: PAGE, dryRun: false, task: TASK, changes: [{ path: `${MAIN}/promo`, set: { "image/fileReference": { expected: ASSET, value: null } } }] });
  assert.equal(upd.results[0].action, "updated", JSON.stringify(upd));
  assert.equal(aem.get(`${MAIN}/promo/image`).fileReference, undefined);
});

test("a build is one request: everything is stored or nothing is", async () => {
  const before = kids(aem.get(MAIN)).length;
  const failed = await write("root/container/container", [
    { type: "title", name: "atomic_a", title: "A" },
    { type: "title", name: "atomic_b", title: "B" },
    { type: "title", name: "atomic_c", title: "__FAIL__" }, // the mock rejects the request that carries this
  ]);
  assert.equal(failed.written, false);
  assert.deepEqual(failed.created, []);
  assert.equal(kids(aem.get(MAIN)).length, before);

  const mark = aem.log.length;
  const target = `${LANDING}/jcr:content/root/container`;
  const ok = await call("aem_build", { page: LANDING, parent: "root/container", dryRun: false, task: TASK, components: [
    { type: "title", name: "atomic_a", title: "A" },
    { type: "container", name: "atomic_box", children: [{ type: "title", title: "B" }, { type: "text", text: "<p>C</p>" }] },
  ] });
  assert.equal(ok.readback?.ok, true, JSON.stringify(ok));
  const posts = aem.log.slice(mark).filter((l) => l.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, target);
  assert.deepEqual(kids(aem.get(`${target}/atomic_box`)), ["title", "text"]);
  assert.deepEqual(kids(aem.get(target)), ["atomic_a", "atomic_box"]);
});

test("an update keeps its record when a later component fails, and can clear values", async () => {
  await write("root/container/container", [{ type: "title", name: "upd_a", title: "A", styles: ["Underline"] }, { type: "title", name: "upd_b", title: "B" }]);
  const before = (await call("aem_receipts", { task: TASK })).length;
  const r = await call("aem_update", { page: PAGE, dryRun: false, task: TASK, changes: [
    { path: `${MAIN}/upd_a`, set: { "jcr:title": { expected: "A", value: "A2" } } },
    { path: `${MAIN}/upd_b`, set: { "jcr:title": { expected: "B", value: "__FAIL__" } } },
  ] });
  assert.deepEqual(r.results.map((x) => x.action), ["updated", "failed"]);
  assert.match(r.results[1].state, /unknown/);
  const receipts = await call("aem_receipts", { task: TASK });
  assert.equal(receipts.length, before + 1);
  const saved = JSON.parse(readFileSync(r.receipt.file, "utf8"));
  assert.deepEqual(saved.updates.map((u) => [u.path.split("/").pop(), !!u.error]), [["upd_a", false], ["upd_b", true]]);
  assert.equal(saved.readback.ok, false);

  const cleared = await call("aem_update", { page: PAGE, dryRun: false, task: TASK, changes: [{ path: `${MAIN}/upd_a`, styles: { expected: ["Underline"], value: [] } }] });
  assert.equal(cleared.results[0].readback, "ok", JSON.stringify(cleared));
  assert.equal(aem.get(`${MAIN}/upd_a`)["cq:styleIds"], undefined);
});

test("multifield rows are compared in order, whatever their node names", async () => {
  await write("root/container/container", [{ type: "teaser", name: "cta", title: "T", actions: [{ link: PAGE, text: "One" }, { link: PAGE, text: "Two" }] }]);
  // an author deleted and re-added a row in the dialog: the nodes are no longer item0, item1
  const actions = aem.get(`${MAIN}/cta/actions`);
  actions.item7 = actions.item1;
  delete actions.item1;
  const mark = aem.log.length;
  const r = await call("aem_update", { page: PAGE, dryRun: false, task: TASK, changes: [{ path: `${MAIN}/cta`, set: { actions: { expected: [{ link: PAGE, text: "One" }, { link: PAGE, text: "Two" }], value: [{ link: PAGE, text: "Only" }] } } }] });
  assert.equal(r.results[0].action, "updated", JSON.stringify(r));
  assert.deepEqual(kids(aem.get(`${MAIN}/cta/actions`)), ["item0"]);
  assert.equal(aem.log.slice(mark).filter((l) => l.method === "POST").length, 1);
});

test("ids must be unique on the page; template and position are checked before writing", async () => {
  await write("root/container/container", [{ type: "title", name: "with_id", title: "X", id: "hero-title" }]);
  const dup = await dry("root/container/container", [{ type: "title", title: "Y", id: "hero-title" }]);
  assert.match(dup.errors.join("\n"), /id "hero-title" is already used on this page/);
  const tpl = await dry("root/container/container", [{ type: "title", title: "Y" }], { template: "/conf/wknd/settings/wcm/templates/landing-page-template" });
  assert.match(tpl.errors.join("\n"), /the plan was written for \/conf\/wknd\/settings\/wcm\/templates\/landing-page-template/);
  const pos = await dry("root/container/container", [{ type: "title", title: "Y" }], { position: "before nothing_here" });
  assert.match(pos.errors.join("\n"), /"nothing_here", which is not a child/);
});

test("updates check HTML IDs across the page and pending edits, including at apply", async () => {
  await write("root/container/container", [
    { type: "title", name: "id_a", title: "A", id: "purchase-title" },
    { type: "title", name: "id_b", title: "B" },
    { type: "title", name: "id_c", title: "C" },
  ]);
  const a = MAIN + "/id_a", b = MAIN + "/id_b";
  const edit = (path, expected, value) => ({ path, set: { id: { expected, value } } });
  const update = (changes, dryRun = true) => call("aem_update", { page: PAGE, task: TASK, changes, dryRun });
  const start = aem.log.length;
  const invalid = await update([edit(b, null, "purchase-title"), edit(a, "purchase-title", "bad id")], false);
  assert.deepEqual(invalid.results.map(r => r.action), ["refused", "refused"]);
  assert.match(invalid.results[0].errors.join(" "), /already used/);
  assert.match(invalid.results[1].errors.join(" "), /may not contain spaces/);
  const conflict = await update([edit(a, "purchase-title", "shared"), edit(b, null, "shared")]);
  assert.equal(conflict.previewId, undefined);
  assert.match(conflict.results[1].errors.join(" "), /already used/);

  const pending = await update([
    { path: a, set: { "jcr:title": { expected: "A", value: "New" } } },
    edit(b, null, "review-title"),
  ]);
  assert.ok(pending.previewId);
  aem.get(MAIN + "/id_c").id = "review-title"; // a different component claimed it after preview
  const blocked = await call("aem_apply_plan", { task: TASK, previewId: pending.previewId, dryRun: false });
  assert.equal(blocked.applied, false);
  assert.match(blocked.results[1].errors.join(" "), /already used/);
  assert.equal(aem.log.slice(start).some(r => r.method === "POST"), false);

  const valid = await update([edit(a, "purchase-title", "purchase-title"), edit(b, null, "new-title")], false);
  assert.deepEqual(valid.results.map(r => r.readback), ["ok", "ok"]);
  aem.get(MAIN + "/id_c").id = "purchase-title"; // a legacy duplicate can still be removed
  const duplicate = await update([edit(a, "purchase-title", "purchase-title")]);
  assert.match(duplicate.results[0].errors.join(" "), /already used/);
  const cleared = await update([edit(a, "purchase-title", null)], false);
  assert.equal(cleared.results[0].readback, "ok");
  assert.equal(aem.get(a).id, undefined);
});

test("asset search reads QueryBuilder's nested hits", async () => {
  const r = await call("aem_find_assets", { roots: ["/content/dam/wknd-shared"] });
  assert.deepEqual(r[0], { path: ASSET, format: "image/jpeg", width: 1600, height: 900 });
});

test("the HTTP client itself refuses writes outside the allowed roots and on the source instance", async () => {
  const cfg = { url: aem.url, user: "agent", password: "pw" };
  const mark = aem.log.length;
  const guarded = new AemClient(cfg, { allowedRoots: ["/content/wknd"] });
  await assert.rejects(() => guarded.postForm("/content/other/page", { a: "b" }), /outside AEM_ALLOWED_ROOTS/);
  await assert.rejects(() => guarded.postJson("/api/assets/secret/x", {}), /outside AEM_ALLOWED_ROOTS/);
  await assert.rejects(() => guarded.postForm("/content/wknd/../other", { a: "b" }), /may not contain '\.\.'/);
  const source = new AemClient(cfg, undefined, "source");
  await assert.rejects(() => source.postForm("/content/wknd/us", { a: "b" }), /read-only/);
  assert.equal(aem.log.slice(mark).filter((l) => l.method !== "GET").length, 0);
});

test("WKND article patterns stay separate from landing templates under one root", async () => {
  const scope = { siteRoot: "/content/wknd", page: PAGE };
  const article = await call("aem_learn_patterns", scope);
  assert.ok(article.learned > 0, JSON.stringify(article));
  const mixed = await call("aem_learn_patterns", { ...scope, references: [LANDING] });
  assert.match(mixed.error, /different templates/);
  const landing = await call("aem_find_similar", { ...scope, page: LANDING, query: "container" });
  assert.notEqual(landing.profileId, article.profileId);
  assert.deepEqual(landing.matches, []);
});

test("site discovery paginates components independently of page candidates and compact output", async () => {
  const discover = options => call("aem_discover_site", {
    siteRoot: "/content/wknd", page: BIG_PAGE, widths: [], limit: 1, ...options,
  });
  const full = await discover({});
  assert.equal(full.pages.length, 1);
  assert.equal(full.components.length, 153);
  assert.equal(full.nextComponentOffset, undefined);
  assert.equal(full.page, undefined);
  assert.ok(full.components.every(c => c.page === BIG_PAGE && c.previewUrl && c.terms));

  const compact = await discover({ compact: true });
  assert.equal(compact.page, BIG_PAGE);
  assert.equal(compact.previewUrl, full.components[0].previewUrl);
  assert.equal(compact.profileId, full.profileId);
  assert.deepEqual(compact.components, full.components.map(({ section, type, styles }) => ({ section, type, styles })));
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length / 2);

  const first = await discover({ compact: true, componentLimit: 100 });
  assert.equal(first.totalComponents, full.components.length);
  assert.equal(first.componentOffset, 0);
  assert.equal(first.nextComponentOffset, 100);
  const last = await discover({ compact: true, componentLimit: 100, componentOffset: first.nextComponentOffset });
  assert.equal(last.componentOffset, 100);
  assert.equal(last.nextComponentOffset, null);
  assert.deepEqual([...first.components, ...last.components], compact.components);
  assert.deepEqual(last.pages, first.pages);

  const detail = await discover({ componentOffset: 2, componentLimit: 3 });
  assert.deepEqual(detail.components, full.components.slice(2, 5));
  assert.equal(detail.nextComponentOffset, 5);
  const empty = await discover({ compact: true, componentOffset: 153, componentLimit: 1 });
  assert.deepEqual(empty.components, []);
  assert.equal(empty.nextComponentOffset, null);
  assert.equal(empty.previewUrl, compact.previewUrl);
  for (const invalid of [{ componentLimit: 0 }, { componentOffset: -1 }, { componentOffset: 1.5 }]) {
    assert.ok((await discover(invalid)).error);
  }
});

test("discovery and learned search exclude object artifacts while retaining title components", async t => {
  const scope = { siteRoot: "/content/wknd", page: PAGE };
  const AEM_TASK_DIR = mkdtempSync(join(tmpdir(), "aem-search-"));
  const c = await connect({ AEM_TASK_DIR });
  t.after(() => c.close());
  const site = await callOn(c, "aem_discover_site", { ...scope, widths: [] });
  const section = "root/container/container";
  const row = site.components.find(p => p.section === section);
  assert.ok(row.terms.includes("wknd/components/title"));
  assert.ok(site.components.every(p => !p.terms.includes("[object Object]")));
  const heading = site.components.find(p => p.section === section + "/title");
  assert.ok(heading.terms.includes(aem.get(MAIN + "/title")["jcr:title"]));

  const learned = await callOn(c, "aem_learn_patterns", scope);
  assert.equal(learned.learned, site.components.length);
  const file = join(AEM_TASK_DIR, "profiles", learned.profileId + ".json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(profile, site.components);
  // Simulate a profile saved by a previous release. Searching must leave it intact.
  profile[0].terms += " [object Object] legacykeyword";
  const legacy = JSON.stringify(profile);
  writeFileSync(file, legacy);
  const find = query => callOn(c, "aem_find_similar", { ...scope, query });
  assert.deepEqual((await find("object")).matches, []);
  const { matches } = await find("legacykeyword");
  assert.equal(matches[0].section, profile[0].section);
  assert.doesNotMatch(matches[0].terms, /\[object Object\]/);
  assert.equal(readFileSync(file, "utf8"), legacy);
});

test("learned patterns survive a renewed session cookie", async () => {
  const scope = { siteRoot: "/content/wknd", page: PAGE };
  const AEM_TASK_DIR = mkdtempSync(join(tmpdir(), "aem-mcp-"));
  const session = (token) => connect({ AEM_TASK_DIR, AEM_USER: "", AEM_PASSWORD: "", AEM_COOKIE: `login-token=${token}` });
  const first = await session("one");
  const learned = await callOn(first, "aem_learn_patterns", scope);
  await first.close();
  assert.ok(learned.learned > 0, JSON.stringify(learned));
  const second = await session("two");
  const found = await callOn(second, "aem_find_similar", { ...scope, query: "container" });
  await second.close();
  assert.equal(found.profileId, learned.profileId);
  assert.ok(found.matches.length > 0);
});

test("dot segments never reach AEM, and a missing capture or job says what to do", async () => {
  const mark = aem.log.length;
  for (const tool of ["aem_rendered_section", "aem_check_page"]) {
    const r = await call(tool, { path: "/content/../system/console/configMgr" });
    assert.match(r.error, /'\.' or '\.\.' segments/);
  }
  assert.equal(aem.log.length, mark);
  const id = "00000000-0000-4000-8000-000000000000";
  assert.match((await call("aem_compare_visual", { reference: id, actual: id })).error, /not found\. Capture again/);
  assert.match((await call("aem_build_pages", { jobId: id })).error, /not found\. Preview the plans again/);
});

test("captures older than a week are pruned unless a learned profile refers to them", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "aem-mcp-")), "captures");
  mkdirSync(dir);
  const old = new Date(Date.now() - 8 * 24 * 3600_000);
  const file = (id) => join(dir, id + ".png");
  const [stale, sample, recent] = ["1", "2", "3"].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  for (const id of [stale, sample, recent]) writeFileSync(file(id), "x");
  writeFileSync(join(dir, "notes.txt"), "x");
  for (const path of [file(stale), file(sample), join(dir, "notes.txt")]) utimesSync(path, old, old);
  const visual = new Visual(new AemClient({ url: aem.url }), dir);
  visual.keep = () => [sample];
  const fresh = visual.save(new Uint8Array([1]));
  assert.deepEqual([stale, sample, recent, fresh].map((id) => existsSync(file(id))), [false, true, true, true]);
  assert.ok(existsSync(join(dir, "notes.txt")));
});

test("runtime form options survive discovery, builds and updates without relaxing static choices", async () => {
  const repo = wkndSite();
  const form = (widget, name, attrs = {}) => ({
    "jcr:primaryType": "nt:unstructured", "sling:resourceType": "granite/ui/components/coral/foundation/form/" + widget,
    name: "./" + name, ...attrs
  });
  const list = (name, items) => form("multifield", name, { composite: true, field: form("container", name, { items }) });
  const select = (name, value) => form("select", name, { items: { option: { value } } });
  Object.assign(repo.apps.wknd.components.promo["cq:dialog"].content.items, {
    name: form("textfield", "name"), itemsList: list("items", { value: form("textfield", "value") }),
    options: form("multifield", "options", { field: select("options", "compact") }),
    enabled: form("switch", "enabled", { value: "on", uncheckedValue: "off" }),
    rules: list("showHideItems", {
      source: select("source", "clientSession"), selectedSource: form("hidden", "selectedSource"),
      operands: select("operands", "eq"), dataDropdown: select("dataDropdown", "null"),
      showHideData: form("textfield", "showHideData"), dataDropdownValue: form("hidden", "dataDropdownValue"),
      sessionName: form("textfield", "sessionName"), tags: form("textfield", "tags"), hint: form("hidden", "tags@TypeHint", { value: "String[]" })
    })
  });
  const mock = await startMockAem({ repo });
  const c = await connect({ AEM_URL: mock.url });
  try {
    const inventory = await callOn(c, "aem_inventory", { page: PAGE, types: ["wknd/components/promo"] });
    assert.match(JSON.stringify(inventory.components["wknd/components/promo"]), /from form controls/);
    const rule = { source: "transport", selectedSource: "transport", operands: "eq", dataDropdown: "Rail", showHideData: "Rail", tags: ["a","b"] };
    const question = { type: "promo", heading: "Mode", fields: { name: "transport", items: [{ value: "Rail" }, { value: "Bus" }] } };
    const detail = { type: "promo", name: "extra", heading: "Station", enabled: false, options: ["compact"], showHideItems: [rule] };
    const build = (changes, dryRun = true) => callOn(c, "aem_build", { page: PAGE, task: TASK, dryRun, parent: "root/container/container", components: [{ ...detail, ...changes }, question] });
    for (const [changes, error] of [
      [{ showHideItems: [{ ...rule, source: undefined }] }, /source and operands/],
      [{ showHideItems: [{ ...rule, source: "unrelated" }] }, /named control/],
      [{ showHideItems: [{ ...rule, dataDropdown: "Boat" }] }, /authored option/],
      [{ showHideItems: [{ ...rule, operands: "bogus" }] }, /not an option/],
      [{ options: ["bogus"] }, /not an option/],
      [{ fields: { heading: "duplicate" } }, /duplicate field/],
      [{ fields: { "cq:styleIds": ["unknown"] } }, /not a dialog field/],
    ]) assert.match((await build(changes)).errors.join(" "), error);
    const session = await build({ showHideItems: [{ source: "clientSession", sessionName: "state", operands: "eq", showHideData: "Ohio" }] });
    assert.equal(session.valid, true, JSON.stringify(session.errors));
    const preview = await build({});
    assert.equal(preview.valid, true, JSON.stringify(preview.errors));
    const result = await build({}, false);
    assert.equal(result.readback?.ok, true, JSON.stringify(result));
    const path = MAIN + "/extra";
    assert.equal(mock.get(path).enabled, "off");
    assert.deepEqual(mock.get(path).showHideItems.item0.tags, ["a","b"]);
    const change = (v, dryRun) => callOn(c, "aem_update", { page: PAGE, task: TASK, dryRun, changes: [{ path, set: {
      showHideItems: { expected: [rule], value: [{ ...rule, dataDropdown: v, showHideData: v }] }
    } }] });
    assert.equal((await change("Boat", true)).results[0].action, "refused");
    assert.equal((await change("Bus", true)).results[0].action, "would update");
    assert.equal((await change("Bus", false)).results[0].readback, "ok");
    assert.equal(mock.get(path).showHideItems.item0.dataDropdown, "Bus");
  } finally {
    await c.close();
    mock.close();
  }
});

test("HTTP 200 with missing classes or conditions fails explicit render checks", async () => {
  const page = aem.get(PAGE);
  const original = page.testHtml;
  try {
    page.testHtml = '<main class="card" data-show-hide-condition=" [[ options~~transport ]]operand~~eq]] value~~Rail [[ "></main>';
    const condition = { kind: "options", name: "transport", operand: "eq", value: "Rail" };
    const check = assertion => call("aem_check_page", { path: PAGE, expect: [{ selector: "main", ...assertion }] });
    assert.equal((await check({ classes: ["card"], condition })).ok, true);
    for (const invalid of [{ classes: ["wrong"] }, { count: 2 }, { condition: { ...condition, value: "R" } }]) {
      assert.equal((await check(invalid)).ok, false);
    }
    page.testHtml = '<main class="card"></main>';
    assert.equal((await check({ condition })).ok, false);
  } finally {
    if (original === undefined) delete page.testHtml;
    else page.testHtml = original;
  }
});

test("fragment references require variations and expose their template for review", async () => {
  const { checkReferences, convertField, newSink } = await import("../dist/plan.js");
  const check = async (path, type) => {
    const sink = newSink();
    convertField({ widget: "pathfield" }, "fragmentVariationPath", path, sink, "fragment");
    await checkReferences({ getJson: async p => {
      assert.equal(p, path + "/jcr:content");
      return { "sling:resourceType": type, "cq:template": "/conf/example/template" };
    } }, sink);
    return sink;
  };
  const path = "/content/experience-fragments/site/nav/master";
  assert.equal((await check(PAGE, "site/page")).errors.length, 1);
  assert.equal((await check(path, "site/page")).errors.length, 1);
  const valid = await check(path, "site/xfpage");
  assert.deepEqual(valid.errors, []);
  assert.match(valid.warnings[0], /conf\/example\/template/);
});

test("swatches respect policy enforcement and case", async () => {
  const { checkSwatches, newSink } = await import("../dist/plan.js");
  for (const [color, only, errors, warnings] of [["#ABC",true,0,0],["#aabbcc",true,0,0],["#fff","true",1,0],["#fff",false,0,1],["oops",false,1,0]]) {
    const sink = newSink();
    checkSwatches([{ widget: "colorfield", property: "color" }], { color }, { allowedColorSwatches: ["#abc"], backgroundColorSwatchesOnly: only }, sink, "test");
    assert.deepEqual([sink.errors.length, sink.warnings.length], [errors, warnings]);
  }
});

test("two forms can use the same control name without sharing their answer lists", async () => {
  const { checkConditions } = await import("../dist/conditions.js");
  const form = (value, row) => ({
    "sling:resourceType": "example/form/container",
    field: { "sling:resourceType": "example/form/options", name: "mode", items: { item0: { value } } },
    detail: { showHideItems: { item0: row } }
  });
  const first = { source: "mode", operands: "eq", dataDropdown: "Air" };
  const second = { ...first, dataDropdown: "Rail" };
  const page = { left: form("Air", first), right: form("Rail", second) };
  const errors = [];
  const validate = () => checkConditions([{ row: first, where: "left" }, { row: second, where: "right" }], [page], errors);
  validate();
  assert.deepEqual(errors, []);
  first.dataDropdown = "Rail";
  validate();
  assert.match(errors.join(" "), /left: dataDropdown/);
});

test("style inspection reads just the component and page metadata unless an authored ID needs verification", async () => {
  const container = "root/container/container";
  const section = container + "/teaser_2";
  const parent = aem.get(BIG_PAGE + "/jcr:content/" + container);
  const { teaser_2: teaser, teaser_149: other } = parent;
  const cold = await connect();
  const inspect = (page = BIG_PAGE) => callOn(cold, "aem_inspect_styles", { page, section });
  try {
    teaser["cq:styleIds"] = ["1555539443529"];
    parent["teaser_2.0"] = other; // A literal sibling must not shadow a depth-zero read.
    const start = aem.log.length;
    const detail = await inspect();
    assert.equal(detail.type, "wknd/components/teaser");
    assert.deepEqual(detail.styles, ["Style / Featured"]);
    assert.equal(detail.htmlId, undefined);
    assert.ok(aem.log.length - start <= 5, "two shallow reads plus template, mappings and policy");
    const warm = aem.log.length;
    assert.deepEqual(await inspect(BIG_PAGE + ".html"), detail);
    assert.equal(aem.log.length - warm, 2);

    teaser.id = "featured";
    assert.deepEqual(await inspect(), { ...detail, htmlId: "featured" });
    other.id = teaser.id;
    assert.deepEqual(await inspect(), detail, "a duplicate elsewhere on the page cannot identify the component");
  } finally {
    delete teaser["cq:styleIds"];
    delete parent["teaser_2.0"];
    delete teaser.id;
    delete other.id;
    await cold.close();
  }
});

test("compact discovery, exact subtree and field reads, inventory refresh and detail fallback", async () => {
  const page = await call("aem_get_page", { path: BIG_PAGE });
  assert.equal(page.content, undefined);
  assert.ok(page.omitted >= 110);
  assert.equal(page.outline.length, 40);
  assert.ok((await call("aem_get_page", { path: BIG_PAGE, full: true })).content.root);
  const section = "root/container/container/teaser_2";
  const pick = await call("aem_get_page", { path: BIG_PAGE, section, fields: ["jcr:title", "missing", "actions/item0/text"] });
  assert.deepEqual(pick.values, { "jcr:title": "Teaser 2", "actions/item0/text": "One" });
  assert.deepEqual(pick.missing, ["missing"]);
  assert.ok((await call("aem_get_page", { path: PAGE, section: "../bad" })).error);
  const request = { page: PAGE, container: "root/container/container", types: ["wknd/components/title"] };
  const inv = await call("aem_inventory", request);
  assert.equal(inv.containers.length, 1);
  assert.deepEqual(Object.keys(inv.components), request.types);
  const repeat = { ...request, knownId: inv.inventoryId };
  assert.equal((await call("aem_inventory", repeat)).unchanged, true);
  const container = aem.get(MAIN);
  container.justAdded = { "sling:resourceType": "wknd/components/text" };
  try {
    const changed = await call("aem_inventory", repeat);
    assert.ok(changed.containers[0].children.includes("justAdded"));
    assert.notEqual(changed.inventoryId, inv.inventoryId);
  } finally { delete container.justAdded; }
  const fields = await call("aem_get_component", { resourceType: request.types[0], fields: ["type", "missing"] });
  assert.deepEqual(fields.fields.map(f => f.property), ["type"]);
  assert.deepEqual(fields.missingFields, ["missing"]);
  assert.equal(fields.example, undefined);
});

test("review IDs apply once, respect tasks and keep receipts when server markup fails", async () => {
  const args = { page: PAGE, task: TASK, parent: "root/container/container",
    components: [{ type: "title", name: "review", title: "First" }], expect: [{ selector: "#absent" }] };
  const preview = await call("aem_build", args);
  assert.ok(preview.previewId);
  assert.equal(preview.tree, undefined);
  const apply = { task: TASK, previewId: preview.previewId, dryRun: false };
  assert.ok((await call("aem_apply_plan", { ...apply, task: "other" })).error);
  assert.ok((await call("aem_apply_plan", { ...apply, dryRun: true })).error);
  assert.equal(aem.get(MAIN + "/review"), undefined);
  const saved = await call("aem_apply_plan", apply);
  assert.equal(saved.readback?.ok, true, JSON.stringify(saved));
  assert.ok(saved.receipt.id);
  assert.equal(saved.verification.ok, false);
  assert.match(saved.verification.errors[0], /absent/);
  assert.ok((await call("aem_apply_plan", apply)).error);
  const change = { path: MAIN + "/review", set: { "jcr:title": { expected: "First", value: "Second" } } };
  const update = () => call("aem_update", { page: PAGE, task: TASK, changes: [change], expect: [{ selector: "body" }] });
  const stale = await update();
  const title = aem.get(change.path);
  title["jcr:title"] = "Other";
  const refused = await call("aem_apply_plan", { ...apply, previewId: stale.previewId });
  assert.equal(refused.applied, false);
  assert.equal(title["jcr:title"], "Other");
  assert.equal((await update()).previewId, undefined);
  title["jcr:title"] = "First";
  const result = await call("aem_apply_plan", { ...apply, previewId: (await update()).previewId });
  assert.deepEqual(result.verification, { ok: true, assertions: 1 });
  assert.equal(aem.get(change.path)["jcr:title"], "Second");
});

test("style-only updates require the deployed component and policy but skip dialog reads", async () => {
  const cold = await connect();
  const path = MAIN + "/title";
  const original = structuredClone(aem.get(path));
  const components = aem.get("/apps/wknd/components");
  const title = components.title;
  const preview = (styles, set) => callOn(cold, "aem_update", { page: PAGE, task: TASK, changes: [{ path, styles, set }] });
  const apply = previewId => callOn(cold, "aem_apply_plan", { task: TASK, previewId, dryRun: false });
  const start = aem.log.length;
  try {
    aem.faults.failedPath = "/apps/wknd/components/title/_cq_dialog.infinity.json";
    const add = await preview({ expected: [], value: ["Underline"] }, {});
    assert.ok(add.previewId, JSON.stringify(add));
    const saved = await apply(add.previewId);
    assert.equal(saved.results[0].readback, "ok", JSON.stringify(saved));
    assert.deepEqual(aem.get(path)["cq:styleIds"], ["1568996484405"]);
    assert.ok(aem.log.slice(start).every(r => !r.path.includes("_cq_dialog")));

    const remove = { expected: ["Underline"], value: [] };
    const mixed = await preview(remove, { "jcr:title": { expected: original["jcr:title"], value: "Changed" } });
    assert.match(mixed.results[0].error, /_cq_dialog.*HTTP 500/);
    const pending = await preview(remove);
    assert.ok(pending.previewId, JSON.stringify(pending));
    delete components.title;
    const blocked = await apply(pending.previewId);
    assert.match(blocked.results[0].error, /Component not found/);
    assert.equal(aem.log.slice(start).filter(r => r.method === "POST").length, 1);
  } finally {
    components.title = title;
    delete aem.faults.failedPath;
    aem.get(MAIN).title = original;
    await cold.close();
  }
});

test("reviewed builds bind selected style classes, including nested components and batch plans", async () => {
  const styles = aem.get("/conf/wknd/settings/wcm/policies/wknd/components/title/policy_349626543823562/cq:styleGroups/item0/cq:styles");
  const original = structuredClone(styles);
  const title = { type: "title", title: "Styled", styles: ["Underline"] };
  const plan = { page: PAGE, parent: "root/container/container", components: [title] };
  const preview = () => call("aem_build", { ...plan, task: TASK,
    components: [{ type: "container", name: "review_box", children: [title] }] });
  const apply = previewId => call("aem_apply_plan", { task: TASK, previewId, dryRun: false });
  try {
    const nested = await preview();
    const batch = await call("aem_build_pages", { task: TASK, plans: [plan] });
    assert.ok(nested.previewId, JSON.stringify(nested));
    assert.ok(batch.jobId, JSON.stringify(batch));
    const start = aem.log.length;
    styles.item0["cq:styleClasses"] = "cmp-title--alternate";
    assert.match((await apply(nested.previewId)).error, /changed since preview/);
    const blocked = await call("aem_build_pages", { jobId: batch.jobId, dryRun: false });
    assert.match(blocked.pages[0].error, /changed since preview/);
    assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));

    const fresh = await preview();
    styles.item1["cq:styleClasses"] = "cmp-title--unrelated";
    assert.equal((await apply(fresh.previewId)).readback.ok, true);
    assert.deepEqual(aem.get(MAIN + "/review_box/title")["cq:styleIds"], [styles.item0["cq:styleId"]]);
  } finally {
    Object.assign(styles, original);
  }
});

test("batch rechecks a shared style when moving to the next page", async () => {
  const group = aem.get("/conf/wknd/settings/wcm/policies/wknd/components/title/policy_349626543823562/cq:styleGroups/item0/cq:styles");
  const original = group.item0;
  const pages = aem.get("/content/wknd/us/en");
  pages.second = structuredClone(aem.get(PAGE));
  const plans = [PAGE, "/content/wknd/us/en/second"].map(page => ({ page, parent: "root/container/container",
    components: [{ type: "title", name: "order_heading", title: "Review", styles: ["Underline"] }] }));
  try {
    const preview = await call("aem_build_pages", { task: TASK, plans });
    assert.ok(preview.jobId, JSON.stringify(preview));
    group.item0 = { ...original, get ["cq:styleClasses"]() {
      return aem.get(MAIN + "/order_heading") ? "changed-after-first-write" : original["cq:styleClasses"];
    } };
    const mark = aem.log.length;
    const applied = await call("aem_build_pages", { jobId: preview.jobId, dryRun: false });
    assert.deepEqual(applied.pages.map(p => p.action), ["written", "blocked"]);
    assert.match(applied.pages[1].error, /changed since preview/);
    assert.equal(aem.log.slice(mark).filter(r => r.method === "POST").length, 1);
  } finally {
    group.item0 = original;
    delete pages.second;
    delete aem.get(MAIN).order_heading;
  }
});

test("reviewed updates reject a remapped style on a later component before any POST", async () => {
  await write("root/container/container", [
    { type: "title", name: "review_text", title: "Old" },
    { type: "title", name: "review_style", title: "Styled" },
  ]);
  const path = MAIN + "/review_style";
  const styles = aem.get("/conf/wknd/settings/wcm/policies/wknd/components/title/policy_349626543823562/cq:styleGroups/item0/cq:styles");
  const original = structuredClone(styles);
  const style = styles.item0;
  const preview = () => call("aem_update", { page: PAGE, task: TASK, changes: [
    { path: MAIN + "/review_text", set: { "jcr:title": { expected: "Old", value: "New" } } },
    { path, styles: { expected: [], value: ["Underline"] } },
  ] });
  const apply = previewId => call("aem_apply_plan", { task: TASK, previewId, dryRun: false });
  const start = aem.log.length;
  try {
    for (const [key, value] of [["cq:styleId", "9999999999999"], ["cq:styleClasses", "cmp-title--alternate"]]) {
      const plan = await preview();
      assert.ok(plan.previewId, JSON.stringify(plan));
      style[key] = value;
      const refused = await apply(plan.previewId);
      assert.equal(refused.applied, false, JSON.stringify(refused));
      assert.match(refused.results[1].errors.join(" "), /changed since preview/);
      assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));
    }
    const fresh = await preview();
    styles.item1["cq:styleClasses"] = "cmp-title--unrelated";
    const saved = await apply(fresh.previewId);
    assert.deepEqual(saved.results.map(r => r.readback), ["ok", "ok"]);
    assert.equal(aem.get(MAIN + "/review_text")["jcr:title"], "New");
    assert.deepEqual(aem.get(path)["cq:styleIds"], [style["cq:styleId"]]);
    const remove = () => call("aem_update", { page: PAGE, task: TASK, changes: [
      { path, styles: { expected: ["Underline"], value: [] } },
    ] });
    const byClass = await remove();
    style["cq:styleClasses"] = original.item0["cq:styleClasses"];
    assert.equal((await apply(byClass.previewId)).applied, false);
    const byId = await remove();
    // Both the current component and its policy migrate while the removal is pending.
    style["cq:styleId"] = original.item0["cq:styleId"];
    aem.get(path)["cq:styleIds"] = [style["cq:styleId"]];
    assert.equal((await apply(byId.previewId)).applied, false);
    assert.deepEqual(aem.get(path)["cq:styleIds"], [style["cq:styleId"]]);
  } finally {
    Object.assign(styles, original);
  }
});

test("apply rechecks a shared target removed after preview and refuses the entire build", async () => {
  const parent = aem.get("/content/wknd/us/en");
  const target = "/content/wknd/us/en/transient";
  parent.transient = { "jcr:primaryType": "cq:Page" };
  const start = aem.log.length;
  const links = [target + ".html?preview=1", target + "#anchor"];
  let preview;
  try {
    preview = await dry("root/container/container", [
      { type: "teaser", title: "Check both", actions: links.map(link => ({ link, text: "Open" })) },
    ]);
    assert.ok(preview.previewId, JSON.stringify(preview));
  } finally {
    delete parent.transient;
  }
  const result = await call("aem_apply_plan", { previewId: preview.previewId, task: "default", dryRun: false });
  for (const link of links) assert.ok(result.error?.includes("Internal link target not found: " + link), JSON.stringify(result));
  const requests = aem.log.slice(start);
  assert.equal(requests.filter(r => r.path === target + ".json").length, 2);
  assert.ok(requests.every(r => r.method === "GET"));
});

test("mixed readback failures keep ordered evidence and later snapshots without repeating a write", async () => {
  const nodes = Array.from({ length: 6 }, (_, i) => ({ name: "parallel_" + i, title: "Title " + i, type: "title" }));
  const paths = nodes.map(n => MAIN + "/" + n.name);
  const start = aem.log.length;
  aem.faults.failedPath = paths[1] + ".infinity.json";
  aem.faults.beforeGet = async path => {
    if (path === paths[0] + ".infinity.json") {
      await new Promise(resolve => setTimeout(resolve, 25));
      aem.get(paths[0])["jcr:title"] = "Changed by another author";
    }
    if (path === paths[2] + ".infinity.json") delete aem.get(MAIN)[nodes[2].name];
  };
  try {
    const result = await write("root/container/container", nodes);
    assert.equal(result.written, true);
    assert.equal(result.readback.ok, false);
    const receipt = JSON.parse(readFileSync(result.receipt.file, "utf8"));
    assert.deepEqual(receipt.readback, result.readback);
    assert.deepEqual(receipt.nodes.map(n => n.path), paths);
    assert.deepEqual(receipt.nodes.map(n => n.status), ["created", "unknown", "missing", "created", "created", "created"]);
    assert.equal(receipt.nodes[5].snapshot["jcr:title"], nodes[5].title);
    const errors = result.readback.mismatches;
    assert.match(errors[0], /parallel_0@jcr:title.*Changed by another author/);
    assert.match(errors[1], /parallel_1: not readable.*500/);
    assert.match(errors[2], /parallel_2: not readable.*Not found/);
    assert.match(errors[3], /expected order/);
    assert.deepEqual(aem.log.slice(start).filter(r => r.method === "POST").map(r => r.path), [MAIN]);
  } finally {
    delete aem.faults.beforeGet;
    delete aem.faults.failedPath;
  }
});
