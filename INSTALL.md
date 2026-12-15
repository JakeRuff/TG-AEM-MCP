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

## Preview a purchase journey

For a synthetic visual walkthrough, ask “Preview the nine Travel Guard US purchase pages with purchase-family at 1440 and 390 pixels.” Read [preview.md](plugins/aem-page-builder/recipes/preview.md) for supported scenarios and limitations. This optional mode requires QA Author or local AEM. Chrome only receives the requested page and static presentation assets. Each page loads independently and no forms are submitted.

## Figma

This plugin does not read Figma itself. Connect the Zurich Figma MCP server (`figma-gateway`) once per host with the `/setup-figma-mcp` command, and authenticate it in `/mcp`. Agents then read frames with its `get_metadata`, `get_design_context`, `get_variable_defs` and `get_screenshot` tools. `aem_import_reference` turns a downloaded screenshot PNG into a capture ID for `aem_compare_visual`, `aem_auto_correct` and `aem_find_similar`. In Codex add the same Figma MCP server to its own MCP settings. The guide `design.md` describes the full read-and-compare workflow.

## Use it

See the [bundled workflow list](plugins/aem-page-builder/README.md#choosing-a-workflow) for each skill, the optional reviewer and write reminders.

Try “Compare the current section with a tighter mobile layout at 390 and 1440 pixels. Keep desktop unchanged.” In `aem_render`, use `includeBaseline: true` and scope mobile edits to `atWidths: [390]`. The response contains the original and proposed mobile captures and a single original desktop capture.


Ask in plain words, Claude picks the tools:

- "What can I put in the main container of /content/travelguard/us/en/sandbox?"
- "Add a hero teaser and a two-column text section to that page. Dry run first."
- "Undo the last build for task tg-hero-1210."

Or run a guided workflow:

```
/aem-page-builder:build-from-figma https://www.figma.com/design/KEY/File?node-id=12-345 /content/travelguard/us/en/sandbox tg-hero-1210
/aem-page-builder:migrate-page /content/travelguard/us/en/old-page /content/travelguard/us/en/sandbox tg-migrate-1210
```

Review the dry run before applying. Check readback and the receipt under `<taskDir>/<task>/receipts/`.

## If something is wrong

| Symptom | Fix |
| --- | --- |
| check-setup says the author is unreachable | Check the URL and that the author is running. Change it in Configure options, then start a new conversation |
| 401 or 403 | Wrong user or password, or the account lacks rights on that path |
| "redirected … expired session" | The login-token cookie expired. Paste a fresh one |
| Writes refused "outside AEM_ALLOWED_ROOTS" | Add the path to Writable paths |
| The aem tools are missing | Type `/mcp` and check the plugin's `aem` server shows Connected. If it shows Failed, check `node -v` is 20.18.1 or newer |

## Updating

Maintainers bump the version in server-src with `npm version --no-git-tag-version <version>` and run `npm run bundle`. This syncs both plugin manifests. Test and commit both manifests, the package files and the server together. Both marketplaces use the same repository revision.

## Direct node edits

Set **Direct node edit paths** (`AEM_NODE_ROOTS` for standalone MCP) to a comma-separated list of existing JCR paths. Each entry covers that node and descendants. Leave it empty to disable direct edits. Restart the server and check `nodeRoots` in `aem_info`. For example, to allow one shared policy and one asset’s metadata, use

```text
/conf/site/settings/wcm/policies/site/components/title/policy_1,/content/dam/site/hero.jpg/jcr:content/metadata
```

Use the narrowest paths that fit your work. Direct edits bypass component dialog validation. A shared policy change can affect every page that uses it. The author account’s AEM permissions still apply. Standard page writes, binary uploads and publishing use their existing settings.

1. Point the agent at the exact path. Use `aem_get_node` to inspect direct properties and child names.
2. Call `aem_edit_node` with the following example arguments to preview the change.

   ```json
   {"path":"/content/dam/site/hero.jpg/jcr:content/metadata","task":"hero","set":{"dc:title":"Winter hiking"}}
   ```

3. Review the before and after values. Date properties (listed in `dateProperties`) take an ISO 8601 value such as `2026-01-31T09:00:00Z` and stay dates, stored in UTC. To apply, repeat the same arguments with `dryRun` set to false and the returned `previewId`. Each preview works once in this session for ten minutes. The server checks the targeted values again before posting. A concurrent author can still change them between that check and the POST.
4. Check `readback.ok` and the receipt before retrying. To restore a previous value, preview a new edit using the recorded value.

The tool sets direct properties on existing nodes. It accepts strings, booleans, numbers and nonempty arrays of strings. Arrays replace the entire property. It excludes node deletion, property deletion, protected fields and binary data. Use `aem_upload_assets` for files.

## Site profiles and visual checks

Use Node.js 20.18.1 or newer. Visual tools launch an isolated headless Chrome or Chromium on the MCP machine. The plugin checks standard installation paths. For a custom location set `AEM_CHROME_PATH` to the browser executable in the MCP process environment. The browser uses the configured AEM author credentials on the author origin. Its requests are limited to GET. Interactive sign-in and POST-dependent widgets need separate checks.

1. Run `aem_discover_site` with a root you authorize and a representative page. Review its page candidates, template, mapped policies, DAM folders and components. Use `aem_inventory` to check dialogs and allowed components.
2. Run `aem_learn_patterns` on selected reference pages. To include screenshots and computed styles, pair each relative component path with its unique rendered CSS selector. Example arguments follow.

   ```json
   {
     "siteRoot": "/content/example/en",
     "page": "/content/example/en/home",
     "references": ["/content/example/en/about"],
     "samples": [
       {"page":"/content/example/en/about","section":"root/main/hero","selector":"main .hero","width":1440}
     ]
   }
   ```

3. Run `aem_find_similar` with the same root and page plus a keyword `query` or a `reference` capture ID from `aem_render` or `aem_import_reference` (a Figma screenshot downloaded from the Figma MCP). Visual search ranks sampled sections by pixel difference. Use matching crop and scale. Keyword search uses authored names, types, styles, headings and child types.
4. Preview `aem_clone_section` with the target page, siteRoot, reference page, relative section and destination parent. Check the proposed native tree, omitted properties, links, images and form settings. Apply the same request in this session within ten minutes. A source, destination or policy change requires a fresh preview. It reconstructs dialog fields and child components, skips HTML IDs and resolves styles under target policies. Standard responsive grid widths, offsets and behavior are copied. Check omissions for custom properties.
5. Inspect a section with `aem_inspect_styles`. Use `aem_snapshot` for a before-image. Run `aem_render` with a unique CSS selector at the reference widths. The default widths are 1440, 768 and 390. Compare two capture IDs with `aem_compare_visual`. Zero error means identical RGBA pixels. Check the screenshots for meaningful differences.
6. Preview `aem_auto_correct` with page, relative section, stable wrapper selector, width, reference capture ID and approved `siteRoot` (defaults to the page). Omit `candidates` to test up to 12 alternatives from verified successes and available policy groups, or supply complete style combinations. Use `compareSelector` for a wider crop that includes the wrapper when checking alignment, spacing or image placement. Automatic changes depend on the classes offered by the deployed policy. For up to three additional widths include `otherViews`, for example `[{"width":390,"reference":"<mobile capture ID>"}]`. Each width loads independently. Each trial changes browser classes locally. A candidate must not worsen any supplied view, and its total improvement must exceed a small noise threshold (`minimumGain` in the result). For automatic writes, the wrapper must expose the full component path in `data-cq-resource-path`, `data-cq-path` or `data-resource-path`, or match a unique authored HTML ID. A generic `data-path` alone is insufficient. When `previewOnly` is true, use the captures for review and verify the target before any separate edit. Otherwise, within ten minutes repeat the eligible request in this session with the winning `best.ids` as `approvedStyles` and `dryRun: false`. The preview is single-use. Check `actualViews` and `improved` after writing. A failed verification can leave the change in AEM. Inspect the update receipt before retrying. Repeat for unresolved sections as needed. The tool targets style changes only.
7. Preview `aem_rollback` with the task and build or successful update receipt ID. An optional snapshot ID checks the baseline of a single component update. The tool skips conflicting values. Direct node edits, uploads and publishing have separate recovery procedures.

Profiles live under `AEM_TASK_DIR/profiles`, keyed by instance, authentication identity, root, template and resolved policies. Refresh learned references after content or CSS deployments. Profile data can include page titles. PNGs are kept under `AEM_TASK_DIR/captures` for a week; samples used by a learned profile are kept until the profile is replaced. Use a private task directory for each author.

### Compact tool responses

The default inventory lists containers and allowed types. Use `types` for selected component details or set both `includeFields` and `includeStyles` to true for all details. Pass the last `inventoryId` as `knownId` on repeated requests. Use `refresh: true` after external template or policy edits. Large page reads return an outline by default. Use `section` and `fields` for targeted reads or `full: true` for complete content.

Successful build and update previews return a session-local ID. After reviewing the preview, call `aem_apply_plan` with the same task, `previewId` and `dryRun: false`. The server retains the latest eight valid previews for up to ten minutes and consumes each ID on the first matching attempt. The server checks resolved parameters and prior values for all reviewed updates before writing. If a mapping changes the write, preview again. Include `expect` in the preview to check rendered markup after saving. Inspect failures and receipts before retrying. Use `full: true` for detailed reports.

Reviewed builds and updates recheck selected style classes even if the policy IDs stay the same. When resuming an older batch, inspect the job first. If a styled preview is stale, preview only the remaining pages. To transfer an HTML ID, clear it first and confirm the save before assigning it elsewhere. This keeps an ID reserved if the first write fails.

### Discovery and recovery

`aem_discover_site` samples typography, colors, spacing, layout and accessible width media queries in Chrome at 1440 and 390 pixels by default. Treat them as observations from the supplied page. Pass `widths: []` for repository data alone. Successful corrections enter the profile only after a fresh render shows improvement across the supplied views with no regression.

### Smaller tool responses

- For a visual check use `aem_render` with `compact: true`. You get the same PNGs and capture IDs with metrics for the selected wrapper only. Omit `compact` to also measure up to 100 descendants. For comparisons without image attachments, `summaryOnly: true` takes precedence.
- For an overview use `aem_discover_site` with `compact: true`. It returns the page and preview URL once and lists each section, resource type and styles. Omit `compact` to include search terms per component.
- `limit` controls page candidates. To browse a large component list, set `componentLimit` to 1–100. Pass the returned `nextComponentOffset` as `componentOffset` on the next call until it is null. Each call reads the current page, so start again if the structure changes. Omit both options for the complete list.

Use `aem_build_pages` with a task and an array of up to 20 `plans`, each targeting a different existing page and a parent relative to jcr:content. Review each saved plan and any policy proposals. Shared policy changes require separate approval. Apply with just the returned `jobId` and `dryRun: false`. The job persists under `AEM_TASK_DIR/jobs`. Reuse that ID after a restart, omitting dryRun to inspect progress. Keep the same private task directory and AEM instance.

Each page has its own receipt. Earlier writes stay in place on failure. The server retries transient reads up to twice. An interrupted or uncertain write, changed snapshot or changed sibling order stops the job. Check the receipt and current page before planning any remaining work. Use individual receipts for rollback.

## Preview and integration boundaries

Use `aem_recipes` with `names: ["preview"]` for an example of temporary text and CSS edits. The browser closes after capture. Preview edits never become authored CSS automatically.

The plugin launches isolated Chrome for captures. It does not attach to a personal browser, execute project scripts or build a brand stylesheet.
