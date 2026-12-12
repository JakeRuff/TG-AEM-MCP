# aem65-page-builder-mcp

An MCP server that lets agents build **AEM 6.5 (non-LTS) pages** from a Figma design, or migrate an existing page, as native authored content.

It follows the same rules as the TGAEM-Styles `agents/aem` toolkit:

1. Discover what the page supports.
2. Write a plan.
3. Dry run.
4. Write, in one request.
5. Read back and save a receipt.
6. Verify visually in the browser.

It runs as a standalone server over HTTP to AEM author, so agents can use it without an editor tab, and receipts and evidence are saved to disk.

It only uses APIs that exist on classic 6.5 service packs: Sling GET/POST (`@TypeHint`, `@Delete`, `:order`), WCMCommand `createPage`, QueryBuilder, the Granite CSRF token, the Assets HTTP API, `/bin/replicate.json` and `/mnt/override` dialog merging.

## Verification

- **Tested against real content, not against a live instance.** The tests run the server against Adobe's real Core Component dialogs and the real WKND templates, policies and pages (`test/fixtures`), served by a mock AEM that follows Sling's limit on deep JSON reads. No AEM 6.5 instance was available, so the items under [Check on your instance first](#check-on-your-instance-first) are still open.
- 0.2.1 fixes 15 defects found by reviewing 0.2 that way. `node test/probes.mjs <dist/index.js>` reproduces each of them against any build.

## How it fits with the browser toolkit

| Concern | This server | Browser tools (unchanged) |
| --- | --- | --- |
| Template, containers, allowed components (groups expanded) | `aem_inventory` | `AEM.inventory()` |
| Dialog fields (merged override → `/apps` → `/libs`, includes, multifields, checkboxes, type hints, conditional fields) | `aem_inventory`, `aem_get_component` | same |
| Policy styles per container: labels or class strings → `cq:styleIds` | `aem_build`, `aem_update` | same |
| Build plan → validate → one request → readback → receipt | `aem_build` | `AEM.build()` |
| Update with expected current values | `aem_update` | `AEM.update()` |
| Receipt-based recovery | `aem_remove` | `AEM.remove()` |
| Legacy map with forms and XFs one level deep | `aem_map_page` | `LEGACY.map()` |
| Figma structure | `figma_get_design` (REST) | `figma.js` (also bound variables) |
| Rendering and visual comparison | `aem_render`, `aem_inspect_styles`, `aem_compare_visual`, `aem_auto_correct` | render-check, `AEM.compare`, live-snapshot/diff |
| Policy edits | `aem_get_node`, `aem_edit_node` under `AEM_NODE_ROOTS` | `policy.js` with explicit authorization |

Differences from `aem.js` worth knowing:

- **`aem_remove`** compares the whole recorded subtree, including multifield rows, and compares again right before each delete.
- **`aem_update`** writes each component in one request, including replacing a multifield, and keeps its receipt when a later component fails.
- **Panels:** items of an accordion, tabs or carousel must be what that panel's policy allows. Only where the template maps no such policy are items limited to Containers.
- **Receipts** live in `<AEM_TASK_DIR>/<task>/receipts/*.json`. A write is refused before it starts if that folder cannot be written.

There is no transaction across components in an update, and a small window remains between the last re-read and the POST.

## Site profiles and visual checks in 0.3.0

See [the setup and example](../INSTALL.md#site-profiles-and-visual-checks). Run the full browser integration suite with `AEM_CHROME_PATH=/usr/bin/chromium npm test` or set the equivalent path for your platform. Without this variable the browser test skips.

## Working from a reference in 0.2.5

- Use `figma_preview` with a Figma frame URL and `FIGMA_TOKEN` to see the rendered PNG alongside the structure from `figma_get_design`. For large designs, use a section’s `nodeId` or a lower `scale`.
- Give `aem_get_component` an `exampleRoot` such as `/content/site/en/reference` and `exampleLimit` from 1 to 5. The default returns one example from the supplied page. Without a page or explicit root the search starts at /content. Multiple examples include the original `example` and an `examples` array.
- Use `aem_rendered_section` with a page path, CSS selector and zero-based index to compare the markup of a working section and your target. It returns server HTML with scripts, styles, templates and input values removed. Use browser tools for computed styles, screenshots and client-side interactions.

## Large responses in 0.2.4

Responses over 90,000 characters return a JSON envelope. Append each `chunk` in order, calling `aem_read_result` with the same `resultId` and the returned `nextOffset` as `offset` until it is null. Parse the combined text once. The server retains the last four large results in memory for the session. If a write result expires, inspect its receipt and the current page before retrying.

Migration maps preserve full text, rich-text flags and responsive settings. Build readback checks the requested placement against all siblings. Check `readback.ok` even when `written` is true.

## Tools

**Discovery (read-only)**

- `aem_info`: connection status and write boundaries.
- `aem_inventory`: containers, what each allows, dialog fields, and the style policy that applies to each component *in each container*.
- `aem_get_component`: full dialog, the policy for a given container (styles, settings such as allowed heading levels), one real usage.
- `aem_list_templates`, `aem_list_pages`, `aem_get_page`
- `aem_map_page`: the migration map.
- `aem_find_assets`: searches the DAM by path, format and dimensions.
- `aem_query`: read-only QueryBuilder.
- `aem_recipes`: serves your `agents/aem/recipes` markdown.

**Writes (all `dryRun: true` by default)**

- `aem_create_page`
- `aem_build`, `aem_update`, `aem_remove`, `aem_receipts`
- `aem_save_evidence`
- `aem_check_page`: server-side status and include errors, not a visual check.
- `aem_upload_assets`, `figma_export_to_dam`: only with `AEM_ALLOW_UPLOADS=true`.
- `aem_publish`: only with `AEM_ALLOW_PUBLISH=true`.

**Other:** `figma_get_design`, `legacy_fetch_page` (non-AEM or publish URLs).

**Prompts:** `build_page_from_figma` and `migrate_page` walk an agent through the whole workflow, including the browser verification steps.

### What `aem_build` checks

- The page and parent exist, the parent is a container, and the page uses the template the plan names (optional `template`).
- Each component is allowed by its container's policy (`group:` entries expanded). Short `type` names must match exactly one allowed component.
- Fields exist in the deployed dialog. Select and radio values are valid options, including the static options of a datasource-driven select.
- Required fields are present. A field the dialog only shows in some states gives a warning instead; `null` leaves a required field empty on purpose.
- Styles exist in the policy that applies in that container, and single-select groups get one option.
- Rich text passes an allowlist: no `on*` attributes, no `javascript:`/`data:` links, `text-align` as the only inline style.
- Internal `/content` links, page pickers and DAM references exist.
- Images have `alt`, `isDecorative: true`, or an explicit `altValueFromDAM: true`.
- HTML ids are unique on the page; node names are unique among siblings; `position` names an existing sibling.
- At most 300 components per plan, 100 changes per update.

Values are stored the way saving the dialog stores them: strings unless the dialog has a `@TypeHint`, `textIsRich=true` next to rich text, the dialog's hidden inputs, and inheritance switches turned off where a plan gives its own image, alt or caption.

## Plan syntax

Same shape as `AEM.build`:

```json
{
  "page": "/content/travelguard/us/en/sample",
  "parent": "root/container",
  "position": "last",
  "dryRun": true,
  "task": "tg-landing-1209",
  "components": [
    {
      "type": "container",
      "name": "intro",
      "styles": ["Spacing / Large"],
      "children": [
        { "type": "title", "title": "A native AEM heading", "level": "h2" },
        { "type": "text", "text": "<p>Body copy with a <a href=\"/content/travelguard/us/en.html\">link</a></p>" },
        { "type": "image", "image": "/content/dam/travelguard/hero.jpg", "alt": "Family at the airport" },
        { "type": "teaser", "title": "Plans", "actions": [{ "link": "/content/travelguard/us/en/plans", "text": "Compare plans" }] }
      ]
    }
  ]
}
```

Fields go inline or under `fields`. A field the dialog writes to a child node is addressed by its path: `"fields": { "image/fileReference": "/content/dam/…" }`. Aliases: `title→jcr:title`, `description→jcr:description`, `image→fileReference`, `level→type`, `link/url→linkURL`, `panelTitle→cq:panelTitle`.

## Packaging for the plugin

This folder is the server's source. The plugin runs a single bundled file, built with:

```sh
npm install
npm test                 # 57 tests with AEM_CHROME_PATH
npm run bundle           # writes ../plugins/aem-page-builder/server/aem-server.mjs
AEM_MCP_SERVER=../plugins/aem-page-builder/server/aem-server.mjs npm test   # same tests against the bundle
```

Commit the bundle and raise `version` in `plugins/aem-page-builder/.claude-plugin/plugin.json`, or teammates keep the old version.

## Setup without the plugin

```sh
npm install
npm run build
npm test                              # 57 tests with AEM_CHROME_PATH: MCP client → server → mock AEM with real dialogs and policies
node test/probes.mjs dist/index.js    # the 15 review probes against this build
```

### Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `AEM_URL` | Author URL, e.g. `http://localhost:4502` |
| `AEM_USER` / `AEM_PASSWORD` | Basic auth. Use a dedicated author account whose ACLs are limited to the brand content and DAM paths. Never use admin. |
| `AEM_COOKIE` | Alternative to basic auth: a `login-token=…` cookie from an authenticated session (expires). |
| `AEM_NODE_ROOTS` | Direct property edit scopes, disabled by default. See [direct node edits](../INSTALL.md#direct-node-edits). |
| `AEM_ALLOWED_ROOTS` | **Required for standard authoring tools.** Comma-separated, e.g. `/content/travelguard,/content/dam/travelguard`. Enforced inside the HTTP client for every write. |
| `AEM_SOURCE_URL`, `AEM_SOURCE_USER`, `AEM_SOURCE_PASSWORD` / `AEM_SOURCE_COOKIE` | Optional older instance to migrate from. The client for it cannot write. |
| `AEM_ALLOW_UPLOADS` | `true` to enable DAM uploads (default off) |
| `AEM_ALLOW_PUBLISH` | `true` to enable replication (default off) |
| `AEM_TASK_DIR` | Receipts and evidence, e.g. `…/TGAEM-Styles/agents/.tmp` |
| `AEM_RECIPES_DIR` | e.g. `…/TGAEM-Styles/agents/aem/recipes` |
| `FIGMA_TOKEN` | Optional Figma personal access token for the REST tools |

### Claude Code (`.mcp.json` in the TGAEM-Styles repo)

```json
{
  "mcpServers": {
    "aem": {
      "command": "node",
      "args": ["/absolute/path/to/aem65-page-builder-mcp/dist/index.js"],
      "env": {
        "AEM_URL": "http://localhost:4502",
        "AEM_USER": "agent-author",
        "AEM_PASSWORD": "${AEM_AGENT_PASSWORD}",
        "AEM_ALLOWED_ROOTS": "/content/travelguard,/content/dam/travelguard",
        "AEM_TASK_DIR": "/path/to/TGAEM-Styles/agents/.tmp",
        "AEM_RECIPES_DIR": "/path/to/TGAEM-Styles/agents/aem/recipes"
      }
    }
  }
}
```

Keep the password in your shell environment, not in the file. The `AEM_ALLOWED_ROOTS` paths above are examples; set them to your real brand roots. The same block works for any MCP client that launches stdio servers.

## Check on your instance first

These rest on how AEM 6.5 and Sling behave, and could only be tested here against a mock:

1. **One-request build.** Dry-run then write a three-component plan on a sandbox page. Confirm the nodes, their order, and that the receipt's readback is clean.
2. **Large pages.** Run `aem_map_page` on your biggest page and compare the component count with CRXDE. Sling answers deep reads over 200 nodes with HTTP 300; the server then reads the tree in parts.
3. **Dialogs.** Compare `aem_get_component` for two of your brand components with their real dialogs: `/mnt/override/apps/<rt>/_cq_dialog.infinity.json` is tried first, then the super-type chain.
4. **Policies.** Pick a component that has different styles in two containers of one template and confirm `aem_inventory` shows both.
5. **Asset search.** Confirm `aem_find_assets` returns format and dimensions (QueryBuilder `p.properties` with relative paths).
6. **Permissions.** Confirm the agent account can POST under your content roots and nowhere else.

## Known limits

- **Reads are not fenced.** `aem_query` and `aem_get_page` can read any path the account can read. Limit the account's ACLs.
- **URL tools reach any host.** `legacy_fetch_page` and uploads from `sourceUrl` fetch whatever URL they are given.
- **Dry run and write are separate calls.** Nothing proves the plan that is written is the plan that was reviewed. The write validates again and compares the parent just before posting, but there is no lock.
- **Static templates:** allowed children come from `/etc/designs`, which is not read. The server warns and skips that check.
- **Datasource selects:** options AEM computes at render time are checked only against the dialog's static fallback list, if it has one. The policy's own settings (such as `allowedTypes`) are shown by `aem_inventory`.
- **`cheerio`** (HTML parsing) carries four moderate advisories in its selector parser with no non-breaking fix. Selectors here come from the tool caller, not from fetched pages.

## Changes in 0.2.1

Found by running 0.2 against real dialogs, templates and pages:

- Pages over Sling's 200-node read limit were read incomplete without any error. Trees are now read completely.
- Rich text was stored without `textIsRich`, which makes Core Text print the markup as text.
- Heading levels were not checked on the real Title dialog, which declares `./type` twice.
- Decorative images, Embed in URL mode, Teaser calls to action and Teaser images were refused. Conditional required fields, bare multifield item names and Core's `imagedelegate` include are now handled.
- Page pickers were not checked like links.
- Styles and allowed components came from the first policy mapping found, not the container's own.
- A dialog field on a child node (`./image/fileReference`) became an illegal property name.
- A build was one request per top-level component, so a failure left earlier ones behind. It is now one request.
- A second parallel tool call could be told a component was not deployed.
- An update lost its receipt when a later component failed, could not clear styles, and compared multifield rows by node name.
- Asset search returned no format or size with QueryBuilder's nested hits.
- Checkboxes and numbers were stored typed where the dialog stores strings.
- Panel items were forced to be Containers even where the panel's policy allows other components.
- The write guard relied on each tool calling it; it now sits in the HTTP client, and the source-instance client cannot write.
- Added: unique-id check, optional template check, position check, receipts for created pages, receipt-folder check before any write, `refresh` on `aem_inventory`.

## Compare live authoring runs

Use a staging author with read access and Chrome. Give each agent the same mockup, content, template and time budget. Run one with MCP and one independently on separate copies. Record elapsed seconds and human interventions for each run. Repeat across brands and templates, using matching crops and one 1× Figma frame per viewport. Save a private JSON file like this example with your own paths and measurements.

```json
[{
  "siteRoot": "/content/example",
  "views": [
    {"width": 1440, "figmaUrl": "https://www.figma.com/design/KEY/Page?node-id=1-2"},
    {"width": 390, "figmaUrl": "https://www.figma.com/design/KEY/Page?node-id=1-3"}
  ],
  "mcp": {"page": "/content/example/a", "selector": "main", "seconds": 360, "interventions": 1},
  "independent": {"page": "/content/example/b", "selector": "main", "seconds": 390, "interventions": 2}
}]
```

Set `AEM_URL`, AEM credentials, `FIGMA_TOKEN` and optionally `AEM_CHROME_PATH` in the environment. From server-src run `npm run test:live -- /path/to/cases.json`. The bundled server starts with write roots empty, uploads and publishing disabled. It checks discovery, inventory, server rendering and screenshots. Captures stay under the task directory for a week.

The report subtracts independent results from MCP results. Negative deltas favor MCP. Check each width separately and review content, accessibility, links and editability manually. Timings and interventions come from your run log. The script scores completed pages and does not launch agents. Fixture scores only validate the calculation.
