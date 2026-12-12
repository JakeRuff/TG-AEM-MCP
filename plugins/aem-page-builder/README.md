# AEM 6.5 Page Builder

Install in Claude Code with access to the team marketplace and Node.js 20.18.1 or newer.

```text
/plugin marketplace add JakeRuff/TG-AEM-MCP
/plugin install aem-page-builder@tgaem-plugins
```

Choose user scope to work across projects. The plugin includes its MCP server, dependencies, workflows and reference guides. No project checkout, project instructions, npm install or other MCP server is required.

Open the plugin options and enter your author URL and a non-admin account or login-token cookie. Leave writable paths and direct node paths empty for read-only use. Keep uploads and publishing disabled. Start a new conversation and run `/aem-page-builder:check-setup`. Confirm the target and permissions before proceeding.

Try “Inspect the hero on /content/example/en/home. Show a tighter version at 1440 and 390 pixels without saving.” Replace the example with a page you can read. Chrome or Chromium is needed for visual checks. The Figma token and second author are optional.

For changes, set writable paths narrowly. Direct node paths separately allow property edits on existing nodes, including shared policies. Review the dry run and verify readback and the rendered page. Publishing requires a separate request.

The server stores evidence and saved work under `CLAUDE_PLUGIN_DATA/tasks` when available, otherwise `~/.aem-mcp/tasks`. Check the actual folder with `aem_info`. Protect it like author content. An explicit `AEM_TASK_DIR` overrides both defaults.
