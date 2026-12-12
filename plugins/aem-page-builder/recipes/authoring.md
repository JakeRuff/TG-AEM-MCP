# Change and verify

Keep a single task ID. Inspect current values and snapshot the affected section with aem_snapshot. Resolve target paths and shared impact before proposing any mutation.

- For content changes use aem_update with expected values. For new components use aem_build or aem_clone_section. Check links, DAM references, visibility conditions and ordering in the dry run.
- For an explicitly requested direct property edit use aem_get_node and aem_edit_node on the exact existing node. Show the diff and affected consumers. Apply only the approved previewId once. Never expand the configured roots to make a request succeed.
- Review warnings and unsupported items with the user. Apply the approved scope only. Keep DAM uploads, shared policy edits and publishing separate.

Read back the changed fields. Check aem_check_page and fresh aem_render views without preview. Record the receipt, widths checked and remaining gaps with aem_save_evidence. A rendered form does not prove submission works.

On an uncertain response inspect aem_receipts and current content before any retry. For batches inspect the original jobId. Preview aem_rollback where supported and check for intervening edits. For direct edits preview a new diff against the stored before-values. Report any recovery limits.
