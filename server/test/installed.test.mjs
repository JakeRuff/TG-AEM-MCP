// The plugin as Claude Code installs it: copied somewhere else, started from another folder, with
// only the options from its own manifest.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startMockAem } from "./mock-aem.mjs";

test("the installed plugin runs on its own, read-only until paths are allowed", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tg-ai-stack-installed-"));
  const plugin = join(root, "plugin"), data = join(root, "data"), cwd = join(root, "elsewhere");
  cpSync(new URL("../../plugins/tg-ai-stack/", import.meta.url), plugin, { recursive: true });
  mkdirSync(cwd);
  const aem = await startMockAem();
  t.after(() => { aem.close(); rmSync(root, { recursive: true, force: true }); });

  const read = (file) => JSON.parse(readFileSync(join(plugin, file), "utf8"));
  const manifest = read(".claude-plugin/plugin.json");
  const { command, args, env: declared } = read(".mcp.json").mcpServers["TG-AEM"];
  // Every setting the server is started with is an option the user can see.
  const option = (value) => value.match(/^\$\{user_config\.(\w+)\}$/)?.[1];
  for (const [name, value] of Object.entries(declared)) assert.ok(manifest.userConfig[option(value)], `${name} has no plugin option`);
  assert.deepEqual(Object.values(declared).map(option).sort(), Object.keys(manifest.userConfig).sort());

  let client;
  t.after(async () => client?.close());
  const connect = async (chosen = {}) => {
    const settings = { aem_url: aem.url, aem_user: "agent", aem_password: "pw", ...chosen };
    const env = Object.fromEntries(Object.entries(declared).map(([name, value]) => {
      const key = option(value);
      return [name, String(settings[key] ?? manifest.userConfig[key].default)];
    }));
    client = new Client({ name: "installed", version: "1" });
    await client.connect(new StdioClientTransport({ command, cwd, stderr: "ignore",
      args: args.map(arg => arg.replace("${CLAUDE_PLUGIN_ROOT}", plugin)),
      env: { PATH: process.env.PATH, CLAUDE_PLUGIN_DATA: data, ...env } }));
  };
  const call = async (name, input = {}) => {
    const r = await client.callTool({ name, arguments: input });
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };

  assert.equal(manifest.name, "tg-ai-stack");
  assert.equal(manifest.displayName, "TG-AI-Stack");
  await connect();
  assert.equal(client.getServerVersion().name, "TG-AEM");
  assert.equal(client.getServerVersion().version, manifest.version);
  const info = await call("aem_info");
  assert.match(info.target, /^ok/);
  assert.deepEqual(info.writableRoots, []);
  assert.match(info.next, /Read-only session/);
  assert.deepEqual([info.publish, info.targetExport], [false, false]);
  assert.equal(info.taskDir, join(data, "tasks"));
  assert.match(info.guides, /authoring\.md/);
  const { tools } = await client.listTools();
  const known = new Set(tools.map(tool => tool.name));
  assert.deepEqual([...known].sort(), ["aem_apply", "aem_check", "aem_find", "aem_info", "aem_inventory", "aem_migrate", "aem_preview", "aem_read", "aem_visual"]);

  // Guides and skills only name tools that exist, and every guide in the index can be read.
  const names = readdirSync(join(plugin, "guides"));
  const guides = { ...(await call("aem_info", { guides: names.slice(0, 4) })), ...(await call("aem_info", { guides: names.slice(4) })) };
  const skills = readdirSync(join(plugin, "skills")).map(name => readFileSync(join(plugin, "skills", name, "SKILL.md"), "utf8"));
  for (const name of names) {
    assert.match(guides[name], /^# /, name);
    if (name !== "README.md") assert.ok(info.guides.includes(name), `${name} is not in the index`);
  }
  for (const text of [...Object.values(guides), ...skills, client.getInstructions()])
    for (const name of text.match(/\baem_[a-z_]+\b/g) ?? []) assert.ok(known.has(name), `${name} is not a tool`);
  for (const skill of skills) for (const guide of skill.match(/\b[a-z]+\.md\b/g) ?? []) assert.ok(names.includes(guide), `${guide} is not a guide`);

  const refused = await call("aem_preview", { action: "create_page", parent: "/content/tg/us/en", title: "Sample", template: "/conf/tg/settings/wcm/templates/content-page" });
  assert.match(refused.error, /No writable roots/);
  assert.match(refused.error, /NEXT: Stop/);
  assert.ok(aem.log.every(request => request.method !== "POST"));
  await client.close();

  await connect({ allowed_roots: "/content/tg/us/en" });
  const plan = { action: "create_page", parent: "/content/tg/us/en", title: "Installed", template: "/conf/tg/settings/wcm/templates/content-page" };
  const preview = await call("aem_preview", plan);
  assert.equal(aem.get("/content/tg/us/en/installed"), undefined);
  assert.equal((await call("aem_apply", { previewId: preview.previewId })).created, "/content/tg/us/en/installed");
  assert.ok((await call("aem_inventory", { page: "/content/tg/us/en/installed" })).containers.some(c => c.rel === "root/container"));
  assert.match((await call("aem_preview", { ...plan, parent: "/content/other" })).error, /outside AEM_ALLOWED_ROOTS/);
  await client.close();
});

test("one Claude install includes local Chrome and independent Adobe services", async t => {
  const root = mkdtempSync(join(tmpdir(), "tg-chrome-"));
  const plugin = join(root, "plugin");
  cpSync(new URL("../../plugins/tg-ai-stack/", import.meta.url), plugin, { recursive: true });
  const client = new Client({ name: "installed", version: "1" });
  t.after(async () => { await client.close(); rmSync(root, { recursive: true, force: true }); });
  const { mcpServers } = JSON.parse(readFileSync(join(plugin, ".mcp.json"), "utf8"));
  assert.deepEqual(Object.keys(mcpServers).sort(), ["TG-AEM", "adobe-cja", "adobe-target", "chrome-devtools"]);
  assert.equal(mcpServers["adobe-target"].url, "https://targetmcp.adobe.io/mcp");
  assert.equal(mcpServers["adobe-cja"].url, "https://cja-mcp.adobe.io/mcp");
  const { command, args, env } = mcpServers["chrome-devtools"];
  assert.ok(args.includes("--isolated") && args.includes("--headless"));
  await client.connect(new StdioClientTransport({ command, cwd: root, stderr: "pipe",
    args: args.map(arg => arg.replace("${CLAUDE_PLUGIN_ROOT}", plugin)),
    env: { ...env, PATH: process.env.PATH, CLAUDE_PLUGIN_DATA: join(root, "data"), AEM_CHROME_PATH: process.env.AEM_CHROME_PATH || "" } }));
  assert.ok((await client.listTools()).tools.some(t => t.name === "list_pages"));
  if (process.env.AEM_CHROME_PATH) {
    const pages = await client.callTool({ name: "list_pages", arguments: {} });
    assert.ok(!pages.isError, pages.content[0].text);
    assert.match(pages.content[0].text, /about:blank/);
  }
});

test("Codex uses the same TG-AEM bundle without inheriting write permissions", async t => {
  const root = mkdtempSync(join(tmpdir(), "tg-codex-"));
  const plugin = join(root, "plugin");
  cpSync(new URL("../../plugins/tg-ai-stack/", import.meta.url), plugin, { recursive: true });
  const aem = await startMockAem();
  const server = JSON.parse(readFileSync(join(plugin, "mcp.json"), "utf8")).mcpServers["TG-AEM"];
  let client;
  t.after(async () => { await client?.close(); aem.close(); rmSync(root, { recursive: true, force: true }); });
  const connect = async () => {
    client = new Client({ name: "installed", version: "1" });
    await client.connect(new StdioClientTransport({ command: server.command, cwd: root, stderr: "ignore",
      args: server.args.map(arg => arg.replace("${PLUGIN_ROOT}", plugin)),
      env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, PLUGIN_DATA: join(root, "data"),
        AEM_ALLOWED_ROOTS: "/content", AEM_ALLOW_PUBLISH: "true", AEM_ALLOW_TARGET_EXPORT: "true", AEM_TOKEN: "inherited" } }));
    assert.equal(client.getServerVersion().name, "TG-AEM");
    return JSON.parse((await client.callTool({ name: "aem_info", arguments: {} })).content[0].text);
  };
  assert.equal((await connect()).setupRequired, true);
  assert.deepEqual((await client.listTools()).tools.map(t => t.name), ["aem_info"]);
  assert.equal(aem.log.length, 0);
  await client.close();
  mkdirSync(join(root, ".aem-mcp"));
  writeFileSync(join(root, ".aem-mcp", "codex.json"),
    JSON.stringify({ AEM_URL: aem.url, AEM_USER: "agent", AEM_PASSWORD: "pw" }), { mode: 0o600 });
  const info = await connect();
  assert.match(info.target, /^ok/);
  assert.deepEqual([info.writableRoots, info.publish, info.targetExport], [[], false, false]);
  assert.equal((await client.listTools()).tools.length, 9);
});
