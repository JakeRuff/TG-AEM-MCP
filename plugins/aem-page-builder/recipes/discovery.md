# Find the owner before changing a page

1. Check aem_info for the target and available capabilities. On an existing page, use aem_inventory. Resolve allowedSets and stylePolicy for the actual parent. Use aem_policy_groups with the full resource type to compare template mappings across containers. A component allowed elsewhere may be unavailable here.
2. Pair the relative path from aem_get_page with its wrapper in aem_rendered_section. Compare aem_inspect_styles with rendered classes and measured styles. If authored data is correct but the rendering differs, check responsive rules, inherited styles, template content and fragment references before editing.
3. For a new section inspect an approved same-template example via aem_get_component with exampleRoot. Prefer one component whose dialog owns the content, image and actions. Preserve authored fields, repeated items and dynamic values. A screenshot only illustrates one state.
4. For a larger site use aem_discover_site with the agreed root and page, aem_learn_patterns on selected references, then aem_find_similar. Verify each match against the current inventory before previewing aem_clone_section.
5. Identify the least invasive fix. Distinguish a missing field value, unavailable policy option, missing deployed CSS and missing component behavior. Describe the smallest unsupported requirement and continue independent work.

A container can have a null policy and still accept children. Use its allowedSet for placement. When allowedChildrenPolicy appears, it identifies the ancestor supplying the list. Resolve styles and settings separately on the component itself. If two allowed types share a short name, use the full resource type from inventory.
