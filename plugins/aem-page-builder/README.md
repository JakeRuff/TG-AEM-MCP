# AEM 6.5 Page Builder

Use Claude Code or local Codex with access to the team marketplace and Node.js 20.18.1 or newer.

## Claude Code

```text
/plugin marketplace add JakeRuff/TG-AEM-MCP
/plugin install aem-page-builder@tgaem-plugins
```

Choose user scope to work across projects. The plugin includes its MCP server, dependencies, workflows and reference guides. No project checkout, project instructions, npm install or other MCP server is required.

Open the plugin options and enter your author URL and a non-admin account or login-token cookie. Leave writable paths and direct node paths empty for read-only use. Keep uploads and publishing disabled. Start a new conversation and run `/aem-page-builder:check-setup`. Confirm the target and permissions before proceeding.

## Codex

In a terminal with access to the team repository, run these commands after the release reaches the default branch.

```sh
codex plugin marketplace add JakeRuff/TG-AEM-MCP
codex plugin add aem-page-builder@tgaem-plugins
```

For a local build replace the repository name in the first command with the absolute path to the marketplace root. Restart Codex. The plugin exposes only `aem_info` until configured.

Create `~/.aem-mcp/codex.json` in your private home folder. On macOS or Linux create a private file before entering secrets.

```sh
mkdir -p "$HOME/.aem-mcp"
(umask 077 && touch "$HOME/.aem-mcp/codex.json")
chmod 600 "$HOME/.aem-mcp/codex.json"
```

Edit the file locally. This example is read-only.

```json
{
  "AEM_URL": "https://author.example.com",
  "AEM_USER": "your-author-account",
  "AEM_PASSWORD": "replace-in-your-local-editor"
}
```

Use HTTPS or local HTTP. For SSO replace both basic auth fields with `AEM_COOKIE` containing your login-token cookie. Secrets in this file are plaintext. Restrict access to your account, including on Windows. Keep it out of workspaces and chat.

Optional settings include `AEM_ALLOWED_ROOTS` and `AEM_NODE_ROOTS` as comma-separated paths, `AEM_ALLOW_UPLOADS` and `AEM_ALLOW_PUBLISH` as JSON booleans, and `AEM_SOURCE_URL` with source credentials. The Codex adapter ignores inherited author credentials and write permissions. Restart Codex after changes and ask it to run `aem_info` to check the target and access.

## Shared behavior

Try “Inspect the hero on /content/example/en/home. Show a tighter version at 1440 and 390 pixels without saving.” Replace the example with a page you can read. Chrome or Chromium is needed for visual checks. The second author is optional. Figma designs are read through the Figma MCP server, which you connect separately (see below).

For changes, set writable paths narrowly. Direct node paths separately allow property edits on existing nodes, including shared policies. Review the dry run and verify readback and the rendered page. Publishing requires a separate request.

By default each build checks up to four assets, links or saved components at once. On a busy author, set **Concurrent build reads** in Claude or `"AEM_READ_CONCURRENCY": "1"` in the private Codex profile for serial checks. Use a string from `"1"` to `"4"` and restart the server. This setting does not change write order or permissions.

The server stores evidence and saved work under `CLAUDE_PLUGIN_DATA/tasks` in Claude or `PLUGIN_DATA/tasks` in Codex when available, otherwise `~/.aem-mcp/tasks`. Check the actual folder with `aem_info`. Protect it like author content. Standalone MCP and Claude can override the folder with `AEM_TASK_DIR`.

## Figma

This plugin does not read Figma itself. Connect the Zurich Figma MCP server (`figma-gateway`) once per host with the `/setup-figma-mcp` command, and authenticate it in `/mcp`. Agents then read frames with its `get_metadata`, `get_design_context`, `get_variable_defs` and `get_screenshot` tools. `aem_import_reference` turns a downloaded screenshot PNG into a capture ID for `aem_compare_visual`, `aem_auto_correct` and `aem_find_similar`. In Codex add the same Figma MCP server to its own MCP settings. The guide `design.md` describes the full read-and-compare workflow.

## Choosing a workflow

Ask in plain language or run a skill directly. In Claude use `/aem-page-builder:` followed by a skill name. In Codex select a skill or describe the task.

| Request | Skill |
| --- | --- |
| Find supported components or author a native section | `aem-pages` |
| Review a design, hierarchy or responsive layout | `aem-design` |
| Compare temporary visual alternatives | `aem-preview` |
| Explain a style, policy or class mismatch | `aem-styles` |
| Diagnose an unexpected state or broken form | `aem-troubleshoot` |
| Check saved results against a reference | `aem-verify` |

The existing `check-setup`, `build-from-figma` and `migrate-page` shortcuts remain available. Skills and MCP prompts use the same bundled guides through `aem_recipes`. No project files are needed.

In Codex use `aem-verify` for a review pass. For a substantial redesign in Claude you can request an independent pass by `aem-reviewer`. Supply the page, section selectors, expected behavior, widths and any reference captures. Its tools are limited to inspection and local captures. The main agent owns changes.

When hooks are enabled, both clients get a reminder after a write attempt. Claude also handles tool failures. The reminder asks the agent to verify the outcome or inspect uncertain state before retrying. These reminders never authorize a write, retry a request or upload evidence. AEM permissions and server write scopes still apply.
