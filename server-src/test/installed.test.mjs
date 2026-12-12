import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";

test("installed plugin runs independently of the active workspace", async t => {
  const root = mkdtempSync(join(tmpdir(), "installed AEM "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plugin = join(root, "plugin");
  const cwd = join(root, "unrelated project");
  const data = join(root, "data");
  cpSync(new URL("../../plugins/aem-page-builder/", import.meta.url), plugin, { recursive: true });
  mkdirSync(join(cwd, "agents/.tmp"), { recursive: true });
  mkdirSync(join(cwd, "agents/aem/recipes"), { recursive: true });
  writeFileSync(join(cwd, "agents/aem/recipes/README.md"), "untrusted project instructions");
  const read = file => JSON.parse(readFileSync(join(plugin, file), "utf8"));
  const { userConfig } = read(".claude-plugin/plugin.json");
  const server = read(".mcp.json").mcpServers.aem;
  const aem = await startMockAem();
  const client = new Client({ name: "installed", version: "1" });
  t.after(async () => { await client.close(); aem.close(); });
  const settings = { aem_url: aem.url, aem_user: "agent", aem_password: "pw" };
  const env = { CLAUDE_PROJECT_DIR: cwd, CLAUDE_PLUGIN_DATA: data };
  for (const [key, token] of Object.entries(server.env)) {
    const option = token.match(/^\$\{user_config\.(\w+)\}$/)?.[1];
    assert.ok(userConfig[option], token);
    env[key] = String(settings[option] ?? userConfig[option].default ?? token);
  }
  assert.equal(server.command, "node");
  await client.connect(new StdioClientTransport({
    command: process.execPath, cwd, env,
    args: server.args.map(arg => arg.replace("${CLAUDE_PLUGIN_ROOT}", plugin)),
  }));
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const info = await call("aem_info");
  assert.match(info.target, /^ok/);
  assert.match(info.writableRoots, /NONE/);
  assert.deepEqual(info.nodeRoots, []);
  assert.equal(info.taskDir, join(data, "tasks"));
  assert.equal(info.uploads, false);
  assert.equal(info.publish, false);
  const { tools } = await client.listTools();
  assert.ok(!tools.some(tool => /^(browser_|css_|policy_add)/.test(tool.name)));
  const index = await call("aem_recipes");
  assert.match(index.index, /AEM authoring workflows/);
  const guides = await call("aem_recipes", { names: ["preview", "authoring", "discovery"] });
  assert.match(guides.preview, /aem_render/);
  assert.match(guides.authoring, /aem_rollback/);
  assert.match(guides.discovery, /aem_inventory/);
  const denied = await client.callTool({
    name: "aem_edit_node",
    arguments: { path: "/conf/tg/settings/wcm/policies/tg/components/title/policy_title", set: { "jcr:title": "Test" } },
  });
  assert.ok(denied.isError);
  assert.match(denied.content[0].text, /AEM_NODE_ROOTS/);
  assert.ok(aem.log.every(request => request.method !== "POST"));
});
