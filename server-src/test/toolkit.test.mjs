import test from "node:test";
import assert from "node:assert/strict";
import { policyGroups } from "../dist/toolkit.js";
import { PolicyResolver } from "../dist/policy.js";
import { benchmark } from "./live.mjs";

test("policy lookup preserves container-specific groups and missing mappings", async () => {
  const resolver = new PolicyResolver({});
  resolver.pageContext = async () => ({ confRoot: "/conf/site", template: "/conf/site/template", editable: true });
  const map = name => ({ site: { components: { card: { "cq:policy": name } } } });
  resolver.trees = async () => ({ policies: { main: map("wide"), nested: map("compact"), footer: map("missing") } });
  resolver.policyNode = async (root, name) => name === "missing" ? null : {
    path: root + "/" + name,
    node: { "cq:styleGroups": { item0: { "jcr:primaryType": "nt:unstructured", "cq:styleGroupLabel": name, "cq:styleGroupMultiple": "true" } } },
  };
  const { containers } = await policyGroups(resolver, "/content/site/page", "/apps/site/components/card");
  assert.deepEqual(containers.map(row => [row.container, row.groups[0]?.label, row.policy]), [
    ["main", "wide", "/conf/site/wide"], ["nested", "compact", "/conf/site/compact"], ["footer", undefined, null],
  ]);
  assert.equal(containers[0].groups[0].multiple, true);
});

test("child policies prefer the closest list and preserve local styles, panels and explicit empty lists", async () => {
  const resolver = new PolicyResolver({});
  const nested = { "sling:resourceType": "example/layout" };
  const ctx = { editable: true, content: { root: { ...nested, inner: nested } } };
  const policies = {
    root: { path: "outer", node: { components: ["example/button"] } },
    "root/inner": { path: "inner", node: { components: ["example/text"] } }
  };
  resolver.policyFor = async (_, path) => policies[path];
  const local = { path: "style-only", node: { "cq:styleGroups": {} } };
  const empty = { path: "disabled", node: { components: [] } };
  const lookup = (policy, panel = false) => resolver.childPolicy(ctx, "root/inner/form", policy, panel);
  assert.equal(await lookup(null), policies["root/inner"]);
  assert.equal(await lookup(local), policies["root/inner"]);
  assert.equal(local.node.components, undefined);
  assert.equal(await lookup(empty), empty);
  assert.equal(await lookup(null, true), null);
  delete policies["root/inner"];
  assert.equal(await lookup(null), policies.root);
  delete policies.root;
  assert.equal(await lookup(null), null);
});

test("benchmark verifies both templates before scoring even when discovery is chunked", async () => {
  const siteRoot = "/content/wknd";
  const output = { selector: "main", seconds: 30, interventions: 0 };
  const mcp = { ...output, page: siteRoot + "/a" };
  const independent = { ...output, page: siteRoot + "/b" };
  const views = [{ width: 390, figmaUrl: "https://www.figma.com/design/example/Page?node-id=1-2" }];
  const article = "/conf/wknd/settings/wcm/templates/article-page-template";
  async function run(otherTemplate, bothLarge, brokenPage) {
    const client = { async callTool({ name, arguments: args }) {
      const reply = data => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
      if (name === "aem_discover_site") {
        if (!bothLarge && args.page === independent.page) return reply({ template: otherTemplate });
        return reply({ resultId: "large", offset: 0, totalChars: 120000, chunk: '{"components":['.padEnd(32000), nextOffset: 32000 });
      }
      if (name === "aem_get_page") {
        assert.deepEqual(args.fields, ["cq:template"]);
        return reply({ values: { "cq:template": args.path === mcp.page ? article : otherTemplate } });
      }
      assert.equal(otherTemplate, article, "Reject invalid pairs before exporting or rendering");
      switch (name) {
        case "figma_preview":
          assert.equal(brokenPage, undefined, "Check both pages before exporting a reference");
          return reply({ captureId: "frame" });
        case "aem_inventory": return reply({});
        case "aem_check_page": return reply({ ok: args.path !== brokenPage });
        case "aem_render": return reply([{ captureId: args.page }]);
        case "aem_compare_visual": return reply({ error: args.actual === mcp.page ? 0.25 : 0.5 });
        default: assert.fail(name);
      }
    } };
    return benchmark(client, [{ siteRoot, views, mcp, independent }]);
  }
  await assert.rejects(run("/conf/wknd/settings/wcm/templates/landing-page-template", true), /same template/);
  await assert.rejects(run(undefined, true), /Missing template/);
  await assert.rejects(run(" ", false), /Missing template/);
  await assert.rejects(run(article, true, independent.page), /Render failed for \/content\/wknd\/b/);
  const [pair] = await run(article, false);
  assert.equal(pair.mcp.template, article);
  assert.deepEqual(pair.delta.errors, [{ width: 390, error: -0.25 }]);
});

test("purchase review compares authoring cost even when both crops match at both widths", async () => {
  const siteRoot = "/content/site", page = siteRoot + "/checkout";
  const views = [390, 1440].map(width => ({ width, figmaUrl: "https://www.figma.com/design/example/Order?node-id=1-" + width }));
  const run = { page, seconds: 30, interventions: 0 };
  const mcp = { ...run, section: "order", selector: ".order", requests: 6, responseBytes: 6600, unnecessaryCssRules: 0 };
  const independent = { ...run, section: "order_copy", selector: ".copy", requests: 5, responseBytes: 1300, unnecessaryCssRules: 1 };
  const component = (section, ...styles) => ({ section, styles });
  const discovery = JSON.stringify({ template: "/conf/site/checkout", components: [
    component("order"), component("order/title", "Styles / Underline"), component("order/text"), component("order/items/button", "Styles / Primary"),
    component("order_copy"), component("order_copy/wrapper"), component("order_copy/wrapper/title", "unknown:1"),
    component("order_copy/text"), component("order_copy/items/button", "Styles / Primary"),
  ] });
  const reply = value => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const client = { async callTool({ name, arguments: args }) {
    switch (name) {
      case "aem_discover_site": return reply({ resultId: "id", chunk: discovery.slice(0, 100), nextOffset: 100 });
      case "aem_read_result":
        assert.deepEqual(args, { resultId: "id", offset: 100 });
        return reply({ resultId: "id", chunk: discovery.slice(100), nextOffset: null });
      case "aem_inventory": return reply({});
      case "aem_check_page": return reply({ ok: true });
      case "figma_preview": return reply({ captureId: args.url });
      case "aem_render": return reply(args.widths.map(width => ({ captureId: width })));
      case "aem_compare_visual":
        assert.ok(args.reference.endsWith("-" + args.actual));
        return reply({ error: 0 });
      default: assert.fail(name);
    }
  } };
  const compare = other => benchmark(client, [{ siteRoot, views, mcp, independent: other }]);
  await assert.rejects(compare({ ...independent, section: undefined }), /both authored sections/);
  await assert.rejects(compare({ ...independent, section: "missing" }), /Missing authored component/);
  const [pair] = await compare(independent);
  assert.deepEqual(pair.delta, {
    seconds: 0, interventions: 0, requests: 1, responseBytes: 5300, unnecessaryCssRules: -1,
    components: -1, maxDepth: -1, policyStyles: 1, unresolvedStyles: -1,
    errors: views.map(({ width }) => ({ width, error: 0 })),
  });
});

test("build read configuration defaults to four and falls back to serial for invalid values", async t => {
  const { loadConfig } = await import("../dist/config.js");
  const key = "AEM_READ_CONCURRENCY";
  const prior = process.env[key];
  t.after(() => {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  });
  delete process.env[key];
  assert.equal(loadConfig().target.readConcurrency, 4);
  for (const value of ["1", "2", "3", "4", "5", "0", "-1", "1.5", "invalid"]) {
    process.env[key] = value;
    assert.equal(loadConfig().target.readConcurrency, /^[1-4]$/.test(value) ? Number(value) : 1);
  }
});

test("reference checks preserve each original diagnostic and only share reads within a pass", async () => {
  const { checkReferences, newSink } = await import("../dist/plan.js");
  const calls = [];
  let active = 0, peak = 0;
  const client = { readConcurrency: 2, async exists(path) {
    calls.push(path);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return false;
  } };
  const pass = async () => {
    const sink = newSink();
    sink.assets.push("/content/dam/missing", "/content/dam/missing");
    sink.links.push("/content/a.html?q=1", "/content/b", "/content/a#two", "/content/b", "odd", "https://example.org");
    await checkReferences(client, sink);
    assert.deepEqual(sink.errors, [
      "Asset not found in DAM: /content/dam/missing",
      "Internal link target not found: /content/a.html?q=1",
      "Internal link target not found: /content/b",
      "Internal link target not found: /content/a#two",
    ]);
    assert.deepEqual(sink.warnings, ["Unusual link: odd"]);
  };
  await pass();
  await pass();
  const expected = ["/content/dam/missing", "/content/a", "/content/b"];
  assert.deepEqual(calls, [...expected, ...expected]);
  assert.equal(peak, 2);
});

test("reference failures settle in-flight reads and propagate the first failure in plan order", async () => {
  const { checkReferences, newSink } = await import("../dist/plan.js");
  const sink = newSink();
  sink.links.push("/content/first", "/content/second", "/content/third");
  const finished = [];
  const client = { readConcurrency: 2, async exists(path) {
    if (path.endsWith("first")) await new Promise(resolve => setImmediate(resolve));
    finished.push(path);
    throw new Error(path);
  } };
  await assert.rejects(checkReferences(client, sink), { message: "/content/first" });
  assert.deepEqual(finished, ["/content/second", "/content/first"]);
});

test("Sling depth fallback shares the readback limit across trees and nested splits", async () => {
  const { AemClient, orderedReads } = await import("../dist/aem.js");
  const client = new AemClient({ url: "http://localhost" });
  let active = 0, peak = 0;
  client.request = async path => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (path.endsWith(".1.json")) return Response.json({ a: {}, b: {}, c: {} });
    const node = path.replace(/\.infinity\.json$/, "");
    if (node.split("/").length < 4) return Response.json([node + ".1.json"], { status: 300 });
    return Response.json({ value: node });
  };
  for (const limit of [1, 2, 4]) {
    peak = 0;
    const reads = orderedReads(["/one", "/two", "/three"], limit, (path, slots) => client.getJson(path, "infinity", slots));
    const values = [];
    for await (const [path, result] of reads) {
      assert.equal(result.status, "fulfilled");
      assert.equal(result.value.c.b.value, path + "/c/b");
      values.push(path);
    }
    assert.deepEqual(values, ["/one", "/two", "/three"]);
    assert.ok(peak <= limit && peak >= Math.min(3, limit));
  }
});
