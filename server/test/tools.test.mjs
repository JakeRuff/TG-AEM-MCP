// The tool surface: nine task-level tools, one preview-then-apply path for every write, and the
// Experience Fragment, Adobe Target and page-property features.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";
import { wkndSite, PAGE, MAIN, LANDING, XF, XF_FOLDER, XF_TEMPLATE } from "./wknd-site.mjs";

const SERVER = process.env.AEM_MCP_SERVER ?? new URL("../dist/index.js", import.meta.url).pathname;
const TOOLS = ["aem_apply", "aem_check", "aem_find", "aem_info", "aem_inventory", "aem_migrate", "aem_preview", "aem_read", "aem_visual"];
/** Tool definitions are sent to the model every session. Keep them from growing back. */
const LISTING_BUDGET = 14_000;
/** Messages must only name tools that exist. */
const UNKNOWN_TOOL = /\baem_(?!apply\b|check\b|find\b|info\b|inventory\b|read\b|visual\b|preview\b|migrate\b)[a-z_]+/;

let aem, client, readOnly;
const seen = [];
const posts = () => aem.log.filter(r => r.method === "POST");

async function connect(env) {
  const c = new Client({ name: "lean", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], stderr: "ignore",
    env: { PATH: process.env.PATH, AEM_CHROME_PATH: process.env.AEM_CHROME_PATH ?? "", AEM_URL: aem.url, AEM_USER: "agent", AEM_PASSWORD: "pw",
      AEM_TASK_DIR: mkdtempSync(join(tmpdir(), "aem-lean-")), ...env } }));
  return c;
}
async function call(name, args = {}, from = client) {
  const r = await from.callTool({ name, arguments: args });
  const text = r.content.filter(c => c.type === "text").map(c => c.text).join("\n");
  seen.push(text);
  if (r.isError) return { error: text };
  try { return JSON.parse(text); } catch { return { text, content: r.content }; }
}
/** Preview, check it is clean, and apply. */
async function write(args) {
  const preview = await call("aem_preview", { task: "lean", ...args });
  assert.ok(preview.previewId, JSON.stringify(preview));
  assert.equal(preview.applied, false);
  return call("aem_apply", { previewId: preview.previewId });
}

before(async () => {
  aem = await startMockAem({ repo: wkndSite() });
  client = await connect({ AEM_ALLOWED_ROOTS: "/content/wknd,/content/experience-fragments/wknd", AEM_ALLOW_PUBLISH: "true", AEM_ALLOW_TARGET_EXPORT: "true" });
  readOnly = await connect({});
});
after(async () => { await client?.close(); await readOnly?.close(); aem?.close(); });

test("nine tools, a small listing, and no tool that can write without a preview", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), TOOLS);
  const size = JSON.stringify(tools).length;
  assert.ok(size < LISTING_BUDGET, `tool listing is ${size} characters, budget ${LISTING_BUDGET}`);
  for (const tool of tools) {
    assert.ok(tool.description.length >= 80, tool.name);
    assert.ok(!("dryRun" in tool.inputSchema.properties), tool.name + " must not take dryRun");
  }
  const instructions = client.getInstructions();
  for (const step of ["aem_info", "aem_inventory", "aem_preview", "aem_apply", "aem_check"]) assert.ok(instructions.includes(step), step);
  assert.doesNotMatch(instructions, UNKNOWN_TOOL);
});

test("aem_info orients in one call and reads guides", async () => {
  const info = await call("aem_info");
  assert.match(info.target, /^ok/);
  assert.deepEqual(info.writableRoots, ["/content/wknd", "/content/experience-fragments/wknd"]);
  assert.equal(info.targetExport, true);
  assert.match(info.next, /guide/);
  assert.match(info.guides, /authoring\.md/);
  const guides = await call("aem_info", { guides: ["authoring.md"] });
  assert.match(guides["authoring.md"], /aem_apply/);
  assert.match((await call("aem_info", { guides: ["nope"] })).nope, /not found \(available: README\.md, authoring\.md/);
  const closed = await call("aem_info", {}, readOnly);
  assert.match(closed.next, /Read-only session/);
  assert.equal(closed.targetExport, false);
});

test("aem_find locates pages, templates and assets", async () => {
  assert.ok((await call("aem_find", { kind: "pages", path: "/content/wknd/us/en" })).some(p => p.path === LANDING));
  assert.ok((await call("aem_find", { kind: "templates", path: "/conf/wknd" })).some(t => t.path === XF_TEMPLATE));
  assert.equal((await call("aem_find", { kind: "assets", path: "/content/dam/wknd-shared" }))[0].path, "/content/dam/wknd-shared/x.jpg");
  assert.ok((await call("aem_find", { kind: "pages" })).error);
});

test("aem_inventory covers containers, one type in detail and where its styles exist", async () => {
  const page = await call("aem_inventory", { page: PAGE + ".html" });
  assert.match(page.inventoryId, /^[a-f0-9]{64}$/);
  assert.deepEqual(await call("aem_inventory", { page: PAGE, knownId: page.inventoryId }),
    { page: PAGE, inventoryId: page.inventoryId, unchanged: true });
  assert.ok(page.containers.some(c => c.rel === "root/container/container"));
  const detail = await call("aem_inventory", { page: PAGE, container: "root/container/container", types: ["wknd/components/title"] });
  assert.ok(JSON.stringify(detail).includes("jcr:title"));
  const one = await call("aem_inventory", { page: PAGE, container: "root/container/container", types: ["wknd/components/title"], example: true });
  assert.ok(one.fields.some(f => f.property === "jcr:title"), JSON.stringify(one).slice(0, 200));
  const everywhere = await call("aem_inventory", { page: PAGE, types: ["wknd/components/title"], everywhere: true });
  assert.ok(JSON.stringify(everywhere).includes("Underline"));
  assert.match((await call("aem_inventory", { page: PAGE, example: true })).error, /exactly one entry in types/);
});

test("aem_read covers content, properties, styles and long results", async () => {
  const outline = await call("aem_read", { path: PAGE + ".html" });
  assert.ok(outline.outline.some(([path]) => path === "root/container/container"));
  assert.equal((await call("aem_read", { path: PAGE, section: MAIN, depth: 0 })).section, "root/container/container");
  const props = await call("aem_read", { path: PAGE, view: "properties" });
  assert.equal(props.properties["jcr:title"], "Western Australia");
  assert.equal(props.properties["jcr:uuid"], undefined);
  assert.equal(props.fragment, undefined);
  const styles = await call("aem_read", { path: PAGE, view: "styles", section: "root/container" });
  assert.ok(JSON.stringify(styles).includes("Fixed Width"));
  assert.match((await call("aem_read", { path: PAGE, view: "styles" })).error, /needs section/);
  assert.match((await call("aem_read", {})).error, /aem_read needs path/);

  // A result too large for one response comes back in parts through the same tool.
  const long = "<p>" + "A long paragraph. ".repeat(8000) + "</p>";
  aem.get(MAIN).longcopy = { "jcr:primaryType": "nt:unstructured", "sling:resourceType": "wknd/components/text", text: long, textIsRich: "true" };
  try {
    const first = await call("aem_read", { path: PAGE, section: "root/container/container/longcopy", full: true });
    assert.ok(first.resultId && first.nextOffset, JSON.stringify(first).slice(0, 200));
    let text = first.chunk;
    for (let part = first; part.nextOffset !== null;) {
      part = await call("aem_read", { resultId: first.resultId, offset: part.nextOffset });
      text += part.chunk;
    }
    assert.ok(text.includes(long));
  } finally { delete aem.get(MAIN).longcopy; }
});

test("aem_preview never writes, aem_apply writes once and checks the page", async () => {
  const plan = { action: "add", task: "lean", page: PAGE, parent: "root/container/container",
    components: [{ type: "title", name: "lean_title", fields: { "jcr:title": "Lean" } }], expect: [{ selector: "body" }] };
  const mark = posts().length;
  const preview = await call("aem_preview", plan);
  assert.equal(posts().length, mark);
  assert.equal(aem.get(MAIN + "/lean_title"), undefined);
  assert.ok(preview.previewId && preview.applied === false && preview.errors === undefined);
  assert.match(preview.next, /explicit build or edit/);

  const boundary = aem.log.length;
  const applied = await call("aem_apply", { previewId: preview.previewId });
  assert.equal(aem.log.slice(boundary).filter(r => r.path === PAGE + ".html").length, 1);
  assert.ok(applied.applied && applied.written && applied.readback.ok, JSON.stringify(applied));
  assert.equal(aem.get(MAIN + "/lean_title")["jcr:title"], "Lean");
  assert.equal(applied.check.ok, true);
  assert.match(applied.next, /Verify now/);
  const again = await call("aem_apply", { previewId: preview.previewId });
  assert.match(again.error, /Missing, expired or already used preview/);
  assert.match(again.error, /NEXT: Call aem_preview again/);
});

test("a preview with errors gets no previewId, and missing arguments are named", async () => {
  const bad = await call("aem_preview", { action: "add", page: PAGE, parent: "root/container/container", components: [{ type: "nosuch" }] });
  assert.equal(bad.previewId, undefined);
  assert.equal(bad.applied, false);
  assert.match(bad.errors[0], /no allowed component matches/);
  assert.match(bad.next, /Fix every reported item/);
  assert.match((await call("aem_preview", { action: "add", page: PAGE })).error, /aem_preview add needs page, parent, components\. Missing: parent, components/);
  assert.match((await call("aem_preview", { action: "change", page: PAGE, changes: [{ path: MAIN + "/lean_title", set: { "jcr:title": "x" } }] })).error, /expected object, received string at changes\[0\]\.set/);
  assert.match((await call("aem_apply", { previewId: "nope" })).error, /Missing, expired or already used/);
});

test("change, then a stale preview is refused, then undo by receipt", async () => {
  const path = MAIN + "/lean_title";
  const snapshot = await call("aem_read", { task: "lean", path: PAGE, section: "root/container/container/lean_title", view: "snapshot" });
  assert.ok(snapshot.snapshotId);
  const changed = await write({ action: "change", page: PAGE, changes: [{ path, set: { "jcr:title": { expected: "Lean", value: "Leaner" } } }] });
  assert.equal(changed.results[0].action, "updated");
  assert.equal(aem.get(path)["jcr:title"], "Leaner");

  const stale = await call("aem_preview", { action: "change", task: "lean", page: PAGE, changes: [{ path, set: { "jcr:title": { expected: "Leaner", value: "Leanest" } } }] });
  aem.get(path)["jcr:title"] = "Edited by an author";
  const refused = await call("aem_apply", { previewId: stale.previewId });
  assert.ok(refused.error || refused.results?.[0]?.action !== "updated", JSON.stringify(refused));
  assert.equal(aem.get(path)["jcr:title"], "Edited by an author");
  aem.get(path)["jcr:title"] = "Leaner";

  const receipts = await call("aem_read", { view: "receipts", task: "lean" });
  const update = receipts.find(r => r.kind === "update" && r.readbackOk);
  const undone = await write({ action: "undo", receiptId: update.id, options: { snapshotId: snapshot.snapshotId } });
  assert.equal(aem.get(path)["jcr:title"], "Lean");
  assert.match(undone.next, /confirm what was restored/);
});

test("pages are created through the same preview and apply, inside the writable paths only", async () => {
  const created = await write({ action: "create_page", parent: "/content/wknd/us/en", title: "Lean Page", template: "/conf/wknd/settings/wcm/templates/landing-page-template" });
  assert.equal(created.created, "/content/wknd/us/en/lean-page");
  assert.match(created.next, /aem_inventory on the new page/);
  const outside = await call("aem_preview", { action: "create_page", parent: "/content/other", title: "X", template: "/conf/wknd/settings/wcm/templates/landing-page-template" });
  assert.match(outside.error, /outside AEM_ALLOWED_ROOTS/);
  assert.match(outside.error, /NEXT: Stop/);
  const closed = await call("aem_preview", { action: "add", page: PAGE, parent: "root/container/container", components: [{ type: "title" }] }, readOnly);
  assert.ok(closed.error || !closed.previewId, JSON.stringify(closed));
});

test("an Experience Fragment is created with its master variation, then gets a second variation", async () => {
  const mark = posts().length;
  const preview = await call("aem_preview", { action: "create_xf", task: "lean", parent: XF_FOLDER, title: "Spring Hero", template: XF_TEMPLATE });
  assert.deepEqual(preview.creates, [`${XF_FOLDER}/spring-hero`, `${XF_FOLDER}/spring-hero/master`]);
  assert.equal(preview.variationType, "web");
  assert.equal(posts().length, mark);
  const created = await call("aem_apply", { previewId: preview.previewId });
  assert.ok(created.readback.ok, JSON.stringify(created));
  assert.equal(aem.get(`${XF_FOLDER}/spring-hero/jcr:content`)["sling:resourceType"], "cq/experience-fragments/components/experiencefragment");
  const master = aem.get(`${XF_FOLDER}/spring-hero/master/jcr:content`);
  assert.equal(master["cq:xfVariantType"], "web");
  assert.equal(String(master["cq:xfMasterVariation"]), "true");
  // AEM's own page creation did the work: one command per page, with AEM's template for the fragment itself.
  const commands = posts().slice(mark).filter(r => r.path === "/bin/wcmcommand").map(r => new URLSearchParams(r.body));
  assert.deepEqual(commands.map(c => c.get("template")), ["/libs/cq/experience-fragments/components/experiencefragment/template", XF_TEMPLATE]);

  const variation = await write({ action: "create_xf", parent: `${XF_FOLDER}/spring-hero`, title: "Variant B", template: XF_TEMPLATE });
  assert.deepEqual(variation.created, [`${XF_FOLDER}/spring-hero/variant-b`]);
  assert.equal(aem.get(`${XF_FOLDER}/spring-hero/variant-b/jcr:content`)["cq:xfMasterVariation"], undefined);

  // A variation is a page like any other: inventory and build work on it.
  const inventory = await call("aem_inventory", { page: `${XF_FOLDER}/spring-hero/variant-b` });
  assert.ok(inventory.containers.some(c => c.rel === "root/container"));
  const built = await write({ action: "add", page: `${XF_FOLDER}/spring-hero/variant-b`, parent: "root/container", components: [{ type: "title", name: "headline", fields: { "jcr:title": "Spring" } }] });
  assert.ok(built.written && built.readback.ok, JSON.stringify(built));
});

test("fragment creation refuses the wrong place, parent or template", async () => {
  const at = async (args) => call("aem_preview", { action: "create_xf", task: "lean", title: "Nope", template: XF_TEMPLATE, ...args });
  assert.match((await at({ parent: "/content/wknd/us/en" })).error, /Experience Fragments live under \/content\/experience-fragments/);
  assert.match((await at({ parent: `${XF}/master` })).errors[0], /is a variation/);
  assert.match((await at({ parent: XF_FOLDER, title: "Promo" })).errors[0], /Already exists/);
  const wrong = await at({ parent: XF_FOLDER, template: "/conf/wknd/settings/wcm/templates/landing-page-template" });
  assert.match(wrong.errors[0], /not an Experience Fragment variation template/);
  assert.equal(wrong.previewId, undefined);
  assert.match((await at({ parent: "/content/experience-fragments/other" })).error, /outside AEM_ALLOWED_ROOTS/);
});

test("page and fragment properties are read, diffed, applied and protected", async () => {
  const fragment = await call("aem_read", { path: XF, view: "properties" });
  assert.equal(fragment.fragment.kind, "experience fragment");
  assert.deepEqual(fragment.fragment.variations.map(v => [v.path, v.type, v.master]), [[`${XF}/master`, "web", true], [`${XF}/social`, "facebook", undefined]]);
  assert.equal(fragment.fragment.target.inheritedFrom, `${XF_FOLDER}/jcr:content`);

  const preview = await call("aem_preview", { action: "properties", task: "lean", page: `${XF}/master`, set: { "jcr:title": "Promo A", "jcr:description": "Control", "cq:tags": ["wknd:offers", "wknd:test"] } });
  assert.deepEqual(preview.before, { "cq:tags": null, "jcr:description": null, "jcr:title": "Promo" });
  assert.equal(aem.get(`${XF}/master/jcr:content`)["jcr:title"], "Promo");
  const saved = await call("aem_apply", { previewId: preview.previewId });
  assert.ok(saved.readback.ok, JSON.stringify(saved));
  assert.deepEqual(aem.get(`${XF}/master/jcr:content`)["cq:tags"], ["wknd:offers", "wknd:test"]);
  assert.equal(aem.get(`${XF}/master/jcr:content`)["cq:xfVariantType"], "web");

  const page = await write({ action: "properties", page: PAGE, set: { "jcr:title": "Western Australia road trip", hideInNav: true } });
  assert.ok(page.readback.ok);
  assert.equal(aem.get(PAGE + "/jcr:content").hideInNav, true);
  assert.ok((await call("aem_read", { view: "receipts", task: "lean" })).some(r => r.kind === "node" && r.page === PAGE + "/jcr:content"));

  for (const [set, reason] of [[{ "cq:template": "/conf/x" }, /AEM or the template owns these/], [{ "cq:xfVariantType": "web" }, /owns these/],
    [{ "sling:resourceType": "x/y" }, /protected property/], [{ "image/fileReference": "/content/dam/x.jpg" }, /stored directly on the page/]]) {
    assert.match((await call("aem_preview", { action: "properties", page: PAGE, set })).error, reason);
  }
  assert.match((await call("aem_preview", { action: "properties", page: "/content/wknd/us/en/nope", set: { "jcr:title": "x" } })).error, /Page not found/);
  assert.match((await call("aem_preview", { action: "properties", page: PAGE, set: { "jcr:title": "x" } }, readOnly)).error, /No writable roots/);

  const stale = await call("aem_preview", { action: "properties", task: "lean", page: LANDING, set: { "jcr:title": "Landing two" } });
  aem.get(LANDING + "/jcr:content")["jcr:title"] = "Renamed meanwhile";
  assert.match((await call("aem_apply", { previewId: stale.previewId })).error, /changed since preview/);
});

test("date properties stay dates and unsafe property names are refused", async () => {
  const jc = aem.get(LANDING + "/jcr:content");
  jc.offTime = "Mon Mar 01 2027 11:30:00 GMT+0000";
  const edit = (set) => call("aem_preview", { action: "properties", task: "lean", page: LANDING, set });
  try {
    for (const bad of ["next week", 5, true]) assert.match((await edit({ offTime: bad })).error, /Date property/);
    const preview = await edit({ offTime: "2027-04-01T12:30:00.250+01:00" });
    assert.deepEqual(preview.dateProperties, ["offTime"]);
    const mark = aem.log.length;
    const applied = await call("aem_apply", { previewId: preview.previewId });
    assert.ok(applied.readback.ok, JSON.stringify(applied));
    const posted = new URLSearchParams(aem.log.slice(mark).find(l => l.method === "POST").body);
    assert.equal(posted.get("./offTime@TypeHint"), "Date");
    assert.equal(posted.get("./offTime"), "2027-04-01T11:30:00.250+0000");
    assert.equal(jc.offTime, "Thu Apr 01 2027 11:30:00 GMT+0000");
  } finally { delete jc.offTime; }
  for (const name of ["../child", "foo@Delete", ":operation", "jcr:primaryType", "rep:policy"]) assert.ok((await edit({ [name]: "x" })).error, name);
});

test("a web variation is exported to Adobe Target through AEM's own exporter", async () => {
  const page = `${XF}/master`;
  const preview = await call("aem_preview", { action: "export_target", task: "lean", page });
  assert.equal(preview.would, "export in Adobe Target");
  assert.deepEqual(preview.targetSettings["cq:cloudserviceconfigs"], ["/etc/cloudservices/testandtarget/wknd"]);
  assert.equal(preview.warnings, undefined);
  assert.ok(!posts().some(r => r.path.includes("targetexporter")));

  const done = await call("aem_apply", { previewId: preview.previewId });
  assert.equal(done.done, "export in Adobe Target");
  assert.deepEqual([done.status, done.accepted, done.applied, done.offerVerified], ["unverified", true, false, false]);
  assert.match(done.next, /Confirm the offer in Adobe Target/);
  assert.ok(done.markersSetByAem["mock:exportedToTarget"]);
  const request = posts().find(r => r.path === "/libs/cq/experience-fragments/content/commons/targetexporter.html");
  const form = new URLSearchParams(request.body);
  assert.deepEqual([form.get("path"), form.get("action")], [page, "export"]);
  const receipt = (await call("aem_read", { view: "receipts", task: "lean" })).find(r => r.kind === "export");
  assert.ok(receipt.readbackOk && !receipt.error);

  const updated = await write({ action: "export_target", page, options: { action: "update" } });
  assert.equal(updated.done, "update in Adobe Target");
});

test("export is off unless enabled, refuses what AEM cannot export and reports what AEM refuses", async () => {
  const off = await connect({ AEM_ALLOWED_ROOTS: "/content/experience-fragments/wknd" });
  try {
    const refused = await call("aem_preview", { action: "export_target", page: `${XF}/master` }, off);
    assert.match(refused.error, /Export to Adobe Target is disabled/);
    assert.match(refused.error, /NEXT: Stop/);
  } finally { await off.close(); }
  const social = await call("aem_preview", { action: "export_target", page: `${XF}/social` });
  assert.match(social.errors[0], /Only web variations can be exported/);
  assert.equal(social.previewId, undefined);
  assert.match((await call("aem_preview", { action: "export_target", page: XF })).errors[0], /Give the path of one of its variations/);
  assert.match((await call("aem_preview", { action: "export_target", page: PAGE })).error, /Only Experience Fragment variations/);

  // A fragment whose folders carry no Target configuration: warned about in the preview, refused by AEM.
  await write({ action: "create_xf", parent: "/content/experience-fragments/wknd/plain", title: "Unconfigured", template: XF_TEMPLATE });
  const preview = await call("aem_preview", { action: "export_target", task: "lean", page: "/content/experience-fragments/wknd/plain/unconfigured/master" });
  assert.equal(preview.targetSettings, null);
  assert.match(preview.warnings.join(" "), /No Adobe Target cloud configuration/);
  assert.match(preview.warnings.join(" "), /not published/);
  const failed = await call("aem_apply", { previewId: preview.previewId });
  assert.match(failed.error, /No Adobe Target configuration applies/);
  const receipts = await call("aem_read", { view: "receipts", task: "lean" });
  assert.ok(receipts.some(r => r.kind === "export" && r.error));
});

test("publishing goes through the same preview and is off unless enabled", async () => {
  const preview = await call("aem_preview", { action: "publish", page: PAGE });
  assert.equal(preview.would, "Activate");
  assert.ok(!posts().some(r => r.path === "/bin/replicate.json"));
  const published = await call("aem_apply", { previewId: preview.previewId });
  assert.equal(published.done, "Activate");
  assert.deepEqual([published.status, published.accepted, published.applied], ["unverified", true, false]);
  assert.match(published.next, /not proof the page is live/);
  assert.match((await call("aem_preview", { action: "publish", page: PAGE }, readOnly)).error, /Publishing is disabled/);
});

test("aem_check reports errors, asserts and returns markup", async () => {
  const check = await call("aem_check", { page: PAGE, expect: [{ selector: "body" }] });
  assert.equal(check.ok, true);
  assert.equal(check.assertions, 1);
  const html = await call("aem_check", { page: PAGE, selector: "body" });
  assert.match(html.html, /^<body>/);
  const both = await call("aem_check", { page: PAGE, selector: "body", expect: [{ selector: "body" }] });
  assert.ok(both.ok && both.html);
  assert.match((await call("aem_check", { page: PAGE, expect: [{ selector: "" }] })).error, /Check expect/);
});

test("aem_visual renders, mocks up without saving and compares", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const render = await client.callTool({ name: "aem_visual", arguments: { page: PAGE, selector: "body", widths: [390] } });
  const captured=JSON.parse(render.content[0].text);
  assert.equal(render.content.filter(c => c.type === "image").length, captured.length);
  const [report] = JSON.parse(render.content[0].text);
  assert.ok(report.captureId && report.width === 390);
  const mark = posts().length;
  const mockup = await client.callTool({ name: "aem_visual", arguments: { page: PAGE, selector: "body", widths: [390], baseline: true, preview: [{ selector: "body", styles: { color: "#003b70" } }] } });
  assert.equal(mockup.content.filter(c => c.type === "image").length, 2);
  assert.equal(posts().length, mark);
  const ids = JSON.parse(mockup.content[0].text).map(r => r.captureId);
  const compared = await call("aem_visual", { action: "compare", reference: ids[0], actual: ids[1] });
  assert.equal(typeof compared.error, "number");
  assert.match((await call("aem_visual", { action: "compare", reference: ids[0] })).error, /needs reference, actual/);
});

const kids = path => Object.keys(aem.get(path)).filter(key => typeof aem.get(path)[key] === "object" && !Array.isArray(aem.get(path)[key]));
const SIDE = `${PAGE}/jcr:content/root/container/container_223059690`;

test("a component moves within its container and to another one, with AEM's own move, and back", async () => {
  await write({ action: "add", page: PAGE, parent: "root/container/container", components: [
    { type: "title", name: "arr_a", fields: { "jcr:title": "A" } }, { type: "title", name: "arr_b", fields: { "jcr:title": "B" } }] });
  const start = kids(MAIN);
  assert.deepEqual(start.slice(-2), ["arr_a", "arr_b"]);

  // Reorder in place: no move request, only Sling's order.
  let mark = posts().length;
  const preview = await call("aem_preview", { action: "move", task: "lean", page: PAGE, section: "root/container/container/arr_b", options: { before: "arr_a" } });
  assert.equal(posts().length, mark);
  assert.deepEqual([preview.moves, preview.to, preview.position], [`${MAIN}/arr_b`, `${MAIN}/arr_b`, "before arr_a"]);
  assert.equal(preview.fingerprint, undefined);
  const reordered = await call("aem_apply", { previewId: preview.previewId });
  assert.ok(reordered.applied && reordered.readback.ok, JSON.stringify(reordered));
  assert.deepEqual(kids(MAIN).slice(-2), ["arr_b", "arr_a"]);
  assert.deepEqual(posts().slice(mark).map(r => new URLSearchParams(r.body).get(":order")), ["before arr_a"]);
  assert.match(reordered.next, /undo with the receipt id moves it back/);

  // To another container, where a component of that name already exists.
  await write({ action: "add", page: PAGE, parent: "root/container/container", components: [{ type: "title", name: "title_moving", fields: { "jcr:title": "Moving" } }] });
  mark = posts().length;
  const moved = await write({ action: "move", page: PAGE, section: "root/container/container/title_moving", parent: "root/container/container_223059690", options: { before: "sharing" } });
  assert.equal(moved.to, `${SIDE}/title_moving`);
  assert.equal(aem.get(MAIN).title_moving, undefined);
  assert.equal(aem.get(SIDE).title_moving["jcr:title"], "Moving");
  assert.equal(kids(SIDE)[kids(SIDE).indexOf("title_moving") + 1], "sharing");
  const request = new URLSearchParams(posts().slice(mark).find(r => r.body.includes("%3Aoperation=move")).body);
  assert.equal(request.get(":dest"), `${SIDE}/title_moving`);

  // A name the destination already has gets a suffix instead of overwriting.
  const clash = await call("aem_preview", { action: "move", task: "lean", page: PAGE, section: "root/container/container/title", parent: "root/container/container_223059690" });
  assert.deepEqual([clash.to, clash.position], [`${SIDE}/title_1`, "last"]);

  const receipt = (await call("aem_read", { view: "receipts", task: "lean" })).filter(r => r.kind === "move").pop();
  assert.deepEqual(receipt.moved, { from: `${MAIN}/title_moving`, to: `${SIDE}/title_moving` });
  const back = await write({ action: "undo", receiptId: receipt.id });
  assert.equal(back.to, `${MAIN}/title_moving`);
  assert.equal(aem.get(SIDE).title_moving, undefined);
  assert.equal(kids(MAIN).at(-1), "title_moving");
});

test("a move is refused when it cannot work, and when the page changed after the preview", async () => {
  const move = args => call("aem_preview", { action: "move", task: "lean", page: PAGE, ...args });
  assert.match((await move({ section: "root/container/container/arr_a" })).error, /needs parent .* options\.before/);
  assert.match((await move({ section: "root/container/container", parent: "root/container/container/contentfragment" })).error, /cannot be moved into itself/);
  assert.match((await move({ section: "root/container/container/nosuch", options: { before: "arr_a" } })).error, /Component not found/);
  const unknown = await move({ section: "root/container/container/arr_a", options: { before: "nosuch" } });
  assert.match(unknown.errors[0], /'nosuch' is not a component in/);
  assert.equal(unknown.previewId, undefined);
  assert.match((await move({ section: "root/container/container/arr_a", parent: "root/container/image" })).errors[0], /is not a container/);
  const notAllowed = await move({ section: "root/container/container/contentfragment", parent: "root/container/container_223059690" });
  assert.match(notAllowed.errors[0], /wknd\/components\/contentfragment is not allowed in this container\. Allowed: .*wknd\/components\/title/);
  assert.equal(notAllowed.previewId, undefined);
  assert.match((await call("aem_preview", { action: "move", page: PAGE, section: "root/container/container/arr_a", options: { before: "arr_b" } }, readOnly)).error, /not writable|outside|allowed/i);

  const stale = await move({ section: "root/container/container/arr_a", options: { before: "arr_b" } });
  aem.get(MAIN).arr_a["jcr:title"] = "Edited by an author";
  const mark = posts().length;
  assert.match((await call("aem_apply", { previewId: stale.previewId })).error, /changed since preview/);
  assert.equal(posts().length, mark);
});

test("a component is removed after a preview, AEM keeps a page version, and undo puts it back in place", async () => {
  const section = "root/container/container/arr_b";
  const before = JSON.stringify(aem.get(`${MAIN}/arr_b`));
  const order = kids(MAIN);
  const mark = posts().length;
  const preview = await call("aem_preview", { action: "remove", task: "lean", page: PAGE, section });
  assert.equal(posts().length, mark);
  assert.deepEqual([preview.removes, preview.type], [`${MAIN}/arr_b`, "wknd/components/title"]);
  const removed = await call("aem_apply", { previewId: preview.previewId });
  assert.ok(removed.applied && removed.readback.ok, JSON.stringify(removed));
  assert.equal(aem.get(`${MAIN}/arr_b`), undefined);
  assert.deepEqual(aem.versions[PAGE], [removed.versionSaved]);
  assert.match(removed.next, /undo with the receipt id puts it back/);

  const restored = await write({ action: "undo", receiptId: removed.receipt.id });
  assert.ok(restored.readback.ok, JSON.stringify(restored));
  assert.deepEqual(kids(MAIN), order);
  const strip = text => text.replace(/"jcr:(created|lastModified)(By)?":"[^"]*",?/g, "");
  assert.equal(strip(JSON.stringify(aem.get(`${MAIN}/arr_b`))), strip(before));

  // A container goes with everything in it, and the preview says so. No page version is not a reason to refuse.
  const whole = await call("aem_preview", { action: "remove", task: "lean", page: PAGE, section: "root/container/container/contentfragment" });
  assert.match(whole.warnings[0], /also removes the \d+ component/);
  aem.faults.noVersions = true;
  const unversioned = await write({ action: "remove", page: PAGE, section: "root/container/container/arr_a" });
  delete aem.faults.noVersions;
  assert.equal(unversioned.versionSaved, null);
  assert.equal(aem.get(`${MAIN}/arr_a`), undefined);
  assert.match((await call("aem_preview", { action: "remove", page: PAGE, section: "root" })).error, /page's root/);
  assert.match((await call("aem_preview", { action: "remove", page: PAGE })).error, /Missing: section/);
});

test("a fragment gets the Adobe Target settings of one that already exports, then exports", async () => {
  const fresh = "/content/experience-fragments/wknd/plain/unconfigured";
  const props = args => call("aem_preview", { action: "properties", task: "lean", ...args });
  assert.match((await props({ page: `${fresh}/master`, options: { targetFrom: XF } })).error, /belong on the fragment or its folder, not on a variation\. Use .*unconfigured\./);
  assert.match((await props({ page: fresh, options: { targetFrom: "/content/experience-fragments/wknd/plain" } })).error, /No Adobe Target settings found/);

  // Given a variation as the source, its fragment's settings are used, without the record of that variation's own export.
  const preview = await props({ page: fresh, options: { targetFrom: `${XF}/master` } });
  assert.ok(preview.previewId, JSON.stringify(preview));
  const text = JSON.stringify(preview);
  assert.match(text, /testandtarget\/wknd/);
  assert.match(text, /cq:adobeTargetExportFormat/);
  assert.doesNotMatch(text, /exportedToTarget/);
  const applied = await call("aem_apply", { previewId: preview.previewId });
  assert.ok(applied.applied, JSON.stringify(applied));
  assert.deepEqual(aem.get(`${fresh}/jcr:content`)["cq:cloudserviceconfigs"], ["/etc/cloudservices/testandtarget/wknd"]);

  const exported = await write({ action: "export_target", page: `${fresh}/master` });
  assert.equal(exported.done, "export in Adobe Target");
});

test("nothing the tools said names an operation the model cannot call", () => {
  const leaked = seen.map(text => text.match(UNKNOWN_TOOL)?.[0]).filter(Boolean);
  assert.deepEqual([...new Set(leaked)], []);
});

test("approval IDs are session-local, bounded, consumed on failure and expire at ten minutes", async t => {
  const { Previews } = await import("../dist/previews.js");
  const first = new Previews(), other = new Previews();
  const make = () => first.offer("change", {}, async () => { throw Error("Interrupted"); }).previewId;
  const clock = t.mock.method(Date, "now", () => 100);
  const oldest = make();
  for (let i = 0; i < 16; i++) make();
  assert.throws(() => first.take(oldest), /expired/);
  const id = make();
  assert.throws(() => other.take(id), /expired/);
  await assert.rejects(first.take(id).apply(), /Interrupted/);
  assert.throws(() => first.take(id), /already used/);
  const expired = make();
  clock.mock.mockImplementation(() => 600100);
  assert.throws(() => first.take(expired), /expired/);
});

test("changing a variation template after approval cannot silently change the fragment type", async () => {
  const shown = await call("aem_preview", { action: "create_xf", parent: XF_FOLDER, title: "Variant race", template: XF_TEMPLATE });
  assert.ok(shown.previewId);
  const initial = aem.get(XF_TEMPLATE + "/initial/jcr:content");
  const oldType = initial["cq:xfVariantType"];
  const count = posts().length;
  try {
    initial["cq:xfVariantType"] = "facebook";
    const rejected = await call("aem_apply", { previewId: shown.previewId });
    assert.match(rejected.error, /changed since preview/);
    assert.equal(posts().length, count);
  } finally { initial["cq:xfVariantType"] = oldType; }
});

test("filtered detail retains policy membership and executable choices", async () => {
  const type = "wknd/components/title", other = "wknd/components/text", container = "root/container/container";
  const inv = await call("aem_inventory", { page: PAGE, container, types: [type, "example/unavailable"] });
  const [where] = inv.containers;
  assert.ok(inv.allowedSets[where.allowedSet].includes(other));
  assert.equal(inv.components[other], undefined);
  assert.equal(where.availability[type], "allowed and deployed");
  assert.equal(where.availability["example/unavailable"], "not listed");
  for (const { options } of inv.stylePolicies[where.stylePolicy[type]].styles) {
    for (const { input } of options) {
      const preview = await call("aem_preview", { action: "add", page: PAGE, parent: container,
        components: [{ type, fields: { "jcr:title": "Sample" }, styles: [input] }] });
      assert.ok(preview.previewId, JSON.stringify(preview));
      assert.equal(preview.review.visual, "pending");
    }
  }
});

test("invalid roots appear before authoring", async () => {
  const c = await connect({ AEM_ALLOWED_ROOTS: "x/content/demo,/content/sandbox" });
  try {
    const info = await call("aem_info", {}, c);
    assert.deepEqual(info.writableRoots, ["/content/sandbox"]);
    assert.match(info.rootWarnings[0], /AEM_ALLOWED_ROOTS entry 1/);
  } finally { await c.close(); }
});

test("full review covers the footer, styled runs and failed checks without writing", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE), mark = posts().length;
  page.testHtml = `<!doctype html><style>
    body{height:100vh;margin:0} main{height:1600px} article{width:120px} em{font-weight:800}
    @media(max-width:800px){input{width:35px} article div{width:500px}}
    </style><main><p>Before <em>accent</em></p><article><div>Example</div></article>
    <input placeholder="Enter a long phrase" value="secret"><input type=password><button class="cmp-button">Next</button></main>
    <footer id="end" style="height:160px;background:red">[address] <a href="#">Read</a>
      <a href="#end">Self</a><a id="other" href="#elsewhere">Jump</a><span id="elsewhere">Target</span></footer>`;
  try {
    const check = await call("aem_check", { page: PAGE, expect: [{ selector: "main a[href]" }] });
    assert.equal(check.ok, false);
    const rendered = await client.callTool({ name: "aem_visual", arguments: { page: PAGE, options: {
      design: [{ width: 1440, selector: "em", expected: { fontWeight: 400, fontStyle: "italic" } }] } } });
    assert.ok(!rendered.isError, rendered.content[0].text);
    const rows = JSON.parse(rendered.content[0].text);
    assert.deepEqual(rows.map(r => r.width), [1440,768,390,320]);
    assert.doesNotMatch(rendered.content[0].text, /secret/);
    const { PNG } = await import("pngjs");
    for (const [i, row] of rows.entries()) {
      const png = PNG.sync.read(Buffer.from(rendered.content[i+1].data, "base64"));
      assert.ok(png.height >= 1760 && png.height === row.coverage.height);
      assert.deepEqual([...png.data.slice(-png.width*4, -png.width*4+3)], [255,0,0]);
      assert.ok(row.textStyles.some(t => t.fontStyle === "italic" && t.fontWeight === "800"));
      assert.equal(row.review.status, "needs revision");
      assert.equal(row.review.markup.ok, false);
      const issues = row.review.issues.join(" ");
      for (const flag of [/password/,/placeholder copy/,/button action/,/link destination/]) assert.match(issues, flag);
      assert.equal(row.review.issues.filter(issue => issue.includes("targeting its own section")).length, 1);
      if (i) { assert.match(issues, /overflow/); assert.match(issues, /clipped/); }
    }
    assert.equal(rows[0].review.design[0].differences.length, 1);
    assert.equal(rows[0].review.design[0].differences[0].actual, 800);
    assert.deepEqual(rows[1].review.design, []);
    assert.equal(posts().length, mark);
  } finally { delete page.testHtml; }
});

test("tall page tiles and explicit crops retain distinct coverage", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  page.testHtml = '<style>body{margin:0;height:900px}</style><main style="height:12050px"></main><footer style="height:70px">End</footer>';
  try {
    const render = selector => call("aem_visual", { page: PAGE, selector, widths:[320], options:{images:false} });
    const [full] = await render("body");
    assert.deepEqual(full.tiles.map(t => [t.y,t.height]), [[0,12000],[12000,120]]);
    const [crop] = await render("footer");
    assert.equal(crop.coverage.scope, "section");
    assert.equal(crop.coverage.height, 70);
    assert.equal(crop.review, undefined);
  } finally { delete page.testHtml; }
});

test("word-level comparisons catch nested font changes, split words and narrow text", {skip:!process.env.AEM_CHROME_PATH}, async()=>{
  const page=aem.get(PAGE);
  page.testHtml='<style>h1{font-weight:700}span{font-weight:400}p{width:64px;overflow-wrap:anywhere}</style>'+
    '<h1>First <span>Second</span></h1><p>'+("information ".repeat(12))+"</p>";
  try {
    const r=await call("aem_visual",{page:PAGE,widths:[1440],options:{images:false,
      design:[{width:1440,selector:"h1",word:"Second",expected:{fontWeight:700}}]}},readOnly);
    assert.deepEqual(r.map(x=>x.width),[1440,768,390,320]);
    assert.equal(r[0].review.design[0].differences[0].actual,400);
    assert.ok(r[0].review.emphasis.length);
    assert.deepEqual(r[0].review.evidence.widthsCaptured,[1440,768,390,320]);
    assert.match(r[3].review.issues.join(),/Narrow text column/);
    assert.match(r[3].review.issues.join(),/Word split/);
    assert.equal(r[0].review.evidence.verifiedSaves,0);
  } finally {delete page.testHtml;}
});

test("a saved design keeps its targets and receipts when a later call requests desktop only", {skip:!process.env.AEM_CHROME_PATH}, async()=>{
  const fresh=await connect({AEM_ALLOWED_ROOTS:"/content/wknd"});
  const page=aem.get(PAGE);
  const title=MAIN+"/qa_heading";
  try {
    page.testHtml='<h1 class="cmp-title"><span class="cmp-title__text">Unexpected</span></h1>';
    const preview=await call("aem_preview",{action:"add",page:PAGE,task:"check",parent:"root/container/container",
      components:[{type:"title",name:"qa_heading",title:"Intended"}],expect:[{selector:"h1"}],
      options:{design:[{width:1440,selector:"h1",expected:{fontSize:60}}]}},fresh);
    assert.equal(preview.review.designTargets,1);
    const result=await call("aem_apply",{previewId:preview.previewId},fresh);
    assert.equal(result.applied,true);
    assert.equal(result.review.status,"needs revision");
    assert.ok(result.parity.issues.some(x=>x.includes("qa_heading")));
    assert.equal(result.saves.verifiedSaves,1);
    const r=await call("aem_visual",{page:PAGE,widths:[1440],options:{images:false}},fresh);
    assert.deepEqual(r.map(x=>x.width),[1440,768,390,320]);
    assert.equal(r[0].review.design[0].differences[0].property,"fontSize");
    assert.deepEqual(r[0].review.evidence.receiptIds,[result.receipt.id]);
    assert.equal(r[0].review.markup.parity.status,"needs revision");
    assert.ok(aem.get(title));
  }finally{
    delete page.testHtml;
    delete aem.get(MAIN).qa_heading;
    await fresh.close();
  }
});
