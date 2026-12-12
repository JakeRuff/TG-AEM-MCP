# Install and use the AEM 6.5 Page Builder plugin

## Once, for the team (whoever owns this repo)

1. This repository, `JakeRuff/TG-AEM-MCP`, is the marketplace.
2. In the TGAEM-Styles repository, commit `.claude/settings.json` with the marketplace, the plugin and the permission rules:

```json
{
  "extraKnownMarketplaces": {
    "tgaem-plugins": {
      "source": { "source": "github", "repo": "JakeRuff/TG-AEM-MCP" }
    }
  },
  "enabledPlugins": {
    "aem-page-builder@tgaem-plugins": true
  },
  "permissions": {
    "allow": [
      "mcp__plugin_aem-page-builder_aem__aem_info",
      "mcp__plugin_aem-page-builder_aem__aem_inventory",
      "mcp__plugin_aem-page-builder_aem__aem_get_component",
      "mcp__plugin_aem-page-builder_aem__aem_list_templates",
      "mcp__plugin_aem-page-builder_aem__aem_list_pages",
      "mcp__plugin_aem-page-builder_aem__aem_get_page",
      "mcp__plugin_aem-page-builder_aem__aem_map_page",
      "mcp__plugin_aem-page-builder_aem__aem_find_assets",
      "mcp__plugin_aem-page-builder_aem__aem_recipes",
      "mcp__plugin_aem-page-builder_aem__aem_receipts",
      "mcp__plugin_aem-page-builder_aem__aem_check_page",
      "mcp__plugin_aem-page-builder_aem__aem_save_evidence",
      "mcp__plugin_aem-page-builder_aem__figma_get_design"
    ],
    "ask": [
      "mcp__plugin_aem-page-builder_aem__aem_build",
      "mcp__plugin_aem-page-builder_aem__aem_update",
      "mcp__plugin_aem-page-builder_aem__aem_remove",
      "mcp__plugin_aem-page-builder_aem__aem_create_page",
      "mcp__plugin_aem-page-builder_aem__aem_upload_assets",
      "mcp__plugin_aem-page-builder_aem__figma_export_to_dam",
      "mcp__plugin_aem-page-builder_aem__aem_publish"
    ]
  }
}
```

Reads then run without prompts and every write asks first. A dry run of a write tool asks too, because permission rules can't see arguments. If your git host is not GitHub, add the marketplace by hand instead (step 2 below, with your repo's clone URL).

## Each developer

**Needs:** Node.js 20.18.1 or newer (`node -v`), the Claude Code VS Code extension, and an AEM author account that is not admin.

1. **Open TGAEM-Styles in VS Code** and start a Claude Code conversation. Claude Code offers the team marketplace and plugin from the repo's settings; accept both.
2. **No prompt?** Type `/plugins` in the prompt box, add the marketplace `JakeRuff/TG-AEM-MCP` (or its git URL), then install **AEM 6.5 Page Builder**.
3. **Fill in the settings form** when it opens, or later via `/plugins` → AEM 6.5 Page Builder → **More actions** → **Configure options**:

   | Setting | What to enter |
   | --- | --- |
   | AEM author URL | Your dev or sandbox author, e.g. `http://localhost:4502` |
   | AEM user / password | Your author account. The password goes to your system's secure credential store |
   | Login-token cookie | Only if the author has no basic auth (SSO). Copy `login-token=...` from a signed-in browser; it expires |
   | Writable paths | Start with one sandbox page and one DAM folder, comma-separated. Empty = read-only |
   | Allow DAM uploads / publishing | Leave off unless the job needs them |
   | Old AEM author, Figma token | Optional |

4. **Start a new conversation** (settings are read at start) and run `/aem-page-builder:check-setup`. It should report the author as connected and list your writable paths.

Receipts and evidence go to `agents/.tmp/` and the team recipes are read from `agents/aem/recipes/` in the open project, automatically.

## Use it

Ask in plain words, Claude picks the tools:

- "What can I put in the main container of /content/travelguard/us/en/sandbox?"
- "Add a hero teaser and a two-column text section to that page. Dry run first."
- "Undo the last build for task tg-hero-1210."

Or run a guided workflow:

```
/aem-page-builder:build-from-figma https://www.figma.com/design/KEY/File?node-id=12-345 /content/travelguard/us/en/sandbox tg-hero-1210
/aem-page-builder:migrate-page /content/travelguard/us/en/old-page /content/travelguard/us/en/sandbox tg-migrate-1210
```

Claude always shows the dry run first. Approve the write when the plan looks right; it is stored in one request, read back, and a receipt is saved under `agents/.tmp/<task>/receipts/`.

## If something is wrong

| Symptom | Fix |
| --- | --- |
| check-setup says the author is unreachable | Check the URL and that the author is running. Change it in Configure options, then start a new conversation |
| 401 or 403 | Wrong user or password, or the account lacks rights on that path |
| "redirected … expired session" | The login-token cookie expired. Paste a fresh one |
| Writes refused "outside AEM_ALLOWED_ROOTS" | Add the path to Writable paths |
| The aem tools are missing | Type `/mcp` and check the plugin's `aem` server shows Connected. If it shows Failed, check `node -v` is 20.18.1 or newer |

## Updating

The owner rebuilds the server (`server-src/README.md`), raises `version` in `plugins/aem-page-builder/.claude-plugin/plugin.json` and pushes. Teammates get the update from `/plugins`. Your settings are kept.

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

3. Run `aem_find_similar` with the same root and page plus a Figma frame URL in `figmaUrl`, a keyword `query` or a `reference` capture ID from `figma_preview` or `aem_render`. Visual search ranks sampled sections by pixel difference. Use matching crop and scale. Keyword search uses authored names, types, styles, headings and child types.
4. Preview `aem_clone_section` with the target page, siteRoot, reference page, relative section and destination parent. Check the proposed native tree, omitted properties, links, images and form settings. Apply the same request in this session within ten minutes. A source, destination or policy change requires a fresh preview. It reconstructs dialog fields and child components, skips HTML IDs and resolves styles under target policies. Standard responsive grid widths, offsets and behavior are copied. Check omissions for custom properties.
5. Inspect a section with `aem_inspect_styles`. Use `aem_snapshot` for a before-image. Run `aem_render` with a unique CSS selector at the reference widths. The default widths are 1440, 768 and 390. Compare two capture IDs with `aem_compare_visual`. Zero error means identical RGBA pixels. Check the screenshots for meaningful differences.
6. Preview `aem_auto_correct` with page, relative section, stable wrapper selector, width, reference capture ID and approved `siteRoot` (defaults to the page). Omit `candidates` to test up to 12 alternatives from verified successes and available policy groups, or supply complete style combinations. Use `compareSelector` for a wider crop that includes the wrapper when checking alignment, spacing or image placement. Automatic changes depend on the classes offered by the deployed policy. For up to three additional widths include `otherViews`, for example `[{"width":390,"reference":"<mobile capture ID>"}]`. Each width loads independently. Each trial changes browser classes locally. A candidate must not worsen any supplied view, and its total improvement must exceed a small noise threshold (`minimumGain` in the result). Within ten minutes repeat the same request in this session with the winning `best.ids` as `approvedStyles` and `dryRun: false`. The preview is single-use. Check `actualViews` and `improved` after writing. A failed verification can leave the change in AEM. Inspect the update receipt before retrying. Repeat for unresolved sections as needed. The tool targets style changes only.
7. Preview `aem_rollback` with the task and build or successful update receipt ID. An optional snapshot ID checks the baseline of a single component update. The tool skips conflicting values. Direct node edits, uploads and publishing have separate recovery procedures.

Profiles live under `AEM_TASK_DIR/profiles`, keyed by instance, authentication identity, root, template and resolved policies. Refresh learned references after content or CSS deployments. Profile data can include page titles. PNGs are kept under `AEM_TASK_DIR/captures` for a week; samples used by a learned profile are kept until the profile is replaced. Use a private task directory for each author.

### Discovery and recovery

`aem_discover_site` samples typography, colors, spacing, layout and accessible width media queries in Chrome at 1440 and 390 pixels by default. Treat them as observations from the supplied page. Pass `widths: []` for repository data alone. Use `summaryOnly: true` on `aem_render` for capture IDs and wrapper metrics during repeated comparisons. Successful corrections enter the profile only after a fresh render shows improvement across the supplied views with no regression.

Use `aem_build_pages` with a task and an array of up to 20 `plans`, each targeting a different existing page and a parent relative to jcr:content. Review each saved plan and any policy proposals. Shared policy changes require separate approval. Apply with just the returned `jobId` and `dryRun: false`. The job persists under `AEM_TASK_DIR/jobs`. Reuse that ID after a restart, omitting dryRun to inspect progress. Keep the same private task directory and AEM instance.

Each page has its own receipt. Earlier writes stay in place on failure. The server retries transient reads up to twice. An interrupted or uncertain write, changed snapshot or changed sibling order stops the job. Check the receipt and current page before planning any remaining work. Use individual receipts for rollback.
