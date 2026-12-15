# Translate a design into native content

Start with the supplied screenshot or frame. Read a Figma frame with the Figma MCP server (`figma-gateway`, set up once with `/setup-figma-mcp`), never with this server. Take the file key and node ID from the URL (`node-id=12-345` is node `12:345`; for a branch URL use the branch key). Call `create_session` first and load the `figma-design-to-code` skill before `get_design_context`.

- `get_metadata` gives the layer tree with sizes and positions. Use it to pick the section to build.
- `get_design_context` on a specific section or child gives padding, gaps, colours, fonts and instance properties. Treat the generated code as a reference only. The build uses native AEM components, so never copy it.
- `get_variable_defs` gives token names such as `spacing/xl`. Prefer them over raw values when matching policy style options.
- `get_screenshot` shows the rendered node. For a pixel comparison request it at 1× (set `maxDimension` to the longer edge from `original_width` and `original_height`), download it with the URL and curl instructions into the task folder, then call `aem_import_reference` with the absolute path. Use the returned capture ID as `reference` for `aem_compare_visual`, `aem_auto_correct` or `aem_find_similar`. Capture each viewport with a Figma frame of that width, because a size difference counts as a mismatch.
- `download_assets` returns temporary URLs for images and icons. Check `aem_find_assets` first, then pass the URLs as `sourceUrl` to `aem_upload_assets` (dry run first, uploads must be in scope).

All of these only read Figma. Never write to the Figma file. If the Figma tools are missing, ask the user to run `/setup-figma-mcp` and authenticate the server in `/mcp`. Without Figma access work from a screenshot the user supplies and label measured numbers as estimates.

Record frame width, container bounds, heading hierarchy, spacing, crop, and any visible states. For a long page sample sections at their original scale. Label inferred mobile behavior when the reference only shows desktop.

Compare the reference with a working page on the destination template. Check the parent grid and gutters before changing children. Match geometry, text wrapping and interaction to a deployed component. A headline, image and action may fit a single Teaser. Check its actual dialog and policy. Preserve authored links and alternative text.

For a compact form, pair related short fields only where labels and errors fit. Keep keyboard order logical, required indicators visible, and long labels readable. Test narrow widths, expanded details and repeated rows. Keep progress and primary actions easy to distinguish from secondary choices.

For critique give the most consequential issue, its evidence and a way to test the fix. For a mockup follow preview.md. For a requested build follow discovery.md and authoring.md. Flag any unsupported behavior before writing.
