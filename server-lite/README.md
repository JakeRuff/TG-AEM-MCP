# aem-lite server

Source and tests for the experimental `aem-lite` plugin. The plugin runs one bundled file built from here.

## Layout

| File | What it holds |
| --- | --- |
| `src/tools.ts` | The whole tool surface: eight tools, the preview store and the apply step. Start here |
| `src/content.ts` | Pages, templates, assets, served markup, create page, undo, publish |
| `src/inventory.ts` | Containers, allowed types, fields and styles of a page |
| `src/xf.ts` | Experience Fragments, page properties, Adobe Target settings and export |
| `src/arrange.ts` | Move and remove a component with Sling's own operations, and undo for both |
| `src/visual.ts`, `sites.ts`, `correction.ts` | Screenshots and mockups, site profiles and find-similar, style tuning |
| `src/plan.ts`, `build.ts`, `dialog.ts`, `policy.ts`, `session.ts` and the rest | The validation and write logic, carried over from `server-src` with the dropped features removed |

`tools.ts`, `content.ts`, `inventory.ts` and `index.ts` are new. `xf.ts` and `arrange.ts` were written for this plugin. The other modules are the proven core of the original server.

## Rules that keep it small

- A new capability is a new `action`, `view` or `kind` on an existing tool, not a new tool. `test/tools.test.mjs` fails if the tool listing grows past 12,000 characters.
- Nothing takes a dry-run switch. A write is a function that previews when asked and is only ever applied through the closure `aem_write` stores under a `previewId`.
- Messages name only the eight tools. `test/installed.test.mjs` checks the guides, skills and instructions for that.

## Commands

```sh
npm ci
AEM_CHROME_PATH=/usr/bin/google-chrome npm test   # browser cases are skipped without the variable
npm run bundle                                    # writes ../plugins/aem-lite/server/aem-server.mjs
AEM_MCP_SERVER=../plugins/aem-lite/server/aem-server.mjs npm test
```

Set the version in `package.json`. `npm run bundle` copies it into the plugin manifest. Commit the bundle with the source.

## Tests

- `tools.test.mjs`: every tool and every write action through the public surface.
- `core-wknd.test.mjs`, `core-site.test.mjs`: 67 regression cases from the original server, run against this one through `test/legacy.mjs`, which maps the old one-operation-per-tool calls onto the eight tools. They are the evidence that the carried-over logic still behaves. Fifteen original cases covered features this server leaves out and were not ported.
- `installed.test.mjs`: the plugin copied elsewhere and started with only its own options.

All of it runs against a mock author serving Adobe's real Core Component dialogs and the WKND templates and policies, shared with `server-src/test/fixtures`. None of it has run against a live author.

## Settings

| Variable | Purpose |
| --- | --- |
| `AEM_URL`, `AEM_USER`, `AEM_PASSWORD` or `AEM_COOKIE` | The author and the account |
| `AEM_ALLOWED_ROOTS` | Comma-separated writable paths. Empty means read-only. Enforced in the HTTP client for every write |
| `AEM_ALLOW_PUBLISH`, `AEM_ALLOW_TARGET_EXPORT` | `true` to enable. Off by default |
| `AEM_CHROME_PATH` | Chrome or Chromium for screenshots, if not in a standard place |
| `AEM_TASK_DIR`, `AEM_GUIDES_DIR`, `AEM_READ_CONCURRENCY` | Overrides for receipts and captures, the guides folder and concurrent reads (1 to 4) |
