import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";

for (const host of ["claude", "codex"]) test(host + " plugin runs independently of the active workspace", async t => {
  const codex = host === "codex";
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
  const server = read(codex ? "mcp.json" : ".mcp.json").mcpServers.aem;
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
  for (const name of ["plugin.json", ".claude-plugin/plugin.json"]) assert.equal(read(name).version, version);
  const aem = await startMockAem();
  let client;
  t.after(async () => { await client?.close(); aem.close(); });
  const settings = { aem_url: aem.url, aem_user: "agent", aem_password: "pw", read_concurrency: "2" };
  const env = { HOME: root, USERPROFILE: root, CLAUDE_PROJECT_DIR: cwd };
  if (codex) {
    Object.assign(env, { PLUGIN_DATA: data, PLUGIN_ROOT: plugin, AEM_ALLOWED_ROOTS: "/content", AEM_ALLOW_PUBLISH: "true" });
    mkdirSync(join(root, ".aem-mcp"));

  } else env.CLAUDE_PLUGIN_DATA = data;
  for (const [key, token] of Object.entries(server.env ?? {})) {
    const option = token.match(/^\$\{user_config\.(\w+)\}$/)?.[1];
    assert.ok(userConfig[option], token);
    env[key] = String(settings[option] ?? userConfig[option].default ?? token);
  }
  assert.equal(server.command, "node");
  const args = server.args.map(arg => arg.replace(codex ? "${PLUGIN_ROOT}" : "${CLAUDE_PLUGIN_ROOT}", plugin));
  const connect = async () => {
    client = new Client({ name: "installed", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd, env, args }));
    assert.equal(client.getServerVersion().version, version);
  };
  const profile = join(root, ".aem-mcp/codex.json");
  const configure = roots => {
    if (codex) writeFileSync(profile, JSON.stringify({
      AEM_URL: aem.url, AEM_USER: "agent", AEM_PASSWORD: "pw", AEM_ALLOWED_ROOTS: roots, AEM_READ_CONCURRENCY: "2", FIGMA_TOKEN: "retired-test-setting",
    }), { mode: 0o600 });
    else env.AEM_ALLOWED_ROOTS = roots;
  };
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  if (codex) {
    await connect();
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ["aem_info"]);
    assert.equal((await call("aem_info")).setupRequired, true);
    await client.close();
    const invalid = () => spawnSync(process.execPath, args, { env, cwd, encoding: "utf8", timeout: 5000 });
    writeFileSync(profile, '{"AEM_PASSWORD":"sensitive-sample",', { mode: 0o600 });
    const bad = invalid();
    assert.equal(bad.status, 1);
    assert.doesNotMatch(bad.stderr, /sensitive-sample/);
    if (process.getuid) {
      configure("");
      chmodSync(profile, 0o644);
      assert.match(invalid().stderr, /mode 600/);
      chmodSync(profile, 0o600);
    }
    configure("");
  }
  await connect();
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
  const names = ["design", "styles", "troubleshooting", "verification", "transfer"];
  const references = await call("aem_recipes", { names });
  for (const name of names) assert.match(references[name], /^# /);
  for (const [name, args, guide] of [
    ["migrate_page", { source: "/content/example/en" }, "transfer.md"],
    ["build_page_from_figma", { figmaUrl: "https://www.figma.com/design/example" }, "design.md"],
  ]) {
    const prompt = await client.getPrompt({ name, arguments: { page: "/content/target", task: "test", ...args } });
    assert.ok(prompt.messages[0].content.text.includes(guide));
  }
  const prefix = codex ? "mcp__aem__" : "mcp__plugin_aem-page-builder_aem__";
  const reviewer = readFileSync(join(plugin, "agents/aem-reviewer.md"), "utf8");
  const allowed = reviewer.match(/^tools: (.+)$/m)[1].split(", ");
  if (!codex) {
    assert.ok(allowed.includes(prefix + "aem_get_page"), "Reviewer needs the authored subtree");
    for (const tool of allowed) {
      assert.ok(tool.startsWith(prefix));
      const entry = tools.find(t => prefix + t.name === tool);
      assert.ok(entry, tool);
      assert.ok(!entry.inputSchema.properties?.dryRun);
    }
  }
  const { hooks } = read(codex ? "hooks/codex.json" : "hooks/hooks.json");
  for (const event of codex ? ["PostToolUse"] : ["PostToolUse", "PostToolUseFailure"]) {
    const [rule] = hooks[event];
    const matcher = new RegExp(rule.matcher);
    for (const tool of tools)
      assert.equal(matcher.test(prefix + tool.name), !!tool.inputSchema.properties?.dryRun, tool.name);
    assert.ok(!matcher.test("mcp__other__aem_build"));
    const run = dryRun => execFileSync(process.execPath, [join(plugin, "hooks/verify.mjs")], {
      cwd, encoding: "utf8", input: JSON.stringify({ hook_event_name: event, tool_name: prefix + "aem_build",
        tool_input: { dryRun }, tool_response: "untrusted response" }),
    });
    assert.equal(run(true), "");
    assert.equal(run(undefined), "");
    const output = JSON.parse(run(false)).hookSpecificOutput;
    assert.equal(output.hookEventName, event);
    assert.doesNotMatch(output.additionalContext, /untrusted/);
    assert.match(output.additionalContext, event === "PostToolUse" ? /without preview/ : /retry/);
  }
  const denied = await client.callTool({
    name: "aem_edit_node",
    arguments: { path: "/conf/tg/settings/wcm/policies/tg/components/title/policy_title", set: { "jcr:title": "Test" } },
  });
  assert.ok(denied.isError);
  assert.match(denied.content[0].text, /AEM_NODE_ROOTS/);
  assert.ok(aem.log.every(request => request.method !== "POST"));
  await client.close();
  configure("/content/tg/us/en");
  await connect();
  const plan = { parentPath: "/content/tg/us/en", name: "Sample", title: "Sample", template: "/conf/tg/settings/wcm/templates/content-page" };
  assert.equal((await call("aem_create_page", plan)).dryRun, true);
  assert.equal(aem.get("/content/tg/us/en/sample"), undefined);
  const page = (await call("aem_create_page", { ...plan, dryRun: false })).created;
  assert.equal(page, "/content/tg/us/en/sample");
  const inventory = await call("aem_inventory", { page });
  assert.ok(inventory.containers.some(c => c.rel === "root/container"));
  // Exercise the installed adapter, including the private profile in Codex.
  let active = 0, peak = 0;
  aem.faults.beforeGet = async path => {
    if (!path.startsWith("/content/check_")) return;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 40));
    active--;
  };
  const items = Array.from({ length: 4 }, (_, i) => ({ linkURL: "/content/check_" + i, text: "Check" }));
  const preview = await call("aem_build", { page, parent: "root/container", components: [{ type: "linklist", items }] });
  assert.equal(peak, 2, JSON.stringify(preview));
  assert.equal(preview.errors.filter(e => e.includes("Internal link target not found")).length, 4);
  const outside = await client.callTool({ name: "aem_create_page", arguments: { ...plan, parentPath: "/content/other", dryRun: false } });
  assert.ok(outside.isError);
  assert.match(outside.content[0].text, /outside AEM_ALLOWED_ROOTS/);
});
