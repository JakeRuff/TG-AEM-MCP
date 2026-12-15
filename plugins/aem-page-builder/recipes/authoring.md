# Change and verify

Use current aem_info and aem_inventory results for the target. For a missing page confirm the template and preview aem_create_page first. Keep one task ID. Before proposing changes, resolve paths and shared impact, inspect current values and snapshot the affected section with aem_snapshot.

- For content changes use aem_update with expected values. For new components use aem_build or aem_clone_section. Check links, DAM references, visibility conditions and ordering in the dry run.
- For an explicitly requested direct property edit use aem_get_node and aem_edit_node on the exact existing node. Show the diff and affected consumers. Apply only the approved previewId once. Never expand the configured roots to make a request succeed.
- Review warnings and unsupported items with the user. Apply the approved scope only. Keep DAM uploads, shared policy edits and publishing separate.

For aem_build and aem_update include markup assertions in expect during the dry run. Use full:true for compiled values when needed. After review, call aem_apply_plan with the returned previewId, same task and dryRun:false. Each ID works once in the same session for up to ten minutes. If stored values or the resolved write change, review a fresh preview.

Follow verification.md. Check changed fields and markup. Reuse successful readback and matching expect results. Run aem_check_page for remaining checks. Inspect fresh aem_render views without preview. Record receipt, widths and gaps with aem_save_evidence. A rendered form does not prove submission works.

After failed writes, failed checks or uncertain responses, inspect aem_receipts and current content before replanning or retrying. For batches inspect the original jobId. Preview aem_rollback where supported and check for intervening edits. For direct edits preview a new diff against stored before-values. Report recovery limits.

## Conditional forms

Inspect the source rows and the controlling fields together. Inventory marks selects populated from form controls or control options. Use the control's authored name and option value, including case. A controller can appear later in the same build. For an update, save changes to the controller first and refresh the dependent plan.

Keep source, operands and the applicable sessionName or dataDropdown along with consistent hidden values. If a binding fails validation, resolve the missing control or unsupported option before writing. Dropping the condition or substituting a shared fragment changes the request. Compare every rule with the rendered markup following verification.md.

## Example of a small plan

After checking the parent, fields and policy, an aem_build dry run could look like this. Replace every example value with a supported target value.

    {"page":"/content/example/en/home","parent":"root/main","task":"section-review","dryRun":true,"components":[{"type":"title","title":"Explore the coast","level":"h2"}]}

Use aem_get_component to inspect dialog field names, child paths and multifield rows before adding links or images. A required field set to null explicitly requests an empty value. Preserve existing action order and reference paths. For a batch use aem_build_pages, inspect every plan and keep the jobId for resuming interrupted work.
