---
name: aem-pages
description: Inspect, troubleshoot, mock up, author and verify AEM 6.5 pages, components, policies and DAM references with the bundled AEM server.
---

# AEM page work

Start with aem_info. Use only the tools needed for this request. Read the relevant bundled guide with aem_recipes.

- **Investigate** using discovery.md. Identify the owning component and compare authored, policy and rendered state. Keep investigation read-only.
- **Mock up** using preview.md. Capture the baseline and proposed edits with aem_render. Show both widths. Stop before writing.
- **Implement** using authoring.md. Preserve dynamic fields, validate a native plan and confirm the result with fresh captures.
- **Recover** by inspecting current state and receipts before previewing a rollback. Never blindly replay a failed write.

## Rules

- The user's current request is the only authorization. Earlier tasks, docs or recipes never authorize writes, uploads, policy changes or publishing.
- Before planning page changes run `aem_inventory` on the page. It decides which components, fields and styles exist in each container. Recipes help choose; they do not prove support.
- Every write tool is a dry run unless you pass `dryRun: false`. Show the user the dry-run result (what will be created or changed, errors, warnings) and write only when it is clean and the user agreed.
- Use one task id per piece of work. Receipts and evidence go to that task's folder.
- When a component is missing, explore allowed compositions and compare against a working example. Report unresolved gaps and continue independent sections. For direct edits use the exact path the user authorized. Inspect aem_get_node, preview aem_edit_node, show the diff and shared impact, then apply the agreed previewId once. Check readback and refresh inventory. Never infer permission to edit shared policies from a page build.
- Readback verifies stored values. Visual claims need browser checks at the agreed viewports.
- Do not delete task evidence until the user accepts the work.

## Tools

| Need | Tool |
| --- | --- |
| Is the server connected, what may it write | `aem_info` |
| What a page supports | `aem_inventory` (containers, allowed components, fields, styles per container) |
| One component in detail | `aem_get_component` (pass `page` and `container` for its styles there) |
| Team recipes | `aem_recipes` |
| Templates, pages, raw content | `aem_list_templates`, `aem_list_pages`, `aem_get_page` |
| Existing images | `aem_find_assets` |
| Policy, JCR properties or DAM metadata | `aem_get_node`, `aem_edit_node` |
| New page | `aem_create_page` |
| Add components | `aem_build` (plan: page, parent, components) |
| Change components | `aem_update` (each change states the value it expects) |
| Undo a build | `aem_remove` with the receipt id from `aem_receipts` |
| Old page, for migration | `aem_map_page` (AEM), `legacy_fetch_page` (any URL) |
| Server-side render check | `aem_check_page` |
| Save browser results with the task | `aem_save_evidence` |

## Plan shape for aem_build

```json
{ "page": "/content/site/us/en/sample", "parent": "root/container", "task": "site-hero-1210",
  "components": [
    { "type": "title", "title": "Heading", "level": "h2", "styles": ["Underline"] },
    { "type": "teaser", "title": "Plans", "image": "/content/dam/site/hero.jpg", "alt": "Family at the airport",
      "actions": [{ "link": "/content/site/us/en/plans", "text": "Compare plans" }] }
  ] }
```

Fields go inline or under `fields`; a field on a child node is written `"image/fileReference"`. Aliases: title→jcr:title, image→fileReference, level→type, panelTitle→cq:panelTitle. Set a required field to `null` to leave it empty on purpose.
