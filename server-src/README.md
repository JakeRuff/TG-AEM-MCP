# aem65-page-builder-mcp

A standalone MCP server for AEM 6.5 authoring. For teammate installation see [the plugin guide](../INSTALL.md).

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

## Authoring boundaries

Use `aem_inventory` to discover allowed components, `aem_policy_groups` to compare mapped styles across containers, and `aem_inspect_styles` to inspect a specific instance. Use `aem_render` with optional `preview` edits to try a visual change in isolated Chrome before authoring.

- **`aem_remove`** compares the whole recorded subtree, including multifield rows, and compares again right before each delete.
- **`aem_update`** writes each component in one request, including replacing a multifield, and keeps its receipt when a later component fails.
- **Panels:** items of an accordion, tabs or carousel must be what that panel's policy allows. Only where the template maps no such policy are items limited to Containers.
- **Receipts** live in `<AEM_TASK_DIR>/<task>/receipts/*.json`. A write is refused before it starts if that folder cannot be written.

There is no transaction across components in an update, and a small window remains between the last re-read and the POST.

## Site profiles and visual checks in 0.3.0

See [the setup and example](../INSTALL.md#site-profiles-and-visual-checks). Run the full browser integration suite with `AEM_CHROME_PATH=/usr/bin/chromium npm test` or set the equivalent path for your platform. Without this variable the browser test skips.

## Working from a reference in 0.2.5

- Read Figma frames with the Figma MCP server (`figma-gateway`), not this server: `get_metadata`, `get_design_context` and `get_variable_defs` for structure and tokens, `get_screenshot` for the render. Download the screenshot PNG and register it with `aem_import_reference` to get a capture ID for visual comparison. For large designs request a section node. See `design.md`.
- Give `aem_get_component` an `exampleRoot` such as `/content/site/en/reference` and `exampleLimit` from 1 to 5. The default returns one example from the supplied page. Without a page or explicit root the search starts at /content. Multiple examples include the original `example` and an `examples` array.
- Use `aem_rendered_section` with a page path, CSS selector and zero-based index to compare the markup of a working section and your target. It returns server HTML with scripts, styles, templates and input values removed. Use browser tools for computed styles, screenshots and client-side interactions.

## Compact responses

Both `aem_render` and `aem_discover_site` accept `compact: true`. See the [response options](../INSTALL.md#smaller-tool-responses). Compact rendering limits only the metrics collected. Image decoding, capture resolution and comparison stay unchanged.

Discovery pagination works with either output format. An explicit `componentOffset` (zero-based) or `componentLimit` adds `componentOffset`, `totalComponents` and `nextComponentOffset` to the response. The server counts all authored components and resolves styles for the requested range in tree order. It still reads the page to determine the total and DAM folders. Learning and search use complete patterns independently of discovery options.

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
- `aem_recipes`: serves the packaged guides.

**Writes (all `dryRun: true` by default)**

- `aem_create_page`
- `aem_build`, `aem_update`, `aem_remove`, `aem_receipts`
- `aem_save_evidence`
- `aem_check_page`: server-side status and include errors, not a visual check.
- `aem_upload_assets`: only with `AEM_ALLOW_UPLOADS=true`. For Figma images pass the temporary URLs from the Figma MCP `download_assets` as `sourceUrl`.
- `aem_publish`: only with `AEM_ALLOW_PUBLISH=true`.

**Other:** `aem_import_reference` (register a downloaded Figma screenshot PNG as a reference capture), `legacy_fetch_page` (non-AEM or publish URLs).

**Prompts:** `build_page_from_figma` and `migrate_page` walk an agent through the whole workflow, including the browser verification steps.

### What `aem_build` checks

- The page and parent exist, the parent is a container, and the page uses the template the plan names (optional `template`).
- Each component is allowed by its container's policy (`group:` entries expanded). Short `type` names must match exactly one allowed component.
- Fields exist in the deployed dialog. Select and radio values are valid options, including the static options of a datasource-driven select.
- Required fields are present. A field the dialog only shows in some states gives a warning instead; `null` leaves a required field empty on purpose.
- Styles exist in the policy that applies in that container, and single-select groups get one option.
- Rich text passes an allowlist: no `on*` attributes, no `javascript:`/`data:` links, `text-align` as the only inline style.
- Internal `/content` links, page pickers and DAM references exist. References resolving to the same lookup path share a GET within that pass. Each distinct URL keeps its own diagnostic. Applying a reviewed plan checks references again.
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
npm test                 # tests with AEM_CHROME_PATH
npm run bundle           # writes ../plugins/aem-page-builder/server/aem-server.mjs
AEM_MCP_SERVER=../plugins/aem-page-builder/server/aem-server.mjs npm test   # same tests against the bundle
```

Use `npm version --no-git-tag-version <version>` before bundling. The bundle script synchronizes both host manifests. Commit both manifests and the bundle with the source.

## Setup without the plugin

```sh
npm install
npm run build
npm test                              # tests with AEM_CHROME_PATH: MCP client → server → mock AEM with real dialogs and policies
node test/probes.mjs dist/index.js    # the 15 review probes against this build
```

### Offline build benchmark

Run `npm run benchmark:build` from `server-src`. The benchmark previews and applies the same 24 WKND teasers on two fresh mock authors, first with serial checks and then with four concurrent reads. Each GET has 10 ms of simulated latency. It compares stored content, order, receipt nodes and warnings, and checks for fresh asset and link reads, a single content POST, complete readback and successful markup verification. Timings are informational. To exercise the packaged server set `AEM_MCP_SERVER=../plugins/aem-page-builder/server/aem-server.mjs`.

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
| `AEM_READ_CONCURRENCY` | 1–4 concurrent reads per validation or build readback pass. Defaults to 4. Invalid values use 1. Applies to DAM and link existence checks and verification of newly built subtrees. |
| `AEM_TASK_DIR` | Private folder for receipts and evidence, defaults to plugin data/tasks or ~/.aem-mcp/tasks |
| `AEM_RECIPES_DIR` | Optional explicit override for bundled guides |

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

Give two fresh agents identical page copies, mockups, component sources, content and time budgets. Run one with MCP and one independently. Keep shared policies fixed. For a purchase review, ask both to author an underlined H2 “Review your order”, a paragraph “Standard plan · $24 per month”, and an editable primary link “Continue to payment” to the same destination. Check order, heading level and link separately. Do not submit a form.

Score the saved outputs on a staging author with read access and Chrome. Use matching crops and one 1× Figma screenshot per viewport, downloaded from the Figma MCP `get_screenshot` as a PNG. Replace these sample paths and measurements in a private JSON file.

```json
[{
  "siteRoot": "/content/example",
  "views": [
    {"width": 1440, "png": "/absolute/path/to/frame-1440.png"},
    {"width": 390, "png": "/absolute/path/to/frame-390.png"}
  ],
  "mcp": {"page": "/content/example/a", "selector": "main", "section": "root/main",
    "seconds": 360, "interventions": 1, "requests": 6, "responseBytes": 6600, "aemRequests": 81, "unnecessaryCssRules": 0},
  "independent": {"page": "/content/example/b", "selector": "main", "section": "root/main",
    "seconds": 390, "interventions": 2, "requests": 5, "responseBytes": 1300, "aemRequests": 5, "unnecessaryCssRules": 0}
}]
```

Set `AEM_URL`, AEM credentials and optionally `AEM_CHROME_PATH` in the environment. From server-src run `npm run test:live -- /path/to/cases.json`. The bundled server starts with write roots empty, uploads and publishing disabled. It checks discovery, inventory, server rendering and screenshots. Captures stay under the task directory for a week.

The script scores completed pages. It does not launch agents. Deltas subtract independent results from MCP results.

- Supply both `section` paths relative to `jcr:content` for structure metrics. Match each to its rendered selector. The root counts as one component at depth one. Only descendants with `sling:resourceType` add to component counts and depth. `policyStyles` counts selections resolved against the fixed policies. Unknown IDs count separately. Omit both paths for visual-only comparisons.
- Record seconds and human interventions from the run log. Optional `requests` and `responseBytes` count authoring calls and UTF-8 result text at the agent boundary (MCP tools or direct HTTP). `aemRequests` counts underlying author requests. Exclude scoring traffic. Record `unnecessaryCssRules` only after reviewing the diff for redundant rules. Omit unmeasured fields.
- Check each width separately. Lower visual error can hide missing content or broken links. Fewer wrappers only help when author controls, accessibility and layout are preserved. Repeat across brands and templates before drawing conclusions.
