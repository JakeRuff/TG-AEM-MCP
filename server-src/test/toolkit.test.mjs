import test from "node:test";
import assert from "node:assert/strict";
import { policyGroups } from "../dist/toolkit.js";
import { PolicyResolver } from "../dist/policy.js";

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
