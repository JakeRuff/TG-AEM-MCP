// Reproduces the defects found in the v0.2 review against any build of the server, so two builds
// can be compared: node test/probes.mjs <path to dist/index.js>
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockAem } from "./mock-aem.mjs";
import { wkndSite, PAGE, MAIN } from "./wknd-site.mjs";

const dist = process.argv[2];
if (!dist) {
  console.error("usage: node test/probes.mjs <path to dist/index.js>");
  process.exit(2);
}
const repo = wkndSite();
const aem = await startMockAem({ repo });
const spawn = async () => {
  const client = new Client({ name: "probe", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [dist], env: { ...process.env, AEM_URL: aem.url, AEM_USER: "agent", AEM_PASSWORD: "pw", AEM_ALLOWED_ROOTS: "/content/wknd,/content/dam/wknd-shared", AEM_TASK_DIR: mkdtempSync(join(tmpdir(), "probe-")) }, stderr: "ignore" }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const t = r.content[0].text;
    if (r.isError) return { error: t };
    try { return JSON.parse(t); } catch { return { text: t }; }
  };
  return { client, call };
};
const out = [];
const report = (id, title, defect, evidence) => out.push({ id, title, defect, evidence });
const kids = (n) => Object.keys(n ?? {}).filter((k) => n[k] && typeof n[k] === "object" && !Array.isArray(n[k]));

// P7 first: needs cold caches
{
  const { client, call } = await spawn();
  const [a, b] = await Promise.all([call("aem_get_component", { resourceType: "wknd/components/title", includeExample: false }), call("aem_get_component", { resourceType: "wknd/components/title", includeExample: false })]);
  report("race", "Two parallel calls for the same component", !!(a.error || b.error), a.error ?? b.error ?? "both answered");
  await client.close();
}

const { client, call } = await spawn();

// large page
{
  const map = await call("aem_map_page", { path: "/content/wknd/us/en/big" });
  const teasers = (map.components ?? []).filter((c) => c.resourceType === "wknd/components/teaser");
  const withRows = teasers.filter((c) => c.props?.actions?.item0);
  report("large-page", "Page with 150 teasers and 300 multifield rows", map.error ? true : withRows.length !== 150, map.error ?? `${teasers.length} teasers returned, ${withRows.length} of 150 with their action rows`);
}

// real dialogs
{
  const r = await call("aem_build", { page: PAGE, parent: "root/container/container", components: [
    { type: "title", title: "Hello", level: "h9" },
    { type: "text", text: "<p>Body <b>copy</b></p>" },
    { type: "image", image: "/content/dam/wknd-shared/x.jpg", isDecorative: true },
    { type: "embed", fields: { type: "url", url: "https://www.youtube.com/watch?v=abc" } },
    { type: "teaser", title: "T", actions: [{ link: "/content/wknd/us/en", text: "Go" }] },
    { type: "list", listFrom: "static", pages: ["/content/wknd/us/en/nope"] },
  ] });
  const errs = (r.errors ?? []).join("\n");
  const tree = Object.fromEntries((r.tree ?? []).map((n) => [n.name.replace(/_\d+$/, ""), n.tree]));
  report("heading-level", "Title with type h9 (real Title v3 dialog)", !/h9/.test(errs), /h9/.test(errs) ? "refused" : "accepted without error");
  report("rich-text", "Text component (real Text v2 dialog)", tree.text?.textIsRich === undefined, `textIsRich = ${JSON.stringify(tree.text?.textIsRich)}`);
  report("decorative-image", "Decorative image without alt (real Image v3 dialog)", /image\).*alt/.test(errs), errs.split("\n").find((e) => /image\)/.test(e)) ?? "accepted");
  report("embed-url", "Embed of type url (real Embed v2 dialog)", /embed\)/.test(errs), errs.split("\n").find((e) => /embed\)/.test(e)) ?? "accepted");
  report("teaser-cta", "Teaser with one call to action (real Teaser v2 dialog)", /teaser\)/.test(errs), errs.split("\n").find((e) => /teaser\)/.test(e)) ?? "accepted");
  report("page-link", "List pointing at a page that does not exist", !/nope/.test(errs), /nope/.test(errs) ? "refused" : "accepted without error");
}

// teaser image (the Teaser dialog includes the Image dialog's asset tab)
{
  const r = await call("aem_build", { page: PAGE, parent: "root/container/container", components: [{ type: "teaser", title: "T", image: "/content/dam/wknd-shared/x.jpg", alt: "A beach" }] });
  const errs = (r.errors ?? []).join("\n");
  report("teaser-image", "Teaser with an image (real Teaser v2 dialog)", /"image" is not a dialog field/.test(errs), /"image" is not a dialog field/.test(errs) ? errs.split("\n")[0].slice(0, 110) + "…" : r.valid ? "accepted" : errs);
}

// policy per container
{
  const inv = await call("aem_inventory", { page: PAGE });
  const get = (p) => p.split("/").filter(Boolean).reduce((n, k) => n?.[k], repo);
  const mapped = get("/conf/wknd/settings/wcm/templates/article-page-template/policies/jcr:content/root/container/container/wknd/components/text")?.["cq:policy"];
  const real = kids(get(`/conf/wknd/settings/wcm/policies/${mapped}`)?.["cq:styleGroups"]).length;
  const flat = JSON.stringify(inv);
  const shownStyles = inv.components?.["wknd/components/text"]?.styles;
  const usesRightPolicy = flat.includes(mapped);
  report("policy-per-container", "Text styles in the article template's main container", real > 0 && !usesRightPolicy, `template maps Text there to ${mapped} (${real} style group${real === 1 ? "" : "s"}); inventory ${usesRightPolicy ? "uses it" : `shows ${shownStyles ? shownStyles.length : "no"} style groups from another mapping`}`);
}

// nested dialog property
{
  const r = await call("aem_build", { page: PAGE, parent: "root/container/container", components: [{ type: "promo", heading: "Hi", fields: { "image/fileReference": "/content/dam/wknd-shared/x.jpg" } }] });
  const tree = r.tree?.[0]?.tree ?? {};
  const bad = Object.keys(tree).filter((k) => k.includes("/"));
  report("nested-property", "Component whose dialog writes ./image/fileReference", bad.length > 0 || !!r.errors?.length, bad.length ? `dry run valid=${r.valid}, but the node carries a property named "${bad[0]}" (not a legal JCR name)` : r.errors?.length ? r.errors.join("; ") : `stored as child node: ${JSON.stringify(tree.image)}`);
}

// atomic build
{
  const before = kids(aem.get(MAIN)).length;
  const r = await call("aem_build", { page: PAGE, parent: "root/container/container", dryRun: false, task: "probe", components: [{ type: "title", name: "atomic_a", title: "A" }, { type: "title", name: "atomic_b", title: "B" }, { type: "title", name: "atomic_c", title: "__FAIL__" }] });
  const created = kids(aem.get(MAIN)).filter((k) => k.startsWith("atomic_"));
  report("atomic-build", "Three components, the third rejected by AEM", created.length > 0, `${created.length} of 3 left behind (${created.join(", ") || "none"}); ${kids(aem.get(MAIN)).length - before} new nodes`);
}

// update robustness
{
  await call("aem_build", { page: PAGE, parent: "root/container/container", dryRun: false, task: "probe", components: [{ type: "title", name: "upd_a", title: "A", styles: ["Underline"] }, { type: "title", name: "upd_b", title: "B" }] });
  const before = (await call("aem_receipts", { task: "probe" })).length;
  const r = await call("aem_update", { page: PAGE, dryRun: false, task: "probe", changes: [{ path: `${MAIN}/upd_a`, set: { "jcr:title": { expected: "A", value: "A2" } } }, { path: `${MAIN}/upd_b`, set: { "jcr:title": { expected: "B", value: "__FAIL__" } } }] });
  const after = (await call("aem_receipts", { task: "probe" })).length;
  const changed = aem.get(`${MAIN}/upd_a`)["jcr:title"] === "A2";
  report("update-receipt", "Update of two components where the second write fails", changed && after === before, `first component changed: ${changed}; receipts before/after: ${before}/${after}; tool answered ${r.error ? "an error" : "normally"}`);
  await call("aem_update", { page: PAGE, dryRun: false, task: "probe", changes: [{ path: `${MAIN}/upd_a`, styles: { expected: ["Underline"], value: [] } }] });
  const ids = aem.get(`${MAIN}/upd_a`)["cq:styleIds"];
  report("clear-styles", "Update that removes all styles", Array.isArray(ids) && ids.length > 0, `cq:styleIds afterwards: ${JSON.stringify(ids)}`);
}

// asset search with nested QueryBuilder hits
{
  const r = await call("aem_find_assets", { roots: ["/content/dam/wknd-shared"] });
  const hit = (Array.isArray(r) ? r : r.assets ?? [])[0] ?? {};
  report("asset-details", "Asset search against QueryBuilder's nested hit format", hit.format === undefined, `format=${hit.format}, width=${hit.width}`);
}

await client.close();
aem.close();
for (const o of out) console.log(`${o.defect ? "DEFECT" : "ok    "}  ${o.id.padEnd(22)} ${o.title}\n         → ${o.evidence}`);
console.log(`\n${out.filter((o) => o.defect).length} of ${out.length} probes show a defect`);
