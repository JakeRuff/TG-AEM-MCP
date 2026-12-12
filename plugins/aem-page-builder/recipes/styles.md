# Trace style decisions

Use aem_inspect_styles for the exact component path under jcr:content. Compare IDs, labels and classes against aem_policy_groups for its resource type and container. A missing mapping, an unreadable policy and an empty style group require different fixes.

Check aem_rendered_section for the wrapper that receives the class. Measure that wrapper and its child at the failing width with aem_render. If a class is present but ineffective, compare a working example for ancestor layout, breakpoint, selector specificity and missing CSS. State which causes remain hypotheses.

Keep unrelated selected IDs. In a single-choice group replace only the conflicting option. Check the complete proposed list in the dry run. Never copy style IDs across environments without resolving them locally. A shared policy affects other consumers. Report any required new option or stylesheet work separately. Direct property edits cannot create a new policy subtree.
