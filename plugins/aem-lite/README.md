# AEM Lite (experimental)

A smaller, separate take on the AEM 6.5 Page Builder plugin. It gives the agent eight tools instead of thirty-eight and has one way to write. The original `aem-page-builder` plugin is unchanged and remains the supported one.

## Install

```text
/plugin marketplace add JakeRuff/TG-AEM-MCP
/plugin install aem-lite@tgaem-plugins
```

Open the plugin options and enter your author URL and a non-admin account or login-token cookie. Leave writable paths empty for read-only use. Start a new conversation and run `/aem-lite:check-setup`.

Use one of the two plugins at a time. With both enabled the agent sees two sets of AEM tools.

## How it works

| Tool | What it does |
| --- | --- |
| `aem_info` | Connection, what may be written, and the guides |
| `aem_find` | Pages, templates, DAM assets, stored reference sections, site survey |
| `aem_inventory` | What a page allows: containers, component types, fields, styles |
| `aem_read` | Authored content, page and fragment properties, styles, receipts |
| `aem_check` | The page as AEM serves it: errors, assertions, markup |
| `aem_visual` | Screenshots, mockups without saving, comparisons, style tuning |
| `aem_write` | Previews any change. It never writes |
| `aem_apply` | Applies the preview you approved, once |

Every change has the same two steps. `aem_write` returns a preview and a `previewId`. After you approve, `aem_apply` writes it, reads it back, saves a receipt and checks the page. A preview works once, for ten minutes, and is refused if the content changed in between. No tool can write without a preview.

`aem_write` can add components, change them, move or remove one, copy a section, create a page, create an Experience Fragment or a variation, change page and fragment properties (including copying the Adobe Target settings of a fragment that already exports), undo an earlier add, change, move or remove, publish, and export a variation to Adobe Target.

## Skills

| Skill | Use it to |
| --- | --- |
| `aem-author` | Add, change, move, remove, copy or undo content, create pages and Experience Fragments, edit properties, publish, export to Adobe Target |
| `aem-inspect` | Critique a design, mock up without saving, trace styles, troubleshoot, verify saved changes. Read-only |
| `build-from-figma` | Build a page or fragment variation from a Figma frame |
| `check-setup` | Check connection and permissions |

Figma is read through the separate Figma MCP server (`figma-gateway`, set up with `/setup-figma-mcp`).

## Permissions

Everything is read-only until you allow it.

| Option | Allows |
| --- | --- |
| Writable paths | Page and fragment writes under these paths only. Set them narrowly |
| Allow publishing | Activate and deactivate |
| Allow export to Adobe Target | Export of Experience Fragment variations as Target offers |

## Left out on purpose

Compared with `aem-page-builder`: template-to-template migration, multi-page batch builds, the Travel Guard purchase-journey previews, DAM uploads, direct edits of policy and metadata nodes, free-form content queries, snapshots and saved notes, the reviewer agent and Codex support. Images must already be in the DAM.

## Before relying on it

Nothing here has run against a real author. Check these once on QA:

1. Add a three-component plan to a sandbox page and confirm the nodes, their order and the receipt.
2. Create an Experience Fragment in a sandbox folder and confirm the console lists its master variation and the Experience Fragment component can pick it.
3. Move a component to another container and remove one on a sandbox page, then undo both. Removal also asks AEM for a page version (`createVersion`); if the result says none was saved, the receipt is the only copy.
4. Copy the Adobe Target settings from a fragment that exports to a new one (`options.targetFrom`) and compare the new fragment's Cloud Services tab with the original's.
5. Export one variation from the AEM console with the browser's network panel open, and compare the request with the one this plugin sends (`path` and `action` to `/libs/cq/experience-fragments/content/commons/targetexporter.html`). Adobe does not document those fields.
