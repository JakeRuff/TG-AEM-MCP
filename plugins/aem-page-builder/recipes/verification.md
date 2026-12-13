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

For a multi-section redesign or shared change, use the aem-reviewer agent when available and requested. In other clients follow the aem-verify skill as a separate read-only review pass. Give it the request, target, exact sections, widths and reference IDs. Keep writes with the main agent.

Summarize expected and observed behavior, remaining issues, receipt or capture IDs and unverified states. Distinguish an author save, an asset upload and publication.

For style optimization use aem_auto_correct only with a matching reference and crop. Include agreed breakpoint references in otherViews and inspect the proposed changes. Use a wrapper with the component’s exact data-cq-resource-path, data-cq-path, data-resource-path or unique authored HTML ID. A previewOnly result cannot authorize a write. Verify the target with aem_get_page and aem_rendered_section.
