# Verify against the request

Choose checks proportional to the change. For metadata, reread the exact property and type. For visual changes compare the saved component values, aem_check_page and a fresh aem_render without preview at the requested widths. Inspect both the affected section and nearby layout.

When a write already returned successful readback and verification for your expect checks, reuse those results. Repeat aem_check_page only for new assertions or changed content. A failed verification can follow a successful save. Inspect the receipt before retrying. Check interactive behavior separately.

Use aem_compare_visual for like-sized crops at equal widths. Inspect the actual PNGs. A lower pixel error can coexist with missing content. Check wrapping, cropping, horizontal overflow, empty and repeated states, and differences around the affected breakpoint. Record which widths have a reference.

A successful receipt confirms the requested properties were stored. Derive expected markup from the original requirements and reference independently of the compiled tree. Pass an expect array to aem_check_page. Each selector defaults to one match. Use count 0 for a removed wrapper. Check classes on the actual styled wrapper and select the element carrying data-show-hide-condition for each rule.

```json
{
  "path": "/content/example/en/details",
  "expect": [
    { "selector": "#details", "classes": ["card"] },
    { "selector": "#rail-details", "condition": { "kind": "options", "name": "transport", "operand": "eq", "value": "Rail" } }
  ]
}
```

Without expect, the tool checks HTTP and server errors only. Markup checks cannot confirm JavaScript behavior. Exercise both branches using an isolated browser when available, without submitting the form. Report missing interactive checks.

For forms check labels, field names, service settings, dynamic bindings and error placement. Report keyboard interaction, data submission and other untested behavior separately. Treat previewOnly captures as mockups.

Summarize expected and observed behavior, remaining issues, receipt or capture IDs and unverified states. Distinguish an author save, an asset upload and publication.

For style optimization use aem_auto_correct only with a matching reference and crop. Include agreed breakpoint references in otherViews and inspect the proposed changes. Use a wrapper with the component’s exact data-cq-resource-path, data-cq-path, data-resource-path or unique authored HTML ID. A previewOnly result cannot authorize a write. Verify the target with aem_get_page and aem_rendered_section.

## Independent review

For multi-section or shared changes, use aem-reviewer when requested and available. In other clients use aem-verify for a separate read-only pass. Supply the request, page, section paths, selectors, widths, reference IDs and any relevant CSS diff. Keep writes with the main agent.

- Read the changed subtree with aem_get_page using path and section. Compare with aem_rendered_section to separate authored containers from generated wrappers. Flag redundant nesting only when a simpler structure preserves layout, behavior and author controls.
- Check selected styles with aem_inspect_styles. For possible policy overlap, compare classes and choices in aem_policy_groups for the relevant containers. Similar labels alone cannot establish duplication.
- Match supplied CSS to the markup. Check whether selector specificity overrides an author’s choice. Trace dependencies on generated IDs or ancestors that could change when authors copy or move a component. Cite the rule and affected path. Report missing evidence and untested behavior without modifying the page.
