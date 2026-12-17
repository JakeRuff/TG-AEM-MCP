---
name: aem-inspect
description: Read-only AEM work - critique a design or layout, mock up a change without saving, trace styles and policies, troubleshoot a broken page or form, or verify saved changes against the request.
---

Nothing in this skill saves to AEM. Do not call aem_preview or aem_apply.

1. Call aem_info. A failed target is the finding: report it and stop.
2. Read the one guide that fits with aem_info guides, and follow its numbered steps:
   - Mock up or compare variants without saving, or check saved changes: visual.md
   - Critique hierarchy, spacing or responsive layout, or plan components from a design: design.md
   - Why a style is or is not applied, or something is broken or missing: diagnose.md
3. Report findings in priority order with the path or selector, the width, what was expected and what was observed. Keep confirmed causes and guesses apart. List what you could not check.

A proposal is not a request to build. Saving a mockup or a fix is a separate request that follows the aem-author skill.
