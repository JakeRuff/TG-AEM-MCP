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
