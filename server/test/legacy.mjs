// The regression cases were written against one-operation-per-tool names with a dryRun switch.
// This maps those calls onto the nine tools, so the same cases keep proving the ported logic.
// Used by tests only.
export function legacy(tool, defaults = {}) {
  const preview = async (dryRun, write) => {
    const shown = await tool("aem_preview", write);
    if (shown.error) return shown;
    const report = { errors: [], warnings: [], ...shown };
    if (dryRun !== false) return { dryRun: true, ...report };
    if (!shown.previewId) return report; // refused: nothing was written
    const applied = await tool("aem_apply", { previewId: shown.previewId });
    const failedCall = applied.error && Object.keys(applied).length === 1;
    return failedCall ? applied : { warnings: [], created: [], ...applied };
  };
  return async function call(name, a = {}) {
    switch (name) {
      case "aem_info": return tool("aem_info", {});
      case "aem_recipes": return tool("aem_info", { guides: a.names ?? [] });
      case "aem_inventory": return tool("aem_inventory", { page: a.page, container: a.container, types: a.types, refresh: a.refresh, options: { allFields: a.includeFields, allStyles: a.includeStyles } });
      case "aem_get_component": return tool("aem_inventory", { page: a.page ?? defaults.page, container: a.container, types: [a.resourceType], fields: a.fields,
        example: a.includeExample ?? (a.exampleLimit > 1 || !!a.exampleRoot), options: { full: true, exampleRoot: a.exampleRoot, examples: a.exampleLimit } });
      case "aem_policy_groups": return tool("aem_inventory", { page: a.page, types: [a.component], everywhere: true });
      case "aem_list_templates": return tool("aem_find", { kind: "templates", path: a.confRoot });
      case "aem_list_pages": return tool("aem_find", { kind: "pages", path: a.path });
      case "aem_find_assets": return tool("aem_find", { kind: "assets", path: a.roots[0], text: a.text, limit: a.limit, options: { mimePrefix: a.mimePrefix } });
      case "aem_get_page": return tool("aem_read", { path: a.path, section: a.section, fields: a.fields, depth: a.depth, full: a.full });
      case "aem_inspect_styles": return tool("aem_read", { path: a.page, view: "styles", section: a.section, selector: a.selector, width: a.width });
      case "aem_receipts": return tool("aem_read", { view: "receipts", task: a.task });
      case "aem_read_result": return tool("aem_read", { resultId: a.resultId, offset: a.offset });
      case "aem_check_page": return tool("aem_check", { page: a.path, expect: a.expect });
      case "aem_rendered_section": return tool("aem_check", { page: a.path, selector: a.selector ?? "body", index: a.index });
      case "aem_discover_site": return tool("aem_find", { kind: "site", path: a.siteRoot, page: a.page, limit: a.limit,
        options: { widths: a.widths ?? [1440, 390], compact: a.compact ?? false, componentLimit: a.componentLimit, componentOffset: a.componentOffset } });
      case "aem_learn_patterns": return tool("aem_find", { kind: "site", path: a.siteRoot, page: a.page, options: { learn: true, references: a.references, samples: a.samples } });
      case "aem_find_similar": return tool("aem_find", { kind: "sections", path: a.siteRoot, page: a.page, text: a.query, limit: a.limit, options: { reference: a.reference } });
      case "aem_render": return tool("aem_visual", { page: a.page, purchaseScenario: a.purchaseScenario, selector: a.selector, widths: a.widths ?? [1440, 768, 390], preview: a.preview, baseline: a.includeBaseline,
        options: { detail: !(a.compact || a.summaryOnly), images: !a.summaryOnly } });
      case "aem_compare_visual": return tool("aem_visual", { action: "compare", reference: a.reference, actual: a.actual });
      case "aem_import_reference": return tool("aem_visual", { action: "import", path: a.path });
      case "aem_auto_correct": {
        const { page, section, selector, reference, width, task, dryRun, approvedStyles, ...rest } = a;
        const shown = await tool("aem_visual", { action: "tune", page, section, selector, reference, widths: width ? [width] : undefined, task, options: rest });
        if (shown.error || dryRun !== false || !shown.previewId) return shown;
        return tool("aem_apply", { previewId: shown.previewId });
      }
      case "aem_build": return preview(a.dryRun, { action: "add", task: a.task, page: a.page, parent: a.parent, components: a.components, template: a.template, expect: a.expect,
        options: { position: a.position, full: a.full } });
      case "aem_update": return preview(a.dryRun, { action: "change", task: a.task, page: a.page, changes: a.changes, expect: a.expect, options: { full: a.full } });
      case "aem_apply_plan": return tool("aem_apply", { previewId: a.previewId });
      case "aem_clone_section": return preview(a.dryRun, { action: "copy", task: a.task, page: a.page, from: a.reference, section: a.section, parent: a.parent,
        options: { siteRoot: a.siteRoot, fields: a.fields } });
      case "aem_create_page": return preview(a.dryRun, { action: "create_page", task: a.task, parent: a.parentPath, name: a.name, title: a.title, template: a.template });
      case "aem_remove":
      case "aem_rollback": return preview(a.dryRun, { action: "undo", task: a.task, receiptId: a.receiptId });
      case "aem_publish": return preview(a.dryRun, { action: "publish", page: a.path, options: { action: a.action } });
      default: throw new Error(`${name} has no equivalent in TG-AEM`);
    }
  };
}
