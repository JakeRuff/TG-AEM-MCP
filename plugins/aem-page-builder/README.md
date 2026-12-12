# AEM 6.5 Page Builder

A Claude Code plugin that lets Claude build AEM 6.5 pages from Figma designs, or migrate old pages, as native authored content. It discovers what a page's template, policies and dialogs allow, dry-runs a component plan, writes it in one request, reads it back and keeps a receipt you can undo from.

It adds:

- **The `aem` MCP server** (bundled, needs Node.js 20.18.1+), talking to one AEM author instance.
- **Skills:** `/aem-page-builder:build-from-figma`, `/aem-page-builder:migrate-page`, `/aem-page-builder:check-setup`, and `aem-pages`, which Claude loads by itself for any AEM page work.

Every write is a dry run unless Claude is told otherwise, and nothing outside the writable paths you set can be changed. Rendered checks (render-check, `AEM.compare`, live snapshots) stay in the TGAEM-Styles browser scripts.

Setup and use: see `INSTALL.md` at the root of this repository.

For direct edits set **Direct node edit paths** to the policy, content or DAM metadata paths the agent may edit. See [setup](../../INSTALL.md#direct-node-edits).
