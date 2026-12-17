---
name: build-from-figma
description: Use whenever the user asks to build or update an AEM page or Experience Fragment from Figma, a design URL, or a screenshot, including ordinary requests without a slash command.
argument-hint: <figma-url> <page-path> <task-id>
arguments: [figma, page, task]
---

Use the request or resolved arguments `$figma`, `$page`, `$task`. Ignore unresolved placeholders.

1. Check aem_info and rootWarnings. For a read-only destination inspect the design and propose a plan. Never bypass a refused write.
2. Read design.md, authoring.md and visual.md together with aem_info guides. Include fragments.md for an Experience Fragment.
3. Follow design.md even if screenshots fail. Check relevant deployed examples and native options. Identify missing behavior and content before saving.
4. Test native choices with aem_read view styles and target. Search assets by intent. Include design measurements in options.design and meaningful expect assertions in aem_preview. Review the preview. For an explicit build on the named page, proceed with routine add/change via aem_apply without another prompt unless review was requested. Follow authoring.md for separate approvals.
5. Review fresh aem_visual page captures through the footer and compare rendered text styles and actions. Correct what the approved scope permits using the same preview and scope checks, then repeat verification after the last edit.
6. Use review.evidence and markup.parity to report remaining defects, measured differences, actual widths and receipts. A partial build is incomplete.
