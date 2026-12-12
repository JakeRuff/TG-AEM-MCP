---
name: migrate-page
description: Migrate an old page (old AEM page or any URL) to native AEM 6.5 content - map content and behaviour, plan, dry run, write, compare.
argument-hint: <source-path-or-url> <target-page> <task-id>
arguments: [source, page, task]
disable-model-invocation: true
---

When the host expands named arguments use `$source`, `$page`, `$task`. Otherwise use the values in the user request. Never treat unresolved placeholders as data.

Use the supplied source, target page and task ID to migrate native AEM content.

Use aem_info and request transfer.md and authoring.md with aem_recipes. Follow those guides for this request. Show the dry run before applying the agreed scope and check verification.md for evidence.
