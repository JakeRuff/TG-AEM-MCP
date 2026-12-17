# Trace a style or isolate a regression

Read-only. Do not fix anything while diagnosing.

## Why a component looks the way it does

1. aem_read for the component's path below jcr:content.
2. aem_read view styles with that section: selected style IDs, their labels and the policy they come from.
3. aem_inventory with the one type and everywhere:true: which containers offer which styles. A missing mapping, an unreadable policy and an empty style group need different fixes.
4. aem_check with selector: which wrapper actually carries the class.
5. Run aem_read view styles with width for computed CSS and textStyles. The server tries the authored path or ID and labels inferred matches. Use selector to narrow the search. Inspect candidates when a match is ambiguous. If a class is present but has no effect, compare a working example for ancestor layout, breakpoint, selector specificity and missing CSS.
6. Report the responsible layer: the authored selection, the policy, the CSS or the parent layout. Say which parts are confirmed and which are guesses.

When changing styles keep unrelated selected styles, and in a single-choice group replace only the conflicting option. A page request does not authorize a policy change: a policy is shared by every page on the template. Report a needed new option or stylesheet work separately.

## Something is broken or missing

1. aem_info. A failed target, a redirect or a 403 is the finding: report it and stop.
2. Reproduce with the smallest case: one page, one section, one width, one content state. aem_check for server errors, aem_visual without preview for the visible symptom.
3. Compare the layers in this order and stop at the first that differs from what is expected: authored content (aem_read with section), served markup (aem_check with selector), styles (above), then a working example of the same component read the same way.
4. Report the first layer where the evidence diverges, the narrowest fix and every assumption you did not test.

- Missing content. Check template ownership, referenced fragments and conditional visibility before adding a duplicate.
- Broken layout. Compare a failing and a working width with the same content. Check parent overflow, long text, images and empty values.
- Wrong repeated values. Compare field names, bindings and authored loops across zero, one and several records. Keep runtime tokens.
- Broken interaction. Isolated Chrome blocks form posts. Report signed-in, submission and payment states as untested.
- Interrupted write. Read aem_read view receipts and the current values. Never retry blindly.
