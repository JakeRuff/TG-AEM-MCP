import test from "node:test";
import assert from "node:assert/strict";
import { parseRoots } from "../dist/config.js";
import { PolicyResolver } from "../dist/policy.js";
import { inspectTree, teaserCandidate } from "../dist/quality.js";

test("reject malformed scope entries without repairing or widening them", () => {
  const warnings = [];
  assert.deepEqual(parseRoots("paths", "/content/site/,typo/content/site,/conf/site,/a/../b,/,/root//", warnings),
    ["/content/site", "/conf/site"]);
  assert.equal(warnings.length, 4);
  assert.match(warnings[0], /entry 2/);
});

test("legacy formatted choices retain literal parentheses, precedence and ambiguity", () => {
  const groups = [{ label: "Scale", multiple: false, styles: [
    { id: "a", label: "Wide (50%)", classes: "half large" },
    { id: "b", label: "Wide (50%) (half large)", classes: "other" },
  ] }];
  const resolve = label => PolicyResolver.prototype.resolveStyles(groups, [label]);
  assert.deepEqual(resolve("Scale / Wide (50%) (half large)").ids, ["b"]);
  groups[0].styles.pop();
  assert.deepEqual(resolve("Scale / Wide (50%) (half large)").ids, ["a"]);
  groups.push({ ...groups[0], label: "Layout" });
  assert.match(resolve("Wide (50%) (half large)").errors[0], /ambiguous/);
});

test("compiled content review distinguishes standalone fields, forms and actionable cards", () => {
  const inspect = tree => {
    const errors = [], warnings = [];
    inspectTree(tree, "root", false, errors, warnings);
    return { errors, warnings };
  };
  const node = (type, properties = {}) => ({ "sling:resourceType": "example/" + type, ...properties });
  const field = node("form/text", { type: "password" });
  assert.match(inspect(node("container", { field })).errors[0], /outside a form/);
  assert.deepEqual(inspect(node("form/container", { field })).errors, []);
  const card = node("container", { visual: node("image"), name: node("title", { "jcr:title": "TODO" }), action: node("button") });
  const { warnings } = inspect(card);
  for (const pattern of [/placeholder/, /destination/]) assert.match(warnings.join(" "), pattern);
  const allowed = ["example/container", "example/teaser"];
  assert.equal(teaserCandidate(card, allowed), "example/teaser");
  card.visual = node("text");
  assert.equal(teaserCandidate(card, allowed), "example/teaser");
  assert.equal(teaserCandidate(card, ["example/container"]), undefined);
  assert.equal(teaserCandidate(card, null), undefined);
  assert.equal(teaserCandidate({ ...card, action: node("image") }, allowed), undefined);
  card.action.linkURL = "/content/go";
  assert.doesNotMatch(inspect(card).warnings.join(" "), /destination/);
});

test("markup checks content and actual destinations independently of successful HTTP", async () => {
  const { markupChecks, verifyMarkup } = await import("../dist/markup.js");
  const html = '<a href="/help">Get  <em>help</em></a>';
  const checks = markupChecks.parse([{ selector: "a", href: "/help", text: "Get help" }]);
  assert.deepEqual(verifyMarkup(html, checks), []);
  assert.equal(verifyMarkup("<a>Elsewhere</a>", checks).length, 2);
});
