---
name: aem-author
description: Author AEM 6.5 content - add, change, move, remove, copy or undo page components, create pages and Experience Fragments, edit page properties, manage DAM assets, edit scoped nodes, publish or resume a batch.
---

1. Call aem_info. If target is not ok, stop and report it. Check writableRoots for content and DAM operations. Only explicit direct property edits use nodeRoots. Never use those to work around a denied page operation.
2. Read the guide with aem_info guides: authoring.md always, plus fragments.md for Experience Fragments, properties or Adobe Target.
3. Follow the numbered steps of the guide in order: discover, preview, approval, apply, verify.
4. Report what changed, the receipt IDs, what was verified and what was not.
