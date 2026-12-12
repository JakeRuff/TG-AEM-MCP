// Offline comparison. Pass paths to the previous and current server entry points.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";
import { wkndSite, BIG_PAGE, PAGE, MAIN } from "./wknd-site.mjs";

async function measure(server, compact) {
  const aem = await startMockAem({ repo: wkndSite() });
  const client = new Client({name:"payload-benchmark", version:"1"});
  let calls = 0, bytes = 0;
  try {
    await client.connect(new StdioClientTransport({command:process.execPath, args:[server],
      env:{ AEM_URL:aem.url, AEM_USER:"agent", AEM_PASSWORD:"pw", AEM_ALLOWED_ROOTS:"/content/wknd",
        AEM_TASK_DIR:mkdtempSync(join(tmpdir(),"aem-bench-")) }, stderr:"ignore"}));
    async function request(name, args) {
      const result = await client.callTool({name, arguments:args});
      assert.ok(!result.isError, result.content[0].text);
      calls++;
      bytes += Buffer.byteLength(JSON.stringify({name, arguments:args})) + Buffer.byteLength(result.content[0].text);
      return JSON.parse(result.content[0].text);
    }
    async function read(name, args) {
      let part = await request(name,args);
      if (!part.resultId) return part;
      let json = part.chunk;
      while (part.nextOffset != null) {
        part = await request("aem_read_result",{resultId:part.resultId, offset:part.nextOffset});
        json += part.chunk;
      }
      return JSON.parse(json);
    }
    const parent = "root/container/container";
    const invArgs = compact ? {page:PAGE,container:parent,types:["wknd/components/title"]} : {page:PAGE};
    const first = await read("aem_inventory",invArgs);
    assert.ok(first.components["wknd/components/title"].fields.length);
    const second = await read("aem_inventory",compact ? {...invArgs,knownId:first.inventoryId} : invArgs);
    assert.ok(compact ? second.unchanged : second.components["wknd/components/title"].fields.length);
    const selected = await read("aem_get_page",compact ? {path:BIG_PAGE,section:parent+"/teaser_2",fields:["jcr:title"]} : {path:BIG_PAGE});
    const title = (compact ? selected.values : selected.content.root.container.container.teaser_2)["jcr:title"];
    assert.equal(title,"Teaser 2");
    const task = "benchmark";
    const plan = {page:PAGE, parent, task, components:Array.from({length:12},(_,i)=>({type:"title",name:"sample_"+i,title:title+" / "+i}))};
    const preview = await read("aem_build",compact ? {...plan,expect:[{selector:"body"}]} : plan);
    assert.ok(preview.valid);
    const saved = compact ? await read("aem_apply_plan",{previewId:preview.previewId,task,dryRun:false}) :
      await read("aem_build",{...plan,dryRun:false});
    assert.ok(saved.readback.ok);
    assert.ok(compact ? saved.verification.ok : (await read("aem_check_page",{path:PAGE})).ok);
    assert.equal(aem.get(MAIN+"/sample_11")["jcr:title"],title+" / 11");
    return {version:client.getServerVersion().version,calls,bytes};
  } finally { await client.close(); aem.close(); }
}
const [previous,current] = process.argv.slice(2);
assert.ok(previous && current,"Pass two server entry points");
const before = await measure(previous,false);
const after = await measure(current,true);
console.log({before,after});
assert.ok(after.bytes < before.bytes && after.calls < before.calls);
