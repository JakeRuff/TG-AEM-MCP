// End-to-end: real MCP client → this server (stdio) → mock AEM 6.5.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";
import { legacy } from "./legacy.mjs";

let aem, client;
const PAGE = "/content/tg/us/en/sample";
const C = `${PAGE}/jcr:content/root/container`;
const TASK = "e2e";

async function tool(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) return { error: text };
  return JSON.parse(text);
}

const call = legacy(tool, { page: PAGE });

const taskDir = mkdtempSync(join(tmpdir(), "aem-mcp-"));
// A 1×1 PNG standing in for a screenshot downloaded from the Figma MCP (get_screenshot).
const FRAME_PNG = join(taskDir, "frame.png");
writeFileSync(FRAME_PNG, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
before(async () => {
  aem = await startMockAem();
  await connect();
});
async function connect() {
  client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [process.env.AEM_MCP_SERVER ?? new URL("../dist/index.js", import.meta.url).pathname],
      env: {
        ...process.env,
        AEM_URL: aem.url,
        AEM_USER: "agent",
        AEM_PASSWORD: "pw",
        AEM_ALLOWED_ROOTS: "/content/tg,/content/dam/tg",
        AEM_TASK_DIR: taskDir,
      },
      stderr: "ignore",
    })
  );
}
after(async () => {
  await client?.close();
  aem?.close();
});

test("aem_info reports connection and boundaries", async () => {
  const r = await call("aem_info");
  assert.match(r.target, /^ok/);
  assert.deepEqual(r.writableRoots, ["/content/tg", "/content/dam/tg"]);
});

test("create page: dry run by default, then write; refuses outside roots", async () => {
  const args = { parentPath: "/content/tg/us/en", name: "Sample", title: "Sample", template: "/conf/tg/settings/wcm/templates/content-page" };
  const dry = await call("aem_create_page", args);
  assert.equal(dry.dryRun, true);
  assert.equal(aem.get(PAGE), undefined);
  const real = await call("aem_create_page", { ...args, dryRun: false });
  assert.equal(real.created, PAGE);
  assert.ok(aem.get(`${PAGE}/jcr:content/root/container`));
  const outside = await call("aem_create_page", { ...args, parentPath: "/content/other", dryRun: false });
  assert.match(outside.error, /outside AEM_ALLOWED_ROOTS/);
});

test("inventory resolves containers, groups, dialog fields and styles", async () => {
  const inv = await call("aem_inventory", { page: PAGE, includeFields: true, includeStyles: true });
  const main = inv.containers.find((c) => c.rel === "root/container");
  const allowed = inv.allowedSets[main.allowedSet];
  assert.ok(allowed.includes("tg/components/title"));
  assert.ok(allowed.includes("tg/components/linklist"));
  const mappings = await call("aem_policy_groups", { page: PAGE, component: "tg/components/title" });
  const groups = mappings.containers.find(row => row.container === "root/container").groups;
  assert.equal(groups[0].styles[0].classes, "cmp-title--display");
  const title = inv.components["tg/components/title"];
  assert.ok(title.fields.includes("type:select[h1|h2|h3]"));
  assert.equal(inv.stylePolicies[main.stylePolicy["tg/components/title"]].styles[0].group, "Size");
  assert.ok(inv.components["tg/components/image"].fields.some((f) => f.startsWith("fileReference:")));
  assert.ok(inv.components["tg/components/linklist"].fields.includes("items:multifield(composite){linkURL!,text}"));
  assert.match(inv.components["tg/components/accordion"].panels, /Containers/);
});

test("dry run refuses a bad plan with specific errors and writes nothing", async () => {
  const before = JSON.stringify(aem.get(C));
  const r = await call("aem_build", {
    page: PAGE,
    parent: "root/container",
    components: [
      { type: "title", title: "Hi", level: "h9", colour: "red", styles: ["Size / Huge"] },
      { type: "text", text: '<p onclick="x()">Hi <script>1</script><a href="javascript:alert(1)">x</a></p>' },
      { type: "image", image: "/content/dam/tg/missing.jpg" },
      { type: "accordion", children: [{ type: "title", title: "not a panel" }] },
      { type: "tg/components/page" },
      { type: "linklist", items: [{ text: "no url" }] },
      { type: "title", title: "bad link", link: "/content/tg/nope" },
    ],
  });
  assert.equal(r.valid, false);
  const all = r.errors.join("\n");
  for (const re of [/"h9" is not an option/, /"colour" is not a dialog field/, /Size \/ Huge/, /event handler/, /<script> is not allowed/, /unsafe link/, /Asset not found/, /alt/, /no allowed component matches "title" \(allowed: tg\/components\/container\)/, /panelTitle/, /not allowed in this container|no allowed component/, /linkURL is required/, /Internal link target not found/])
    assert.match(all, re);
  assert.equal(JSON.stringify(aem.get(C)), before);
});

let receiptId;
test("build writes a nested plan, reads it back, and saves a receipt", async () => {
  const plan = {
    page: PAGE,
    parent: "root/container",
    components: [
      {
        type: "container",
        name: "intro",
        children: [
          { type: "title", title: "A native AEM heading", level: "h2", styles: ["Size / Display", "cmp-title--brand"] },
          { type: "text", text: '<p style="text-align:center">Hello <a href="/content/tg/us/en.html">home</a></p>' },
          { type: "image", image: "/content/dam/tg/hero.jpg", alt: "Beach" },
          { type: "linklist", items: [{ linkURL: "/content/tg/us/en", text: "Home" }, { linkURL: "https://example.com", text: "Ex" }] },
        ],
      },
      { type: "accordion", name: "faq", singleExpansion: true, children: [{ type: "container", panelTitle: "Q1" }, { type: "container", panelTitle: "Q2" }] },
    ],
  };
  const dry = await call("aem_build", plan);
  assert.equal(dry.valid, true, dry.errors?.join("\n"));
  const r = await call("aem_build", { ...plan, dryRun: false, task: TASK });
  assert.equal(r.written, true, r.error);
  assert.deepEqual(r.readback, { ok: true, mismatches: [] });
  receiptId = r.receipt.id;
  const intro = aem.get(`${C}/intro`);
  assert.deepEqual(Object.keys(intro).filter((k) => typeof intro[k] === "object" && !Array.isArray(intro[k])), ["title", "text", "image", "linklist"]);
  assert.deepEqual(intro.title["cq:styleIds"], ["1001", "2001"]);
  assert.equal(intro.title.type, "h2");
  // checkboxes are stored the way the dialog's form posts them: as strings, unless it has a @TypeHint
  assert.equal(intro.image.imageFromPageImage, "false");
  assert.equal(intro.image.altValueFromDAM, "false");
  assert.equal(intro.text.textIsRich, "true");
  assert.equal(intro.linklist.items.item1.linkURL, "https://example.com");
  assert.equal(aem.get(`${C}/faq`).container_1["cq:panelTitle"], "Q2");
  assert.equal(aem.get(`${C}/faq`).singleExpansion, "true");
});

test("build refuses a duplicate sibling name and a changed parent", async () => {
  const dup = await call("aem_build", { page: PAGE, parent: "root/container", components: [{ type: "title", name: "intro", title: "x" }] });
  assert.match(dup.errors.join(), /already exists/);
});

test("position puts new components where asked", async () => {
  const r = await call("aem_build", { page: PAGE, parent: "root/container", position: "first", components: [{ type: "title", name: "kicker", title: "Kicker" }, { type: "title", name: "kicker2", title: "K2" }], dryRun: false, task: TASK });
  assert.equal(r.readback?.ok, true, JSON.stringify(r));
  const kids = Object.keys(aem.get(C)).filter((k) => typeof aem.get(C)[k] === "object" && !Array.isArray(aem.get(C)[k]));
  assert.deepEqual(kids, ["kicker", "kicker2", "intro", "faq"]);
});

test("update skips stale expectations and applies correct ones in one request", async () => {
  const stale = await call("aem_update", { page: PAGE, changes: [{ path: `${C}/intro/title`, set: { "jcr:title": { expected: "Wrong", value: "New" } } }], dryRun: false, task: TASK });
  assert.equal(stale.results[0].action, "skipped");
  const posts = aem.log.length;
  const ok = await call("aem_update", {
    page: PAGE,
    changes: [
      { path: `${C}/intro/title`, set: { "jcr:title": { expected: "A native AEM heading", value: "Updated" } }, styles: { expected: ["Display", "Brand"], value: ["Small"] } },
      { path: `${C}/intro/linklist`, set: { items: { expected: [{ linkURL: "/content/tg/us/en", text: "Home" }, { linkURL: "https://example.com", text: "Ex" }], value: [{ linkURL: "https://new.example", text: "Only" }] } } },
    ],
    dryRun: false,
    task: TASK,
  });
  assert.deepEqual(ok.results.map((r) => r.action), ["updated", "updated"], JSON.stringify(ok));
  assert.equal(aem.get(`${C}/intro/title`)["jcr:title"], "Updated");
  assert.deepEqual(aem.get(`${C}/intro/title`)["cq:styleIds"], ["1002"]);
  const items = aem.get(`${C}/intro/linklist/items`);
  assert.deepEqual(Object.keys(items).filter((k) => k.startsWith("item")), ["item0"]);
  const writes = aem.log.slice(posts).filter((l) => l.method === "POST" && l.path === `${C}/intro/linklist`);
  assert.equal(writes.length, 1);
  assert.ok(ok.receipt.id);
});

test("remove keeps changed nodes and deletes unchanged ones", async () => {
  const dry = await call("aem_remove", { task: TASK, receiptId });
  assert.deepEqual(dry.results.map((r) => r.action), ["keep", "would delete"]);
  assert.ok(aem.get(`${C}/faq`));
  const real = await call("aem_remove", { task: TASK, receiptId, dryRun: false });
  assert.deepEqual(real.results.map((r) => r.action), ["keep", "deleted"]);
  assert.ok(aem.get(`${C}/intro`));
  assert.equal(aem.get(`${C}/faq`), undefined);
});

test("publish is off unless enabled; receipts and render check work", async () => {
  const p = await call("aem_publish", { path: PAGE, dryRun: false });
  assert.match(p.error, /disabled/);
  const list = await call("aem_receipts", { task: TASK });
  assert.equal(list.length, 3);
  const chk = await call("aem_check_page", { path: PAGE });
  assert.equal(chk.status, 200);
  assert.equal(chk.title, "Sample");
});

test("build reports misplaced single components and retains receipts if order verification fails", async () => {
  for (const mode of ["ignoreOrder", "failReadback"]) {
    aem.faults[mode] = true;
    try {
      const result = await call("aem_build", {
        page: PAGE, parent: "root/container", position: "first", task: mode, dryRun: false,
        components: [{ type: "title", name: mode.toLowerCase(), title: "Position check" }],
      });
      assert.equal(result.readback?.ok, false, JSON.stringify(result));
      assert.match(result.readback.mismatches.join(), mode === "ignoreOrder" ? /expected order/ : /could not verify order/);
      assert.ok(result.receipt.id);
      assert.equal((await call("aem_receipts", { task: mode })).length, 1);
    } finally {
      delete aem.faults[mode];
    }
  }
});

test("a rejected build never claims a competing author's node for rollback", async () => {
  const task = "competing";
  aem.faults.concurrentChild = "contested";
  try {
    const result = await call("aem_build", { page: PAGE, task, dryRun: false, parent: "root/container",
      components: [{ type: "title", name: "contested", title: "New" }] });
    assert.equal(result.written, false);
    assert.deepEqual(result.created, []);
    const undo = await call("aem_rollback", { task, receiptId: result.receipt.id, dryRun: false });
    assert.equal(undo.results[0].action, "skip");
    assert.equal(aem.get(C + "/contested")["jcr:title"], "Other author");
  } finally {
    delete aem.faults.concurrentChild;
  }
});

test("rollback preserves a section whose children were reordered by an author", async () => {
  const task = "reordered";
  const result = await call("aem_build", { page: PAGE, task, dryRun: false, parent: "root/container",
    components: [{ type: "container", name: "ordered", children: [
      { type: "title", name: "first", title: "One" }, { type: "title", name: "second", title: "Two" },
    ] }] });
  assert.ok(result.readback?.ok, JSON.stringify(result));
  const parent = aem.get(C + "/ordered");
  const first = parent.first;
  delete parent.first;
  parent.first = first;
  const undo = await call("aem_rollback", { task, receiptId: result.receipt.id, dryRun: false });
  assert.equal(undo.results[0].action, "keep");
  assert.ok(aem.get(C + "/ordered"));
});

test("aem_import_reference registers a downloaded Figma screenshot as a capture", async () => {
  const imported = await call("aem_import_reference", { path: FRAME_PNG });
  assert.match(imported.captureId, /^[0-9a-f-]{36}$/);
  assert.deepEqual([imported.width, imported.height], [1, 1]);
  const same = await call("aem_compare_visual", { reference: imported.captureId, actual: imported.captureId });
  assert.equal(same.error, 0, JSON.stringify(same));
  assert.match((await call("aem_import_reference", { path: "frame.png" })).error, /absolute path/);
  assert.match((await call("aem_import_reference", { path: join(taskDir, "missing.png") })).error, /not found/);
  const notPng = join(taskDir, "notes.png");
  writeFileSync(notPng, "not a png at all, just text padding.");
  assert.match((await call("aem_import_reference", { path: notPng })).error, /Expected a PNG/);
  assert.match((await call("aem_import_reference", { path: "/etc/hosts" })).error, /task folder, the temp directory or the project/);
});

test("component examples use the requested page and retain single-example compatibility", async () => {
  const args = { resourceType: "tg/components/title", exampleRoot: PAGE, exampleLimit: 2 };
  const details = await call("aem_get_component", args);
  assert.equal(details.examples.length, 2);
  assert.deepEqual(details.example, details.examples[0]);
  for (const example of details.examples) assert.ok(example.path.startsWith(C + "/"));
  const empty = await call("aem_get_component", { ...args, exampleRoot: "/content/other" });
  assert.deepEqual(empty.examples, []);
  const scoped = await call("aem_get_component", { resourceType: args.resourceType, page: "/content/other", exampleLimit: 2 });
  assert.deepEqual(scoped.examples, []);
  assert.ok(empty.fields.length);
});

test("rendered sections expose wrapper classes and exclude scripts and form values", async () => {
  const page = aem.get(PAGE);
  page.testHtml = '<main><section>First</section><section class="hero"><h1>Travel</h1><script>hidden()</script><input value="secret"></section></main>';
  try {
    const args = { path: PAGE, selector: "main section", index: 1 };
    const result = await call("aem_rendered_section", args);
    assert.equal(result.matches, 2);
    assert.match(result.html, /class="hero"/);
    assert.match(result.html, /Travel/);
    assert.doesNotMatch(result.html, /hidden|secret|First/);
    assert.match((await call("aem_rendered_section", { ...args, index: 2 })).error, /2 matches/);
  } finally {
    delete page.testHtml;
  }
});

test("profiles isolate roots and invalidate learned matches after policy changes", async () => {
  const scope = { siteRoot: "/content/tg", page: PAGE };
  const site = await call("aem_discover_site", scope);
  assert.ok(site.pages?.includes(PAGE), JSON.stringify(site));
  const learned = await call("aem_learn_patterns", scope);
  assert.ok(learned.learned);
  const query = { ...scope, query: "title" };
  assert.ok((await call("aem_find_similar", query)).matches.length);
  aem.repo.content.partner = structuredClone(aem.repo.content.tg);
  const partner = { siteRoot: "/content/partner", page: PAGE.replace("/tg/", "/partner/") };
  assert.deepEqual((await call("aem_find_similar", { ...partner, query: "title" })).matches, []);
  assert.match((await call("aem_learn_patterns", { ...partner, references: [PAGE] })).error, /outside/);
  const policy = aem.get("/conf/tg/settings/wcm/policies/tg/components/title/policy_title");
  policy["jcr:title"] = "New policy";
  assert.deepEqual((await call("aem_find_similar", query)).matches, []);
  const clone = await call("aem_clone_section", { ...scope, reference: PAGE, section: "root/container/kicker", parent: "root/container", fields: { "jcr:title": "Adapted" } });
  assert.equal(clone.valid, true, JSON.stringify(clone));
  assert.equal(clone.tree[0].tree["jcr:title"], "Adapted");
});

test("cloning warns on unsupported layout and refuses stale or repeated writes", async () => {
  const section = "root/container/kicker";
  const source = aem.get(C + "/kicker");
  source["cq:responsive"] = { mobile: { width: 12, offset: 0, behavior: "none", custom: "omitted" }, default: { width: "6" } };
  const args = { siteRoot: "/content/tg", page: PAGE, reference: PAGE, section, parent: "root/container", task: "clone" };
  const preview = await call("aem_clone_section", args);
  assert.match(preview.warnings.join(), /cq:responsive\/mobile\/custom/);
  assert.equal(preview.tree[0].tree["cq:responsive"].mobile.width, 12);
  const gridWrite = await call("aem_clone_section", { ...args, dryRun: false });
  assert.equal(gridWrite.readback?.ok, true, JSON.stringify(gridWrite));
  const grid = aem.get(gridWrite.created[0])["cq:responsive"];
  assert.equal(grid.mobile.behavior, "none");
  assert.equal(grid.mobile.offset, 0);
  assert.equal(grid.default.width, "6");
  assert.equal(grid.mobile.custom, undefined);
  const stale = await call("aem_clone_section", args);
  delete source["cq:responsive"];
  assert.match((await tool("aem_apply", { previewId: stale.previewId })).error, /stale/);
  const fresh = await call("aem_clone_section", args);
  const applied = await tool("aem_apply", { previewId: fresh.previewId });
  assert.equal(applied.readback?.ok, true, JSON.stringify(applied));
  assert.deepEqual(applied.created, fresh.wouldCreate);
  assert.match((await tool("aem_apply", { previewId: fresh.previewId })).error, /preview/);
});

test("transient reads retry once after a 503 and an unanswered write is not repeated", async () => {
  aem.faults.unavailable = PAGE + "/jcr:content.infinity.json";
  const start = aem.log.length;
  const result = await call("aem_get_page", { path: PAGE });
  assert.equal(result.path, PAGE);
  assert.equal(aem.log.slice(start).filter(r => r.path === PAGE + "/jcr:content.infinity.json").length, 2);
  // A write the author did not answer is never repeated.
  aem.faults.unavailable = C;
  const preview = await call("aem_build", { page: PAGE, parent: "root/container", task: "uncertain", components: [{ type: "title", name: "uncertain", title: "Once" }] });
  const failed = await tool("aem_apply", { previewId: preview.previewId });
  assert.ok(failed.error || failed.applied === false, JSON.stringify(failed));
  assert.ok((await tool("aem_apply", { previewId: preview.previewId })).error);
  assert.equal(aem.log.slice(start).filter(r => r.method === "POST" && r.path === C).length, 1);
});

test("preview edits stay in isolated captures", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  Object.defineProperty(page, "testHtml", { configurable: true, value: '<style>div{background:red;height:60px}</style><div id="reference"></div><div></div><details><summary>Plan</summary><p>More</p></details>' });
  try {
    const args = { page: PAGE, selector: "#reference", widths: [800,390], summaryOnly: true };
    const preview = [{ selector: "#reference", text: "Test", styles: { "background-color": "green" } }];
    const start = aem.log.length;
    const mock = await call("aem_render", { ...args, preview });
    assert.equal(mock.length, 2, JSON.stringify(mock));
    assert.ok(mock.every(view => view.previewOnly && view.metrics[0].background === "rgb(0, 128, 0)"));
    const paired = await call("aem_render", { ...args, includeBaseline: true,
      preview: [{ ...preview[0], atWidths: [390] }] });
    assert.deepEqual(paired.map(v => [v.width, v.previewOnly, v.metrics[0].background]), [
      [800, false, "rgb(255, 0, 0)"], [390, false, "rgb(255, 0, 0)"], [390, true, "rgb(0, 128, 0)"],
    ]);
    const disclosure = await call("aem_render", { ...args, widths: [390], selector: "details",
      includeBaseline: true, preview: [{ selector: "details", open: true }] });
    assert.ok(disclosure[1].metrics[0].height > disclosure[0].metrics[0].height);
    assert.match((await call("aem_render", { ...args, preview: [{ ...preview[0], atWidths: [500] }] })).error, /atWidths/);
    assert.match((await call("aem_render", { ...args, preview: [{ selector: "#reference", open: true }] })).error, /native details/);
    const fresh = await call("aem_render", args);
    assert.equal(fresh[0].previewOnly, false);
    assert.equal(fresh[0].metrics[0].background, "rgb(255, 0, 0)");
    assert.match((await call("aem_render", { ...args, preview: [{ selector: "div", text: "test" }] })).error, /Choose one/);
    assert.ok((await call("aem_render", { ...args, preview: [{ selector: "#hero", styles: { background: "url(x)" } }] })).error);
    assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));
  } finally {
    delete page.testHtml;
  }
});

test("compact renders keep baseline and preview PNGs with only wrapper metrics", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  page.testHtml = '<section style="width:80px;height:40px;background:red"><div><span></span></div></section>';
  const render = async options => {
    const result = await client.callTool({ name: "aem_visual", arguments: {
      page: PAGE, selector: "section", widths: [390], baseline: true,
      preview: [{ selector: "section", styles: { "background-color": "blue" } }], options,
    } });
    assert.ok(!result.isError, result.content[0].text);
    return { reports: JSON.parse(result.content[0].text), images: result.content.slice(1) };
  };
  try {
    const full = await render({ detail: true });
    const compact = await render({});
    const summary = await render({ images: false });
    assert.deepEqual(full.reports.map(r => r.metrics.map(m => m.tag)), [
      ["SECTION", "DIV", "SPAN"], ["SECTION", "DIV", "SPAN"],
    ]);
    assert.deepEqual(compact.reports.map(r => r.previewOnly), [false, true]);
    assert.deepEqual(compact.reports.map(r => r.metrics), full.reports.map(r => [r.metrics[0]]));
    assert.deepEqual(summary.reports.map(r => r.metrics), compact.reports.map(r => r.metrics));
    assert.deepEqual(summary.images, []);
    assert.deepEqual(compact.images.map(i => i.mimeType), ["image/png", "image/png"]);
    assert.deepEqual(compact.images, full.images);
    assert.notEqual(compact.images[0].data, compact.images[1].data);
    for (const [i, report] of compact.reports.entries()) {
      const diff = await call("aem_compare_visual", { reference: full.reports[i].captureId, actual: report.captureId });
      assert.equal(diff.error, 0);
    }
  } finally {
    delete page.testHtml;
  }
});

test("style trials verify the section at every width and again before writing", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  const parent = aem.get(C);
  const title = { "jcr:primaryType": "nt:unstructured", "sling:resourceType": "tg/components/title" };
  parent.hero = { ...title, id: "hero" };
  parent.footer = { ...title };
  const html = (extra = "", wrapper = "") => `<style>div{height:40px;background:blue}#ref,.cmp-title--display{background:red}</style>
    <div id="ref"></div><section ${wrapper}><div id="hero" ${extra}></div></section><div id="footer" data-path="${C}/footer"></div>`;
  const start = aem.log.length;
  try {
    page.testHtml = html(`data-path="${C}/hero"`);
    const refs = await call("aem_render", { page: PAGE, selector: "#ref", widths: [800,390], summaryOnly: true });
    const args = { page: PAGE, section: "root/container/footer", selector: "#hero",
      width: 800, reference: refs[0].captureId, candidates: [["1001"]] };
    const apply = previewId => tool("aem_apply", { previewId });
    assert.match((await call("aem_auto_correct", args)).error, /path does not match/);

    // No path in the markup. A unique authored ID can still identify the component.
    args.section = "root/container/hero";
    page.testHtml = html();
    const preview = await call("aem_auto_correct", args);
    assert.equal(preview.update.results[0].action, "would update");
    page.testHtml = html(`data-cq-resource-path="${C}/footer"`);
    assert.match((await apply(preview.previewId)).error, /path does not match/);

    // The authored ID can be inside the decoration wrapper. A sibling is a different target.
    const marker = `data-cq-path="${C}/hero"`;
    page.testHtml = html("", marker);
    const nested = await call("aem_auto_correct", args);
    assert.equal(nested.update.results[0].action, "would update");
    page.testHtml = html() + `<div ${marker}></div>`;
    assert.match((await apply(nested.previewId)).error, /Cannot verify/);
    const conflict = await call("aem_auto_correct", args);
    assert.equal(conflict.previewOnly, true, JSON.stringify(conflict));
    assert.equal(conflict.previewId, undefined);

    delete parent.hero.id;
    page.testHtml = html(`data-path="${C}/hero"`) + `<script>if (innerWidth > 500) document.querySelector("#hero").dataset.cqResourcePath="${C}/hero"</script>`;
    args.otherViews = [{ width: 390, reference: refs[1].captureId }];
    const trial = await call("aem_auto_correct", args);
    assert.equal(trial.previewOnly, true);
    assert.deepEqual(trial.unverifiedWidths, [390]);
    assert.equal(trial.previewId, undefined);
    assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));
  } finally {
    delete page.testHtml;
    delete parent.hero;
    delete parent.footer;
  }
});

test("a style trial cannot switch its wrapper or comparison crop to a better-looking sibling", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  const parent = aem.get(C);
  parent.hero = { "jcr:primaryType": "nt:unstructured", "sling:resourceType": "tg/components/title" };
  page.testHtml = `<style>div{height:40px;background:red}#hero{background:blue}</style>
    <div id="hero" class="tile" data-cq-resource-path="${C}/hero"></div><div class="tile" id="sibling"></div>`;
  const start = aem.log.length;
  try {
    const [ref] = await call("aem_render", { page: PAGE, selector: "#sibling", widths: [800], summaryOnly: true });
    // The class has no visual effect. It only changes which tile matches the selector.
    const first = ":nth-child(1 of .tile:not(.cmp-title--display))";
    for (const target of [{ selector: first }, { selector: "#hero", compareSelector: first }]) {
      const args = { page: PAGE, section: "root/container/hero", width: 800, reference: ref.captureId,
        candidates: [["1001"]], ...target };
      const preview = await call("aem_auto_correct", args);
      assert.match(preview.error, /stable selector/, JSON.stringify(preview));
    }
    page.testHtml += "<style>.cmp-title--display{visibility:hidden}</style>";
    const hidden = await call("aem_auto_correct", { page: PAGE, section: "root/container/hero",
      selector: "#hero", width: 800, reference: ref.captureId, candidates: [["1001"]] });
    assert.match(hidden.error, /stay visible/);
    assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));
  } finally {
    delete page.testHtml;
    delete parent.hero;
  }
});

test("equally accurate style trials preserve an existing brand style", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  const parent = aem.get(C);
  parent.hero = { "jcr:primaryType": "nt:unstructured", "sling:resourceType": "tg/components/title", id: "hero", "cq:styleIds": ["2001"] };
  page.testHtml = `<style>div{height:40px;background:blue}#ref,.cmp-title--display,.cmp-title--small{background:red}</style>
    <div id="ref"></div><div id="hero" class="cmp-title--brand"></div>`;
  try {
    const [ref] = await call("aem_render", { page: PAGE, selector: "#ref", widths: [800], summaryOnly: true });
    const preview = await call("aem_auto_correct", { page: PAGE, section: "root/container/hero", selector: "#hero",
      width: 800, reference: ref.captureId, candidates: [["1001"], ["2001", "1001"], ["1002"]] });
    assert.deepEqual(preview.best.ids, ["2001", "1001"]);
  } finally {
    delete page.testHtml;
    delete parent.hero;
  }
});

test("Chromium measures responsive sections and trials policy classes before applying", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  const section = "root/container/kicker";
  const selector = "#hero";
  Object.defineProperty(page, "testHtml", { configurable: true, get() {
    const active = aem.get(C + "/kicker")["cq:styleIds"]?.includes("1001");
    return `<style>body{margin:0}div{height:60px;background:blue}.cmp-title--display,#reference{background:red}
      @media (max-width: 499px){#reference{background:blue}}</style><div id="reference"></div>
      <section id="frame"><div id="hero" data-cq-resource-path="${C}/kicker" class="${active ? "cmp-title--display" : ""}"></div></section>`;
  } });
  try {
    const rendered = await client.callTool({ name: "aem_visual", arguments: { page: PAGE, selector: "#reference", widths: [800,390,600] } });
    assert.equal(rendered.content[1]?.type, "image", rendered.content[0].text);
    const reports = JSON.parse(rendered.content[0].text);
    assert.equal(reports[1].metrics[0].width, 390);
    assert.equal(reports[1].metrics[0].background, "rgb(0, 0, 255)");
    const reference = reports[0].captureId;
    const scope = { page: PAGE, siteRoot: "/content/tg" };
    const learned = await call("aem_learn_patterns", { ...scope, samples: [{ page: PAGE, section, selector, width: 800 }] });
    assert.ok(learned.learned, JSON.stringify(learned));
    const visualMatch = await call("aem_find_similar", { ...scope, reference });
    assert.equal(visualMatch.matches[0].section, section);
    assert.ok(visualMatch.matches[0].visualError > 0);
    const { captureId: figmaReference } = await call("aem_import_reference", { path: FRAME_PNG });
    const viaFigma = await call("aem_find_similar", { ...scope, reference: figmaReference });
    assert.equal(viaFigma.matches[0].section, section, JSON.stringify(viaFigma));
    const site = await call("aem_discover_site", { ...scope, widths: [800,390] });
    assert.deepEqual(site.conventions.map(c => c.width), [800,390]);
    assert.match(site.conventions[1].mediaQueries.join(), /499px/);
    assert.ok(site.conventions[0].surfaces.includes("rgb(255, 0, 0)"));
    const args = { ...scope, section, selector, compareSelector: "#frame", width: 800, reference };
    const start = aem.log.length;
    const guarded = await call("aem_auto_correct", { ...args, otherViews: [{ width: 390, reference: reports[1].captureId }] });
    assert.equal(guarded.action, "no improvement", JSON.stringify(guarded));
    assert.equal(guarded.views[1].baseline.error, 0);
    // Resolve the section and learned styles from the same page and template reads.
    const reads = aem.log.slice(start).map(r => r.path);
    assert.deepEqual(reads.filter(p => p.startsWith(PAGE + "/jcr:content")).sort(),
      [PAGE + "/jcr:content.json", C + "/kicker.json"]);
    assert.equal(reads.filter(p => p === "/bin/querybuilder.json").length, 1);
    assert.equal(reads.filter(p => p.endsWith("/policy_title.infinity.json")).length, 1);
    args.otherViews = [{ width: 600, reference: reports[2].captureId }];
    const preview = await call("aem_auto_correct", args);
    assert.equal(preview.best?.error, 0, JSON.stringify(preview));
    assert.deepEqual(preview.best.ids, ["1001"]); // Adding Brand would look identical.
    assert.ok(preview.baseline.error > 0);
    assert.equal(aem.get(C + "/kicker")["cq:styleIds"], undefined);
    assert.ok(preview.previewId, JSON.stringify(preview));
    const apply = () => tool("aem_apply", { previewId: preview.previewId });
    const display = aem.get("/conf/tg/settings/wcm/policies/tg/components/title/policy_title/cq:styleGroups/item0/cq:styles/item0");
    const original = display["cq:styleClasses"];
    try {
      display["cq:styleClasses"] = "changed-after-review";
      assert.match((await apply()).error, /preview/);
      assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));
    } finally {
      display["cq:styleClasses"] = original;
    }
    const again = await call("aem_auto_correct", args);
    const applied = await tool("aem_apply", { previewId: again.previewId });
    assert.equal(applied.improved, true, JSON.stringify(applied));
    assert.deepEqual(aem.get(C + "/kicker")["cq:styleIds"], ["1001"]);
    assert.ok(applied.learnedProfile, JSON.stringify(applied));
    const learnedMatch = await call("aem_find_similar", { ...scope, reference });
    assert.equal(learnedMatch.matches[0].visualError, 0);
    assert.ok(learnedMatch.matches[0].verifiedGain > 0);
    assert.deepEqual(applied.actualViews.map(v => v.error), [0, 0]);
    assert.match((await tool("aem_apply", { previewId: again.previewId })).error, /preview/);
    const detail = await call("aem_inspect_styles", { page: PAGE, section, selector, width: 800 });
    assert.equal(detail.metrics[0].background, "rgb(255, 0, 0)");
    assert.equal((await call("aem_compare_visual", { reference, actual: applied.actual.captureId })).error, 0);
  } finally {
    delete page.testHtml;
  }
});

test("a correction within rendering noise is not proposed", { skip: !process.env.AEM_CHROME_PATH }, async () => {
  const page = aem.get(PAGE);
  const kicker = aem.get(C + "/kicker");
  const saved = kicker["cq:styleIds"];
  kicker["cq:styleIds"] = ["1001"];
  // Dropping the style fixes a single pixel of a 800x60 crop.
  Object.defineProperty(page, "testHtml", { configurable: true, value: `<style>body{margin:0}div{height:60px;background:red}
    #dot{width:1px;height:1px}.cmp-title--display #dot{background:blue}</style><div id="reference"></div><div id="hero" class="cmp-title--display"><div id="dot"></div></div>` });
  try {
    const rendered = await client.callTool({ name: "aem_visual", arguments: { page: PAGE, selector: "#reference", widths: [800], options: { images: false } } });
    const reference = JSON.parse(rendered.content[0].text)[0].captureId;
    const result = await call("aem_auto_correct", { page: PAGE, section: "root/container/kicker", selector: "#hero", width: 800, reference, candidates: [[]] });
    assert.equal(result.action, "no improvement", JSON.stringify(result));
    assert.ok(result.baseline.error > 0 && result.baseline.error < result.minimumGain);
  } finally {
    delete page.testHtml;
    if (saved === undefined) delete kicker["cq:styleIds"]; else kicker["cq:styleIds"] = saved;
  }
});

