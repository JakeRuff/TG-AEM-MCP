# TG-AI-Stack

One Claude Code plugin for authoring, migration, design checks and experiments on AEM 6.5. The custom MCP server is **TG-AEM**.

## Install

Use a current Claude Code with Node.js 24.5+ on PATH and Google Chrome installed. Node 22.19+ on the 22.x line also works. Team members need no npm install, separate MCP setup files or repository checkout.

Run this command in Claude Code.

```text
/plugin install tg-ai-stack --marketplace JakeRuff/TG-AEM-MCP
```

1. Use `/plugin configure tg-ai-stack@tgaem-plugins` to enter the AEM author URL and your own account or login-token cookie. Use HTTPS for remote authors. Enter secrets only in the private settings. Leave both writable path lists empty to start.
2. Add the companion MCPs once at user scope, then use `/mcp` to authenticate the Adobe services you need with your organization. The plugin no longer bundles them, so each is defined once and signed in once.

```text
claude mcp add -s user --transport http adobe-target https://targetmcp.adobe.io/mcp
claude mcp add -s user --transport http adobe-cja https://cja-mcp.adobe.io/mcp
claude mcp add -s user chrome-devtools -- npx -y chrome-devtools-mcp@1.16.0 --autoConnect
```

   Existing managed Figma users keep `figma-gateway`. The plugin adds no second Figma connection.
3. Start a fresh session and run `/tg-ai-stack:check-setup`. Try “Inspect this page and tell me which components and styles its main container allows.”

For an unpublished checkout, run `claude plugin install tg-ai-stack --marketplace "$PWD"` at the repository root. The marketplace name stays `tgaem-plugins` for existing clients. See [Claude installation](https://code.claude.com/docs/en/plugins/install).

## Connections

| Service | Supplied by this install | Access |
| --- | --- | --- |
| TG-AEM | Bundled server, nine tools, AEM guides and synthetic purchase fixtures | Your AEM account and the scopes below |
| Chrome DevTools | Not bundled. Add `chrome-devtools-mcp` at user scope (see Install) | Attaches to your running Chrome with `--autoConnect` |
| [Adobe Target](https://experienceleague.adobe.com/en/docs/target/using/mcp/target-mcp-get-started) | Not bundled. Add at user scope (see Install) | Adobe sign-in and Target workspace permissions |
| [Customer Journey Analytics](https://developer.adobe.com/analytics-mcp/docs/guides/) | Not bundled. Add at user scope (see Install) | Adobe sign-in and CJA MCP/data view access |
| Figma | Existing managed connector | Company setup via `/setup-figma-mcp` if missing |

TG-AEM uses a separate, authenticated browser for author screenshots (local Chrome; set `AEM_CHROME_PATH` for a custom executable). The Adobe services use their own permissions. Restrict access in Adobe as needed. AEM write settings govern TG-AEM only.

## Working safely

- **Read first.** Use `aem_info`, `aem_find`, `aem_inventory`, `aem_read` and `aem_migrate`. The optional migration author is read-only. Use `aem_check` for served markup and `aem_visual` for browser captures and comparisons.
- **Scope changes.** Grant narrow content or DAM paths under writable paths. Direct node edit paths are a separate permission for explicit property edits. Uploads, publishing and AEM-to-Target export each require their own switch and an applicable writable path. Leave them off unless needed.
- **Review before applying.** `aem_preview` and visual tuning can produce a single-use preview ID valid for ten minutes in one server session. Review the proposal before `aem_apply`. An explicit build or edit request on a named page covers routine additions and refinements there unless the user wants to review first. Other writes and destructive changes need separate authorization. The ID binds the operation and does not authenticate a human.
- **Verify.** Check the receipt and saved content. If a request is interrupted, inspect the task receipts before retrying. AEM accepting replication or export leaves public delivery or the Target offer unverified. Confirm separately.
- **Protect local data.** The plugin data directory can contain authored text, receipts, migration maps, saved jobs, screenshots and learned references. Keep it private. Avoid sensitive input in mockups. Public migration URLs and asset downloads do not receive AEM credentials.

Use `aem-author` for pages and fragments, `aem-inspect` for read-only diagnosis and `experiment` for Target and CJA. Design requests can select `build-from-figma` automatically. The explicit commands `/tg-ai-stack:build-from-figma` and `/tg-ai-stack:migrate-page` remain available.

Full-page reviews after a save include desktop, tablet and mobile views through the footer. Use measured style targets to compare allowed choices in Chrome. Check the served copy against authored components and inspect the session receipt summary. Asset search supports multiple visual concepts under a scoped DAM root. Review reported issues and nested text styles alongside the images. See the [design workflow](plugins/tg-ai-stack/guides/design.md) and [visual checks](plugins/tg-ai-stack/guides/visual.md). Inventory now returns the complete allowed set even with filtered details. In scripts, pass each style option’s `input` to preview.

## Moving from Page Builder or Lite

Page Builder exposed 38 AEM tools. Lite introduced eight grouped tools and a shared review flow. TG-AEM keeps the grouped interface, adds a dedicated migration tool and restores batch work, DAM uploads, scoped node edits and synthetic purchase previews.

| Previous workflow | TG-AEM equivalent |
| --- | --- |
| Page, component, policy and site discovery | aem_find, aem_inventory and aem_read |
| Legacy extraction and AEM source mapping | aem_migrate |
| Rendering, comparison and style trials | aem_visual and aem_check |
| Build, edit, upload, fragment, export and recovery | aem_preview followed by aem_apply |
| Recipes and task history | aem_info with guides and aem_read with view receipts |

Direct QueryBuilder calls and arbitrary evidence-file writes are retired. Use scoped discovery, task receipts, snapshots and migration maps. Existing scripts that call the old tool names need updating.

1. Before disabling an old plugin, record the taskDir reported by its `aem_info`. Back up that directory privately. Old Page Builder uses `tasks` and Lite uses `lite-tasks`. Disable both old plugins to avoid duplicate tools. If uninstalling, use `claude plugin uninstall <old-id>@tgaem-plugins --keep-data` with `aem-page-builder` or `aem-lite`.
2. Install TG-AI-Stack and configure the account and scopes afresh. Existing preview IDs expire. Check the new target and taskDir with `aem_info`.
3. If history is needed, copy only the relevant `<task>/receipts` folders into the new taskDir under the same task names. Preserve originals and skip existing files. Verify the target URL, task, receipt and current content before recovery. Review interrupted work afresh. Never reuse old approvals or migrate write grants.

## Maintaining the plugin

[Server development and release checks](server/README.md) cover the single source tree, tests and reproducible bundles. [Plugin details](plugins/tg-ai-stack/README.md) include the optional Codex adapter.
