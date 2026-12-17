---
name: aem-author
description: Author AEM 6.5 content - add, change, move, remove, copy or undo page components, create pages and Experience Fragments, edit page properties, manage DAM assets, edit scoped nodes, publish or resume a batch.
---

For a design, Figma URL or screenshot, follow build-from-figma. Read design.md, authoring.md and visual.md together even when this skill was selected first.

1. Call aem_info. Check rootWarnings. If target is not ok, stop and report it. Check writableRoots for content and DAM operations. Only explicit direct property edits use nodeRoots. Never use those to work around a denied page operation.
2. Read the guide with aem_info guides: authoring.md always, plus fragments.md for Experience Fragments, properties or Adobe Target.
3. Follow the numbered steps of the guide in order: discover, preview, review scope, apply, verify. Routine edits to a named page already requested by the user can proceed without another prompt unless the user requested review.
4. Report what changed, the receipt IDs, what was verified and what was not.
