# Change and verify

## The sequence for every change

1. aem_info for what may be written. Resolve rootWarnings affecting the destination. For designs also follow design.md and visual.md.
2. aem_inventory with the page: its containers and the types each accepts. A type allowed in one container may be unavailable in another.
3. aem_inventory with container and types (full resource types): field names and style labels for what you will use. For one type, example:true shows a real authored use, with field names, child paths and multifield rows.
4. aem_read for what is authored now. Large pages return an outline. Pass section, and fields or depth, for exact values.
5. aem_preview to preview. It never writes. Put markup assertions in expect. Use exact paths and fields. Copy each style option’s input value. Keep classes separate.
6. A preview with errors returns no previewId. Fix every reported item and preview again.
7. Review the exact preview, scope and warnings. An explicit request to build or edit a named page authorizes routine additions, edits and visual refinements there. Proceed without another confirmation unless the user asked to review first. Inspection, mockup and planning requests remain read-only. Stop for ambiguous scope, destructive changes or unresolved decisions that affect required behavior. Other operations including shared fragments, uploads, direct edits, publication and exports require separate authorization and preview review.
8. aem_apply with the previewId. It works once, for ten minutes, and refuses if the content changed since the preview. If it expires, preview again and reassess scope and changes. Never reuse a preview ID.
9. Read the result: readback, and the check aem_apply ran on the page. Then verify with visual.md.
10. Report verified receipt IDs, measured differences, actual captured widths and untested behavior. Use saves for this page in this server session. Check aem_read view receipts for the task across restarts. Exclude previews, snapshots, failures and unrelated pages from the save count.

Use one task ID for the whole job.

## Which action

- New components in a container: add (page, parent, components).
- Fields or styles of existing components: change. Each field needs the value stored now as expected and the new value.
- An existing component to another place: move (page, section). parent is the destination container; options before names the sibling it goes in front of, otherwise it goes last. With only options before it is reordered in its own container. The preview refuses a container that does not allow the component.
- An existing component deleted: remove (page, section). Everything inside it goes too; the preview says how much. Use it for a duplicate or a leftover, never to clear the way for a rebuild the user did not ask for.
- A section from another page on the same template: copy (page, from, section, parent). Check what the preview leaves out. options fields overrides values on the section root.
- A new page: create_page (parent, title, template). Find the template with aem_find templates.
- Experience Fragments, properties and Adobe Target: fragments.md.
- Undo an add, change, move or remove: undo with the receiptId from aem_read view receipts.

Keep publishing and Target exports as separate steps with their own approval.

A small plan, once parent, fields and styles are confirmed:

    {"action":"add","task":"section-review","page":"/content/example/en/home","parent":"root/main","components":[{"type":"title","name":"intro","fields":{"jcr:title":"Explore the coast","type":"h2"},"styles":["Underline"]}]}

A required field set to null asks for an empty value. Keep existing action order and reference paths. If two allowed types share a short name, use the full resource type. Prefer one component whose dialog owns the content, image and actions. Find images with aem_find assets. For missing files, use the upload procedure below.

If the request needs something the page does not offer (a component, a field or a style), say so and continue with the rest. Never approximate it silently, and never change a shared policy to make it fit.

## When a write fails or the result is unclear

Do not retry. Read aem_read view receipts and the current content first. To undo, preview undo with the receipt ID. Edits made since are kept and reported. For a property edit, preview a new change back to the before-values in its receipt. Report what could not be recovered.

## Reusing an existing section

aem_find site, with path as the site root and page as a representative page, lists the pages, the template and the authored components with their styles. With options learn:true (and references for approved pages on the same template) it stores their sections. aem_find sections then finds a similar one by text, or by look with options reference set to a capture ID. Check a match against the current inventory, then use copy.

## Field dependencies

When explicit title, description, image or alt values are supplied, the server turns off corresponding inherited values where the component dialog supports that choice. Review inferred changes and retain explicit inheritance only when intentional. Check the actual displayed copy, including action labels. Rich text paragraphs can add spacing. Use plain copy for simple fields when the native component supports it.

## Conditional forms

Inspect the source rows and the controlling fields together. Inventory marks selects populated from form controls or control options. Use the control's authored name and option value, including case. A controller can appear later in the same build. For a change, save the controller first and refresh the dependent plan.

Keep source, operands and the applicable sessionName or dataDropdown along with consistent hidden values. If a binding fails validation, resolve the missing control or unsupported option before writing. Dropping the condition or substituting a shared fragment changes the request. A rendered form does not prove submission works.

## Assets, direct edits and multi-page work

- Pass a previous inventoryId as knownId on a repeated aem_inventory request to skip an unchanged response. Use refresh after a deployment.
- For missing artwork use aem_find assets with the relevant DAM path and options.intents. Give each image a purpose and concrete search terms. For example, `{"intents":[{"intent":"location","terms":["map","pin","marker"]},{"intent":"delivery","terms":["truck","package"]}]}`. Inspect likely matches, including their rendered appearance. Failed or capped searches leave availability unresolved.
- For DAM uploads check uploads and uploadRoots first. An empty uploadRoots list means no upload destination is available. Preview upload_asset with folder and items containing fileName and either sourceUrl (approved final HTTPS URL) or base64. Include title if needed. Review normalized paths, sizes, hashes and replacements. The limit is 50 files and 16 MB total. Existing assets require explicit approval and options.overwrite. Verify the resulting assets before referencing them.
- For an explicitly requested direct property edit inspect aem_read view node with path. Preview edit_node with that exact path and set. Check nodeRoots separately. Warn about shared configurations. Never bypass a denied authoring action.
- To record a baseline before changing a component use aem_read view snapshot with path, section and task. Undo a verified change with its receiptId under the same task. Supply options.snapshotId to check the original values against that snapshot.
- Preview batch with plans, each containing page, parent and components. Use one plan per page, up to 20. Review every plan and retain the jobId. After an interruption check aem_read view batch with jobId and review receipts. Resume with a fresh aem_preview batch using jobId and a fresh approval. Verified pages are skipped. Investigate blocked pages before continuing.
- A partial or unverified outcome calls for inspection before any further write. For publish, confirm delivery separately. For export_target, verify the offer in the intended Target workspace.
