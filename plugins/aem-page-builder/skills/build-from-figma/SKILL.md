---
name: build-from-figma
description: Build an AEM 6.5 page from a Figma frame - inventory, plan, dry run, write, readback, then browser verification.
argument-hint: <figma-url> <page-path> <task-id>
arguments: [figma, page, task]
disable-model-invocation: true
---

When the host expands named arguments use `$figma`, `$page`, `$task`. Otherwise use the values in the user request. Never treat unresolved placeholders as data.

Use the supplied Figma frame, target page and task ID to build native AEM content.

Use aem_info and request design.md and authoring.md with aem_recipes. Follow those guides for this request. Read the Figma frame with the Figma MCP server (figma-gateway) as design.md describes. This server has no Figma tools. Show the dry run before applying the agreed scope and check verification.md for evidence.
