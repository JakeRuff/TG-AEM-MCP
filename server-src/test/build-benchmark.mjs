// Offline, end-to-end preview and apply. Compare correctness, never gate on wall-clock time.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";
import { wkndSite, PAGE, MAIN, ASSET } from "./wknd-site.mjs";

const server = process.env.AEM_MCP_SERVER ?? fileURLToPath(new URL("../dist/index.js", import.meta.url));
const delayMs = 10;
const task = "benchmark";
const components = Array.from({ length: 24 }, (_, i) => ({
  name: "bench_" + i, type: "teaser", title: "Trip " + i, alt: "Beach " + i,
  image: "/content/dam/wknd-shared/bench_" + i + ".jpg",
  actions: [{ link: "/content/wknd/us/en/bench_" + i, text: "Explore" }],
}));

async function measure(concurrency) {
  const aem = await startMockAem({ repo: wkndSite() });
  const dir = mkdtempSync(join(tmpdir(), "aem-build-"));
  const client = new Client({ name: "build-benchmark", version: "1" });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    for (const { name } of components) {
      aem.get("/content/dam/wknd-shared")[name + ".jpg"] = structuredClone(aem.get(ASSET));
      aem.get("/content/wknd/us/en")[name] = { "jcr:primaryType": "cq:Page" };
    }
    let active = 0, peak = 0;
    aem.faults.beforeGet = async path => {
      if (!path.includes("/bench_")) return delay(delayMs);
      peak = Math.max(peak, ++active);
      await delay(delayMs);
      active--;
    };
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], stderr: "ignore",
      env: { AEM_URL: aem.url, AEM_USER: "agent", AEM_PASSWORD: "pw", AEM_ALLOWED_ROOTS: "/content/wknd",
        AEM_TASK_DIR: dir, AEM_READ_CONCURRENCY: String(concurrency) } }));
    const children = () => Object.keys(aem.get(MAIN)).filter(k => aem.get(MAIN + "/" + k));
    const order = [...children(), ...components.map(c => c.name)];
    const checks = components.flatMap(c => [c.image + ".json", c.actions[0].link + ".json"]);
    const readbacks = components.map(c => MAIN + "/" + c.name + ".infinity.json");
    const reads = log => log.filter(r => r.method === "GET" && r.path.includes("/bench_")).map(r => r.path).sort();
    const start = performance.now();
    const preview = await call("aem_build", { page: PAGE, parent: "root/container/container", components, task,
      expect: [{ selector: "body" }] });
    const reviewed = performance.now();
    const boundary = aem.log.length;
    assert.ok(preview.valid, JSON.stringify(preview.errors));
    assert.ok(aem.log.every(r => r.method === "GET"));
    const saved = await call("aem_apply_plan", { previewId: preview.previewId, task, dryRun: false });
    const end = performance.now();
    assert.ok(saved.written && saved.readback.ok, JSON.stringify(saved));
    assert.deepEqual(saved.verification, { ok: true, assertions: 1 });
    assert.deepEqual(reads(aem.log.slice(0, boundary)), checks.sort());
    assert.deepEqual(reads(aem.log.slice(boundary)), [...checks, ...readbacks].sort());
    assert.deepEqual(aem.log.filter(r => r.method === "POST").map(r => r.path), [MAIN]);
    assert.deepEqual(children(), order);
    const receipt = JSON.parse(readFileSync(saved.receipt.file, "utf8"));
    assert.deepEqual(receipt.verifiedOrder, order);
    assert.deepEqual(receipt.nodes.map(n => n.path), components.map(c => MAIN + "/" + c.name));
    for (const { name, title, image, alt, actions } of components) {
      const node = aem.get(MAIN + "/" + name);
      assert.deepEqual([node["jcr:title"], node.fileReference, node.alt, node.actions.item0.link], [title, image, alt, actions[0].link]);
    }
    assert.ok(peak <= concurrency && (concurrency === 1 || peak > 1), `Peak ${peak} for concurrency ${concurrency}`);
    console.log({ concurrency, peak, delayMs, requests: aem.log.length, previewMs: Math.round(reviewed - start),
      applyMs: Math.round(end - reviewed), totalMs: Math.round(end - start) });
    return { content: aem.get(MAIN), nodes: receipt.nodes, warnings: preview.warnings };
  } finally {
    await client.close();
    aem.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const serial = await measure(1);
assert.deepEqual(await measure(4), serial);
