---
name: build-from-figma
description: Build an AEM 6.5 page or Experience Fragment variation from a Figma frame - read the design, plan, preview, apply, then compare in the browser.
argument-hint: <figma-url> <page-path> <task-id>
arguments: [figma, page, task]
disable-model-invocation: true
---

When the host expands named arguments use `$figma`, `$page`, `$task`. Otherwise use the values in the user request. Never treat unresolved placeholders as data.

1. aem_info. If target is not ok, stop. If the page is outside writableRoots, offer a mockup with the aem-inspect skill instead.
2. Read design.md, authoring.md and visual.md with aem_info guides.
3. Follow design.md steps 1 to 5: read the design, import one reference image per section and width, and write the plan table.
4. Make sure the destination exists (aem_read). If not, preview aem_preview create_page, or create_xf for an Experience Fragment variation (fragments.md), and apply it after approval.
5. aem_preview add with expect assertions. Fix every error and preview again until it returns a previewId.
6. Show the table, the preview's warnings and "Not supported". Wait for approval. Then aem_apply.
7. Reuse the markup check from aem_apply. Compare fresh aem_visual captures with the reference at each design width. Inspect the images.
8. Only for a section that is clearly off: aem_visual tune, and apply its proposal after approval.
9. Report what was built, receipt IDs, what was verified at which widths, what was not verified and what is not supported.
