// End-to-end: real MCP client → this server (stdio) → mock AEM 6.5.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";

let aem, client;
const PAGE = "/content/tg/us/en/sample";
const C = `${PAGE}/jcr:content/root/container`;
const TASK = "e2e";

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) return { error: text };
  return JSON.parse(text);
}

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
        AEM_SOURCE_URL: aem.url,
        AEM_SOURCE_USER: "agent",
        AEM_SOURCE_PASSWORD: "pw",
        AEM_ALLOWED_ROOTS: "/content/tg,/content/dam/tg",
        AEM_NODE_ROOTS: "/conf/tg/settings/wcm/policies/tg,/content/dam/tg/hero.jpg/jcr:content/metadata,/content/tg/us/en/sample/jcr:content",
        AEM_ALLOW_UPLOADS: "true",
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

test("lists tools and prompts", async () => {
  const { tools } = await client.listTools();
  for (const t of ["aem_inventory", "aem_build", "aem_update", "aem_remove", "aem_map_page", "aem_import_reference"]) assert.ok(tools.some((x) => x.name === t), t);
  assert.deepEqual(tools.filter((x) => x.name.startsWith("figma_")).map((x) => x.name), [], "Figma is read through the Figma MCP, not this server");
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["build_page_from_figma", "migrate_page"]);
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

test("map_page captures forms and expands experience fragments", async () => {
  const m = await call("aem_map_page", { path: "/content/legacy/old", instance: "source" });
  assert.ok(m.forms.includes("par/form"));
  const form = m.components.find((c) => c.path === "par/form");
  assert.deepEqual(form.props.fields.f0.name, "tripCost");
  const xf = m.components.find((c) => c.fragment);
  assert.equal(xf.fragment.components[1].props.text, "<p>Footer</p>");
});

test("uploads: dry run by default, then creates folders and the asset", async () => {
  const b64 = Buffer.from("fakepng").toString("base64");
  const dry = await call("aem_upload_assets", { folder: "/content/dam/tg/new/sub", items: [{ base64: b64, fileName: "Hero Image.PNG" }] });
  assert.equal(dry.results[0].wouldUpload, "/content/dam/tg/new/sub/hero-image.png");
  const real = await call("aem_upload_assets", { folder: "/content/dam/tg/new/sub", items: [{ base64: b64, fileName: "Hero Image.PNG" }], dryRun: false });
  assert.equal(real.results[0].damPath, "/content/dam/tg/new/sub/hero-image.png");
  assert.ok(aem.get("/content/dam/tg/new/sub/hero-image.png"));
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

test("legacy_fetch_page outlines a non-AEM page", async () => {
  const http = await import("node:http");
  const srv = http.createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<html lang="en"><head><title>Old</title><meta name="description" content="d"></head><body>
      <header><nav>menu</nav></header>
      <main><h1>Travel insurance</h1><p class="x">Cover <b>fast</b> <span style="color:red">now</span> <a href="/quote">quote</a></p>
      <div class="hero"><img src="/img/a.jpg" alt="A"><a class="btn" href="/buy">Buy</a></div><ul><li>One</li><li>Two</li></ul></main>
      <footer>f</footer></body></html>`);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/page`;
  const r = await call("legacy_fetch_page", { url });
  srv.close();
  assert.equal(r.meta.title, "Old");
  assert.deepEqual(r.blocks[0], { kind: "heading", level: 1, text: "Travel insurance" });
  assert.equal(r.blocks[1].html, `<p>Cover <b>fast</b> now <a href="http://127.0.0.1:${new URL(url).port}/quote">quote</a></p>`);
  assert.equal(r.blocks[2].kind, "section");
  assert.equal(r.blocks[2].children[0].src, `http://127.0.0.1:${new URL(url).port}/img/a.jpg`);
  assert.equal(r.blocks[3].kind, "list");
  assert.ok(!JSON.stringify(r).includes("menu"));
});

test("large migration maps retain full rich text and responsive layout across chunks", async () => {
  const par = aem.get("/content/legacy/old/jcr:content/par");
  const text = "<p>" + "A long paragraph 🏝️ ".repeat(6000) + "</p>";
  const responsive = { mobile: { width: "12" }, desktop: { width: "6" } };
  par.longcopy = { "sling:resourceType": "tg/components/text", text, textIsRich: "true", "cq:responsive": responsive };
  try {
    let part = await call("aem_map_page", { path: "/content/legacy/old", instance: "source" });
    assert.ok(part.nextOffset > 0);
    let json = part.chunk;
    while (part.nextOffset !== null) {
      part = await call("aem_read_result", { resultId: part.resultId, offset: part.nextOffset });
      assert.equal(part.offset, json.length);
      json += part.chunk;
    }
    const copy = JSON.parse(json).components.find((c) => c.path === "par/longcopy");
    assert.equal(copy.props.text, text);
    assert.equal(copy.props.textIsRich, "true");
    assert.deepEqual(copy.props["cq:responsive"], responsive);
  } finally {
    delete par.longcopy;
  }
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

test("policy edits require an exact single-use preview and refresh cached inventory", async () => {
  const path = "/conf/tg/settings/wcm/policies/tg/components/container/policy_main";
  const args = { path, task: "policy", set: { components: ["/apps/tg/components/title"] } };
  const current = await call("aem_get_node", { path });
  assert.deepEqual(current.properties.components, ["group:TG Content"]);
  const preview = await call("aem_edit_node", args);
  assert.deepEqual(preview.before.components, current.properties.components);
  assert.equal(preview.dryRun, true);
  assert.match(preview.warning, /Shared/);
  const write = { ...args, previewId: preview.previewId, dryRun: false };
  for (const override of [{ previewId: undefined }, { task: "other" }, { set: { components: ["different"] } }, { path: path.replace("main", "nested") }]) {
    assert.match((await call("aem_edit_node", { ...write, ...override })).error, /preview/);
  }
  assert.deepEqual(aem.get(path).components, current.properties.components);
  const applied = await call("aem_edit_node", write);
  assert.equal(applied.readback?.ok, true, JSON.stringify(applied));
  assert.ok(applied.receipt.id);
  assert.match((await call("aem_edit_node", write)).error, /preview/);
  const inventory = await call("aem_inventory", { page: PAGE });
  const main = inventory.containers.find((c) => c.rel === "root/container");
  assert.deepEqual(inventory.allowedSets[main.allowedSet], ["tg/components/title"]);
});

test("direct edits refuse unsafe fields, changed values and paths outside the configured scope", async () => {
  const path = "/content/dam/tg/hero.jpg/jcr:content/metadata";
  const args = { path, set: { "dc:title": "New title" } };
  for (const field of ["../child", "foo@Delete", ":operation", "jcr:primaryType", "rep:policy", "sling:resourceType"]) {
    assert.ok((await call("aem_edit_node", { path, set: { [field]: "x" } })).error);
  }
  for (const other of [path + "2", path + "/../other", path + "/%2e%2e", "/content/tg/us/en"]) {
    assert.ok((await call("aem_edit_node", { ...args, path: other })).error);
  }
  const preview = await call("aem_edit_node", args);
  aem.get(path)["dc:title"] = "Another author";
  const write = await call("aem_edit_node", { ...args, previewId: preview.previewId, dryRun: false });
  assert.match(write.error, /changed/);
  assert.equal(aem.get(path)["dc:title"], "Another author");
  const fresh = await call("aem_edit_node", args);
  const applied = await call("aem_edit_node", { ...args, previewId: fresh.previewId, dryRun: false });
  assert.equal(applied.readback.ok, true);
  assert.equal(aem.get(path)["dc:title"], "New title");
});

test("direct edits keep Date properties as dates", async () => {
  const path = "/content/dam/tg/hero.jpg/jcr:content/metadata";
  const edit = (value, extra = {}) => call("aem_edit_node", { path, set: { "prism:expirationDate": value }, ...extra });
  for (const bad of ["next week", "5", true]) assert.match((await edit(bad)).error, /Date property/);
  const preview = await edit("2027-03-01T12:30:00.250+01:00");
  assert.deepEqual(preview.dateProperties, ["prism:expirationDate"]);
  const mark = aem.log.length;
  const applied = await edit("2027-03-01T12:30:00.250+01:00", { previewId: preview.previewId, dryRun: false });
  assert.equal(applied.readback.ok, true, JSON.stringify(applied));
  const posted = new URLSearchParams(aem.log.slice(mark).find((l) => l.method === "POST").body);
  assert.equal(posted.get("./prism:expirationDate@TypeHint"), "Date");
  assert.equal(posted.get("./prism:expirationDate"), "2027-03-01T11:30:00.250+0000");
  assert.equal(aem.get(path)["prism:expirationDate"], "Mon Mar 01 2027 11:30:00 GMT+0000");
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
  await call("aem_clone_section", args);
  delete source["cq:responsive"];
  const write = { ...args, dryRun: false };
  assert.match((await call("aem_clone_section", write)).error, /stale/);
  const fresh = await call("aem_clone_section", args);
  const applied = await call("aem_clone_section", write);
  assert.equal(applied.readback?.ok, true, JSON.stringify(applied));
  assert.deepEqual(applied.created, fresh.wouldCreate);
  assert.match((await call("aem_clone_section", write)).error, /preview/);
});

test("snapshot and rollback check the baseline and skip subsequent edits", async () => {
  const task = "restore";
  const section = "root/container/kicker";
  const path = C + "/kicker";
  const snapshot = await call("aem_snapshot", { task, section, page: PAGE });
  const update = await call("aem_update", { task, page: PAGE, dryRun: false, changes: [{ path, set: { "jcr:title": { expected: "Kicker", value: "Edited" } } }] });
  const args = { task, receiptId: update.receipt.id, snapshotId: snapshot.snapshotId };
  assert.equal((await call("aem_rollback", args)).results[0].action, "would update");
  aem.get(path)["jcr:title"] = "Other author";
  assert.equal((await call("aem_rollback", { ...args, dryRun: false })).results[0].action, "skipped");
  aem.get(path)["jcr:title"] = "Edited";
  assert.equal((await call("aem_rollback", { ...args, dryRun: false })).results[0].action, "updated");
  assert.equal(aem.get(path)["jcr:title"], "Kicker");
});

test("batch preflights all pages, resumes after a blocked page and never duplicates writes", async () => {
  const second = PAGE + "-second";
  aem.get("/content/tg/us/en")["sample-second"] = structuredClone(aem.get(PAGE));
  const plans = [PAGE, second].map(page => ({ page, parent: "root/container", components: [{ type: "title", name: "batch", title: "Batch" }] }));
  const blocked = await call("aem_build_pages", { plans: [plans[0], { ...plans[1], components: [{ type: "tg/components/text", text: "Policy" }] }] });
  assert.equal(blocked.valid, false);
  assert.match(blocked.pages[1].warnings.join(), /Shared policy proposal/);
  assert.equal(aem.get(C + "/batch"), undefined);
  const preview = await call("aem_build_pages", { plans, task: "resume" });
  assert.ok(preview.jobId, JSON.stringify(preview));
  const apply = { jobId: preview.jobId, dryRun: false };
  const parent = aem.get(second + "/jcr:content/root/container");
  parent.batch = { "jcr:primaryType": "nt:unstructured" };
  const partial = await call("aem_build_pages", apply);
  assert.deepEqual(partial.pages.map(p => p.action), ["written","blocked"]);
  await client.close();
  await connect();
  delete parent.batch;
  const resumed = await call("aem_build_pages", apply);
  assert.deepEqual(resumed.pages.map(p => p.action), ["verified","written"]);
  assert.equal(resumed.complete, true);
  assert.deepEqual((await call("aem_build_pages", apply)).pages.map(p => p.action), ["verified","verified"]);
  assert.equal((await call("aem_receipts", { task: "resume" })).length, 2);
  parent.inserted = { "jcr:primaryType": "nt:unstructured" };
  assert.match((await call("aem_build_pages", apply)).pages[1].error, /order changed/);
  delete parent.inserted;
  parent.batch["jcr:title"] = "Another author";
  assert.equal((await call("aem_build_pages", apply)).complete, false);
});

test("transient reads retry once after a 503 and failed writes are not repeated", async () => {
  aem.faults.unavailable = PAGE + "/jcr:content.infinity.json";
  const start = aem.log.length;
  const result = await call("aem_get_page", { path: PAGE });
  assert.equal(result.path, PAGE);
  assert.equal(aem.log.slice(start).filter(r => r.path === PAGE + "/jcr:content.infinity.json").length, 2);
  aem.faults.unavailable = C;
  const plans = [{ page: PAGE, parent: "root/container", components: [{ type: "title", name: "uncertain", title: "Once" }] }];
  const preview = await call("aem_build_pages", { plans, task: "uncertain" });
  const apply = { jobId: preview.jobId, dryRun: false };
  assert.equal((await call("aem_build_pages", apply)).pages[0].action, "inspect");
  assert.equal((await call("aem_build_pages", apply)).pages[0].action, "blocked");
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
    const result = await client.callTool({ name: "aem_render", arguments: {
      page: PAGE, selector: "section", widths: [390], includeBaseline: true,
      preview: [{ selector: "section", styles: { "background-color": "blue" } }], ...options,
    } });
    assert.ok(!result.isError, result.content[0].text);
    return { reports: JSON.parse(result.content[0].text), images: result.content.slice(1) };
  };
  try {
    const full = await render({});
    const compact = await render({ compact: true });
    const summary = await render({ compact: true, summaryOnly: true });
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
    const apply = () => call("aem_auto_correct", { ...args, dryRun: false, approvedStyles: ["1001"] });
    assert.match((await call("aem_auto_correct", args)).error, /path does not match/);
    assert.match((await apply()).error, /preview/);

    // No path in the markup. A unique authored ID can still identify the component.
    args.section = "root/container/hero";
    page.testHtml = html();
    const preview = await call("aem_auto_correct", args);
    assert.equal(preview.update.results[0].action, "would update");
    page.testHtml = html(`data-cq-resource-path="${C}/footer"`);
    assert.match((await apply()).error, /path does not match/);

    // The authored ID can be inside the decoration wrapper. A sibling is a different target.
    const marker = `data-cq-path="${C}/hero"`;
    page.testHtml = html("", marker);
    const nested = await call("aem_auto_correct", args);
    assert.equal(nested.update.results[0].action, "would update");
    page.testHtml = html() + `<div ${marker}></div>`;
    assert.match((await apply()).error, /Cannot verify/);
    const conflict = await call("aem_auto_correct", args);
    assert.equal(conflict.previewOnly, true, JSON.stringify(conflict));
    assert.match((await apply()).error, /preview/);

    delete parent.hero.id;
    page.testHtml = html(`data-path="${C}/hero"`) + `<script>if (innerWidth > 500) document.querySelector("#hero").dataset.cqResourcePath="${C}/hero"</script>`;
    args.otherViews = [{ width: 390, reference: refs[1].captureId }];
    const trial = await call("aem_auto_correct", args);
    assert.equal(trial.previewOnly, true);
    assert.deepEqual(trial.unverifiedWidths, [390]);
    assert.match((await apply()).error, /preview/);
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
      const apply = await call("aem_auto_correct", { ...args, dryRun: false, approvedStyles: ["1001"] });
      assert.match(apply.error, /preview/);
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
    const rendered = await client.callTool({ name: "aem_render", arguments: { page: PAGE, selector: "#reference", widths: [800,390,600] } });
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
    const unreviewed = await call("aem_auto_correct", { ...args, dryRun: false, approvedStyles: ["1001"] });
    assert.match(unreviewed.error, /preview/);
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
    const apply = () => call("aem_auto_correct", { ...args, dryRun: false, approvedStyles: preview.best.ids });
    const display = aem.get("/conf/tg/settings/wcm/policies/tg/components/title/policy_title/cq:styleGroups/item0/cq:styles/item0");
    const original = display["cq:styleClasses"];
    try {
      display["cq:styleClasses"] = "changed-after-review";
      assert.match((await apply()).error, /preview/);
      assert.ok(aem.log.slice(start).every(r => r.method !== "POST"));
    } finally {
      display["cq:styleClasses"] = original;
    }
    const applied = await apply();
    assert.equal(applied.improved, true, JSON.stringify(applied));
    assert.deepEqual(aem.get(C + "/kicker")["cq:styleIds"], ["1001"]);
    assert.ok(applied.learnedProfile, JSON.stringify(applied));
    const learnedMatch = await call("aem_find_similar", { ...scope, reference });
    assert.equal(learnedMatch.matches[0].visualError, 0);
    assert.ok(learnedMatch.matches[0].verifiedGain > 0);
    assert.deepEqual(applied.actualViews.map(v => v.error), [0, 0]);
    assert.match((await apply()).error, /preview/);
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
    const rendered = await client.callTool({ name: "aem_render", arguments: { page: PAGE, selector: "#reference", widths: [800], summaryOnly: true } });
    const reference = JSON.parse(rendered.content[0].text)[0].captureId;
    const result = await call("aem_auto_correct", { page: PAGE, section: "root/container/kicker", selector: "#hero", width: 800, reference, candidates: [[]] });
    assert.equal(result.action, "no improvement", JSON.stringify(result));
    assert.ok(result.baseline.error > 0 && result.baseline.error < result.minimumGain);
  } finally {
    delete page.testHtml;
    if (saved === undefined) delete kicker["cq:styleIds"]; else kicker["cq:styleIds"] = saved;
  }
});

test("paired benchmark checks a shared page once and scores both crops without writes", { skip: !process.env.AEM_CHROME_PATH }, async t => {
  const { benchmark } = await import("./live.mjs");
  const callTool = t.mock.method(client, "callTool");
  const page = aem.get(PAGE);
  page.testHtml = '<style>div{width:1px;height:1px}#a{background:black}#b{background:white}</style><div id="a"></div><div id="b"></div>';
  const start = aem.log.length;
  try {
    const [result] = await benchmark(client, [{
      siteRoot: "/content/tg", views: [{ width: 390, png: FRAME_PNG }],
      mcp: { page: PAGE, selector: "#a", seconds: 50, interventions: 1 },
      independent: { page: PAGE, selector: "#b", seconds: 80, interventions: 3 },
    }]);
    assert.equal(result.delta.seconds, -30);
    assert.equal(result.delta.interventions, -2);
    assert.equal(result.delta.errors[0].error, -1);
    const tools = callTool.mock.calls.map(call => call.arguments[0].name);
    for (const name of ["aem_discover_site", "aem_inventory", "aem_check_page", "aem_import_reference"])
      assert.equal(tools.filter(tool => tool === name).length, 1, name);
    assert.ok(aem.log.slice(start).every(r => r.method === "GET"));
  } finally {
    delete page.testHtml;
  }
});

const OPTIONALS = "/content/purchase/travelguard/us/en/purchase/optionals";

test("purchase previews accept only supported scenarios and nonproduction targets", async () => {
  const { purchaseFixture } = await import("../dist/purchase-fixtures.js");
  const { checkPurchaseTarget, presentationAsset } = await import("../dist/purchase-preview.js");
  const start = aem.log.length;
  assert.match((await call("aem_render", { page: PAGE, purchaseScenario: "optionals-standard" })).error, /restricted/);
  assert.ok((await call("aem_render", { page: OPTIONALS, purchaseScenario: "arbitrary" })).error);
  assert.equal(aem.log.length, start);
  for (const origin of ["https://example.org", "https://localhost.example.org", aem.url + "/context", "http://user@localhost"])
    assert.throws(() => checkPurchaseTarget(origin, OPTIONALS));
  checkPurchaseTarget(aem.url, OPTIONALS);
  for (const [path, type, allowed] of [
    ["/etc.clientlibs/tgfoundation/cards.min.js", "script", true],
    ["/content/dam/config/branding-stylesheets/travelguard/css/travelguard.css?v=23", "stylesheet", true],
    ["/content/dam/travelguard/icon%20file.svg", "image", true],
    ["/content/dam/config/branding-stylesheets/travelguard-branding/fonts/NotoSans_wdth,wght.woff2", "font", true],
    ["/content/dam/common-logos/travelguard/TravelGuard_RGB.svg", "image", true],
    ["/content/dam/common-logos/travelguard/TravelGuard_White.svg", "image", true],
    ["/content/dam/unrelated/upload.jpg", "image", false],
    ["/content/dam/travelguard/app.js", "script", false],
    ["/etc.clientlibs/foo.js", "fetch", false],
    ["/etc.clientlibs/foo.js?redirect=anything", "script", false],
    ["/etc.clientlibs/%2e%2e/service.js", "script", false],
    ["/content/dam/%2Fother.png", "image", false],
    ["https://example.org/etc.clientlibs/app.js", "script", false],
    ["/service/quote.json", "xhr", false],
  ]) assert.equal(presentationAsset(new URL(path, aem.url), aem.url, type), allowed, path);
  for (const [scenario, codes, total] of [
    ["optionals-standard", [], "100.00"], ["optionals-cfar", ["CFAR"], "135.00"], ["optionals-both", ["CFAR", "TMEUP"], "150.00"],
  ]) {
    const { storage } = purchaseFixture(scenario, "optionals");
    const selected = JSON.parse(storage.selectedQuoteResponse).quoteResponse.quoteResponses[0];
    assert.deepEqual(selected.detailedResponse, JSON.parse(storage.planProductDetailsResponse));
    assert.deepEqual(selected.purchaseRequest.productDetails[0].benefitDetails.map(b => b.benefitCode), codes);
    assert.equal(selected.purchaseRequest.productDetails[0].amounts[0].amountValues[0].value, total);
    assert.deepEqual(JSON.parse(storage.retrieveOptionalsBenefitDetails), codes.map(code => ({ benefitCode: code.toLowerCase() })));
    assert.deepEqual(JSON.parse(storage.quoteRequest).quoteRequest.productDetails[0].benefitDetails, JSON.parse(storage.retrieveOptionalsBenefitDetails));
  }
});

test("synthetic Optionals binds before scripts, waits for cards, isolates widths and blocks service traffic",
  { skip: !process.env.AEM_CHROME_PATH }, async () => {
    // This small test page exercises the browser contract independently of the purchase application.
    const content = aem.repo.content;
    const previous = content.purchase;
    const page = { testHtml: `<!doctype html><body><main id="cards" class="product-display">
      <div data-quote-key="allOptionalsResponse"></div><div class="pct-shell">Loading</div></main>
      <div class="product-display"><div data-quote-key="selectedQuoteResponse"></div><span id="total"></span></div>
      <script>
        const cards = document.querySelector('#cards');
        if (sessionStorage.allOptionalsResponse) {
          const quote = JSON.parse(sessionStorage.allOptionalsResponse).quoteResponse.quoteResponses[0];
          const selected = JSON.parse(sessionStorage.selectedQuoteResponse).quoteResponse.quoteResponses[0];
          const product = selected.purchaseRequest.productDetails[0];
          const prior = localStorage.seen;
          localStorage.seen = 'yes';
          fetch('/unexpected-quote', { method: 'POST' }).catch(() => {});
          fetch('/unexpected-lookup').catch(() => {});
          new Image().src = '/unexpected-asset.png';
          setTimeout(() => {
            if (prior) return;
            for (const pkg of quote.detailedResponse[0].packages) {
              if (pkg.packageType !== '20') continue;
              const {coverageCode, coverageName} = pkg.coverages[0];
              const benefit = quote.purchaseRequest.productDetails[0].benefitDetails.find(b => b.benefitCode === coverageCode);
              const card = document.createElement('section');
              card.id = coverageCode + '-remove';
              card.textContent = coverageName + ' $' + benefit.amounts[0].amountValues[0].value;
              const checkbox = document.createElement('input');
              checkbox.type = 'checkbox';
              checkbox.name = coverageCode + '_checkbox';
              checkbox.checked = sessionStorage[checkbox.name + '_val'] === 'yes';
              card.append(checkbox);
              cards.append(card);
            }
            document.querySelector('#total').textContent = '$' + product.amounts[0].amountValues[0].value;
            cards.style.backgroundColor = product.benefitDetails.length ? 'green' : 'red';
            document.querySelector('.pct-shell').remove();
          }, 150);
        } else {
          cards.style.backgroundColor = 'blue';
        }
      </script>` };
    content.purchase = { travelguard: { us: { en: { purchase: { optionals: page } } } } };
    const args = { page: OPTIONALS, widths: [1280, 390], selector: "#cards", summaryOnly: true };
    const start = aem.log.length;
    try {
      const reports = await call("aem_render", { ...args, purchaseScenario: "optionals-standard", includeBaseline: true,
        preview: [{ selector: "#cards", atWidths: [390], styles: { "background-color": "yellow" } }] });
      assert.ok(Array.isArray(reports), JSON.stringify(reports));
      assert.deepEqual(reports.map(r => [r.width, r.previewOnly, r.metrics[0].background]), [
        [1280, false, "rgb(255, 0, 0)"], [390, false, "rgb(255, 0, 0)"], [390, true, "rgb(255, 255, 0)"],
      ]);
      assert.ok(reports.every(r => r.synthetic && r.purchaseScenario === "optionals-standard"));
      for (const purchaseScenario of ["optionals-cfar", "optionals-both"]) {
        const result = await call("aem_render", { ...args, widths: [390], purchaseScenario });
        assert.equal(result[0]?.metrics[0].background, "rgb(0, 128, 0)", JSON.stringify(result));
      }
      assert.deepEqual(aem.log.slice(start).map(r => [r.method, r.path]), Array(4).fill(["GET", OPTIONALS + ".html"]));
      const [fresh] = await call("aem_render", { ...args, widths: [390] });
      assert.equal(fresh.synthetic, undefined);
      assert.equal(fresh.metrics[0].background, "rgb(0, 0, 255)");
      page.testHtml = page.testHtml.replace("product.amounts[0].amountValues[0].value", "'999.00'");
      const incomplete = await call("aem_render", { ...args, widths: [390], purchaseScenario: "optionals-cfar" });
      assert.match(incomplete.error, /did not settle/);
    } finally {
      if (previous === undefined) delete content.purchase;
      else content.purchase = previous;
    }
  });

test("every journey profile shares the same traveler and price across its nine stages", async () => {
  const { purchaseFixture, purchaseStep, steps } = await import("../dist/purchase-fixtures.js");
  const root = OPTIONALS.slice(0, -9);
  assert.equal(steps.length, 9);
  for (const invalid of [root + "payment/child", root + "plans.html", root + "unknown", root + "checkout?foo"])
    assert.throws(() => purchaseStep(invalid));
  for (const [profile, travelers, plans, total] of [
    ["standard", 1, 3, "100.00"], ["family", 4, 3, "355.00"], ["premium", 2, 3, "530.00"],
    ["minimal", 1, 1, "65.00"], ["stress", 4, 3, "14129.00"],
  ]) {
    const stages = steps.map(step => purchaseFixture("purchase-" + profile, purchaseStep(root + step)));
    const [start, travelerPage, selection, options] = stages;
    assert.equal(start.storage.selectedQuoteResponse, undefined);
    assert.equal(travelerPage.storage.quoteRequest, undefined);
    const quotes = JSON.parse(selection.storage.initialQuoteResponse).quoteResponse.quoteResponses;
    assert.equal(quotes.length, plans);
    assert.equal(selection.storage.selectedQuoteResponse, undefined);
    assert.ok(quotes.every(q => q.detailedResponse[0].packages[0].coverages.length > 4));
    const requested = JSON.parse(options.storage.quoteRequest).quoteRequest;
    assert.equal(requested.travelers.length, travelers);
    assert.ok(quotes.some(q => q.purchaseRequest.productDetails[0].planCode === requested.productDetails[0].planCode));
    for (const { step, storage } of stages) {
      assert.equal(storage["multiTravellerLoop-replication-index"], String(travelers));
      assert.equal(storage["replication-containers-list"], "multiTravellerLoop");
      requested.travelers.forEach((t, idx) => {
        const prefix = "multiTravellerLoop-replication-index-iteration_" + (idx + 1) + "_input_";
        assert.equal(storage[prefix + "primaryTravalerFirstName"], t.firstName);
        assert.equal(storage[prefix + "tripCost"], t.travelerTripPrice[0].value);
      });
      assert.equal(!!storage.allOptionalsResponse, step === "optionals");
      assert.equal(!!storage.policyNumber, step === "confirmation");
      assert.equal(storage.cardName, undefined);
      assert.equal(storage.cvvNumber, undefined);
      if (["start-your-quote", "travelers", "plans"].includes(step)) continue;
      assert.equal(storage.TotalPremium, total);
      assert.equal(storage.selectedQuoteResponse, options.storage.selectedQuoteResponse);
      const product = JSON.parse(storage.selectedQuoteResponse).quoteResponse.quoteResponses[0].purchaseRequest.productDetails[0];
      assert.equal(product.amounts[0].amountValues[0].value, total);
      assert.deepEqual(product.benefitDetails.map(b => b.benefitCode), JSON.parse(storage.selectedOptionalCodes));
    }
  }
});

test("plan, payment and confirmation views stay synthetic and never contact services",
  { skip: !process.env.AEM_CHROME_PATH }, async () => {
    const content = aem.repo.content;
    const previous = content.purchase;
    const first = aem.log.length;
    const pages = {};
    content.purchase = { travelguard: { us: { en: { purchase: pages } } } };
    try {
      for (const step of ["plans", "payment", "confirmation"]) {
        pages[step] = { testHtml: `<!doctype html><body>
          <span class="material-symbols-rounded">check</span>
          <div id="payment-details" class="product-display">
            <div data-quote-key="${step === "plans" ? "initialQuoteResponse" : "selectedQuoteResponse"}"></div>
            <div id="amount"></div>
          </div><script>
          const key = document.querySelector('[data-quote-key]').dataset.quoteKey;
          const rows = JSON.parse(sessionStorage[key]).quoteResponse.quoteResponses;
          document.querySelector('#amount').innerText = rows.map(row =>
            row.detailedResponse[0].planDescription + ' ' +
            row.detailedResponse[0].packages[0].coverages[0].coverageName + ' ' +
            row.purchaseRequest.productDetails[0].amounts[0].amountValues[0].value
          ).join(' ') + ' ' + (sessionStorage.policyNumber || '');
          fetch('/purchase', { method: 'POST' }).catch(() => {});
          new Image().src = '/unexpected.png';
          </script>` };
        const page = OPTIONALS.replace(/optionals$/, step);
        const result = await call("aem_render", { page, widths: [390], purchaseScenario: "purchase-family", summaryOnly: true });
        assert.equal(result[0]?.synthetic, true, JSON.stringify(result));
        assert.equal(result[0].purchaseScenario, "purchase-family");
        assert.ok(!result[0].warnings.some(w => w.includes("Symbols")));
        if (step !== "plans") assert.ok(result[0].warnings.length);
      }
      assert.deepEqual(aem.log.slice(first).map(r => [r.method, r.path]),
        Object.keys(pages).map(step => ["GET", OPTIONALS.replace(/optionals$/, step) + ".html"]));
    } finally {
      if (previous === undefined) delete content.purchase;
      else content.purchase = previous;
    }
  });
