# Isolate a regression

Reproduce with the smallest page section, viewport, content state and symptom. Inspect aem_info first for a failed connection or redirect. Keep observed facts separate from suspected causes.

- Missing content. Compare aem_get_page against aem_rendered_section. Check template ownership, referenced fragments and conditional visibility before adding a duplicate.
- Broken layout. Follow styles.md. Compare a failing and working width with the same content. Check parent overflow, long text, images and empty values.
- Incorrect repeated values. Compare field names, bindings and authored loops across zero, one and multiple records. Preserve runtime tokens. Never replace them with sample data.
- Broken interaction. Compare the server HTML with a fresh aem_render. Isolated Chrome blocks POSTs. Report unavailable signed-in, submission and payment states explicitly.
- Interrupted write. Inspect receipts and current values. Never retry blindly. See authoring.md for recovery.

Report the first layer where evidence diverges, the narrowest fix and any untested assumption. Keep investigation read-only.
