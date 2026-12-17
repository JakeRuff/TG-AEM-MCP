# Translate a design into native content

Read a Figma frame with the Figma MCP server (`figma-gateway`, set up once with `/setup-figma-mcp`), never with this server. Take the file key and node ID from the URL (`node-id=12-345` is node `12:345`; for a branch URL use the branch key). Call `create_session` first and load the `figma-design-to-code` skill before `get_design_context`.

1. `get_metadata` for the layer tree with sizes and positions. Pick the sections to build, top to bottom.
2. `get_design_context` and `get_variable_defs` per section for padding, gaps, colours, fonts and token names. The generated code is a reference only. The build uses native AEM components.
3. `get_screenshot` per section and viewport at 1x. Download the PNG into taskDir (from aem_info), then aem_visual import with the absolute path. Keep a table of section, width and capture ID. Use a Figma frame of the same width as the viewport, because a size difference counts as a mismatch.
4. aem_inventory on the destination. Match each design section to a deployed component, its dialog fields and its style labels. A headline, image and action may fit one teaser: check its dialog and policy.
5. Write the plan as a table: design section, component type, fields, style labels, open questions. List what the page does not support under "Not supported" instead of approximating it.
6. Build with authoring.md. Compare with visual.md.

Never write to the Figma file. If the Figma tools are missing, ask the user to run `/setup-figma-mcp`. Without Figma access work from a screenshot the user supplies and label measured numbers as estimates.

Record frame width, container bounds, heading hierarchy, spacing, crop and visible states. Label inferred mobile behavior when the reference only shows desktop. Check the parent grid and gutters before changing children. Preserve authored links and alternative text.

For a critique give the most consequential issue, its evidence and a way to test the fix.
