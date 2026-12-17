# Mock up, verify and tune

## Mock up without saving

1. Find a selector that matches exactly one visible element: aem_check with selector shows the served markup. Prefer an id or a data-cq-resource-path attribute. Confirm every selector you will edit the same way.
2. aem_visual with page, selector, widths, your preview edits and baseline:true. For example

    {"page":"/content/example/en/home","selector":"main","widths":[1440,390],"baseline":true,"preview":[{"selector":"main h1","text":"Explore the coast","styles":{"line-height":"1.1","color":"#003b70"}},{"selector":"main .cards","atWidths":[390],"styles":{"gap":"16px"}}]}

3. Each capture starts fresh, so send all edits every time. Each selector must match one element, a leaf for plain text. Limit an edit to some widths with atWidths. To expand a native disclosure use {"selector":"main details","open":true}.
4. If a selector fails, go back to step 1. Do not guess another.
5. Show before and after per width and say exactly what changed. Label edited captures as mockups. For a mockup stop here.

Nothing above saves to AEM. Previews cannot add behavior. To build the result, map it to real dialog fields and style options and follow authoring.md.

## Verify saved changes

1. Restate the request as expected results. Derive them from the request and the reference, not from what was built.
2. Stored values: the readback in the aem_apply result, or aem_read with section.
3. Served markup: aem_check with expect. Each selector defaults to one match. Use text for exact copy with normalized whitespace and href for the exact served destination. Use count 0 for a removed wrapper. Check classes on the wrapper that carries them, and the element with data-show-hide-condition for each rule.

    {"page":"/content/example/en/details","expect":[{"selector":"#details","classes":["card"]},{"selector":"#rail-details","condition":{"kind":"options","name":"transport","operand":"eq","value":"Rail"}}]}

4. Run aem_visual with page and no preview. After a page save or with design targets the server automatically includes 1440, 768, 390 and 320 px on full-page reviews, even if a subset was requested. Include other supplied reference widths. Inspect every image through the footer, including all tiles on long pages. A selector other than body or html crops a section. Use the crop for closer review.
5. Compare visible hierarchy, wrapping, alignment, crops, emphasis and states with the reference. textStyles samples distinct rendered text runs, including nested formatting. Compare computed values and actual markup on relevant example pages. Reuse only confirmed choices. When a PNG exists use aem_visual compare at matching widths and crops.
6. Review each width's issues, markup and coverage. The last explicit expect list for this page is rerun on fresh page renders in this session. Supply the complete list when revising it. Check markup.parity for missing or displaced authored copy and action destinations even when explicit assertions passed. Resolve narrow columns, split words, missing actions, overflow and unexpected emphasis. Inspect the first review.evidence for receipt IDs, actual widths and stale results. Never infer behavior from a button or a successful save. Inspect visible states without submitting forms.
7. Fix confirmed issues within scope using authoring.md, then repeat the checks on the final revision. Report unresolved requirements, missing checks, receipt and capture IDs. Mark incomplete work explicitly. Distinguish author save, publication and export.

## Targeted comparisons

Supply options.design to aem_preview add/change or aem_visual for values supported by the design or an approved reference. The latest full list stays with this page during the server session. Replace it with a complete list after selector changes. Supply one visible selector per check and the corresponding viewport. Positions are document coordinates. Compare the element painting the text.

    {"page":"/content/example/en/home","options":{"design":[{"width":1280,"selector":"#intro","expected":{"contentWidth":960}},{"width":1280,"selector":"h1","word":"Discover","expected":{"fontWeight":700}}]}}

Use word for a unique nested text run. Supported values are width, height, contentWidth, insetLeft, insetRight, paddingLeft, paddingRight, paddingTop, paddingBottom, textAlign, x, y, gap, rowGap, fontSize, lineHeight (pixels), fontWeight (number), fontFamily (first declared family), fontStyle, color and background (six-digit hex). Allow one pixel for rounding. Colors and weights are exact. Unchecked details still need review. options.detail adds child metrics. options.images false returns capture IDs only.

For a specific component, use aem_read view styles with section and width. Add selector for a descendant and target for an actual measurement. For example, `{"contentWidth":960,"otherWidths":[{"width":360,"expected":{"contentWidth":312}}]}` compares allowed selections on both views. For a nested type style use `{"word":"Discover","fontWeight":700}`. For width targets without a supplied mobile target, mobile measurements are diagnostic. Inspect current, closer, remaining, truncated and evidence. An ancestor suggestion may affect siblings. Verify those sections before changing it. These trials are temporary. Never apply an inferred match without confirming the component and previewing the change.

## Tune styles against a reference

aem_visual tune tries a component's policy style options against a reference capture and proposes the closest. It needs page, section, a selector that is the component's own wrapper (its data-cq-resource-path, or a unique authored id) and reference. Put further widths in options otherViews. Inspect the proposal. If it returns a previewId, review it under the same authorization rules as a page change. A previewOnly result cannot be applied.

## Synthetic US purchase journey

For a visual review, call `aem_visual` once per page with the same `purchaseScenario`. Each width starts in a fresh browser context. The plugin supplies invented trip, traveler, plan and coverage data appropriate to that page before native scripts start. The quote entry form may reset to its normal blank state.

    {"page":"/content/purchase/travelguard/us/en/purchase/plans","purchaseScenario":"purchase-family","selector":"body","widths":[1440,390]}

Use the same parent path and these nine page names in order.

1. `start-your-quote`
2. `travelers`
3. `plans`
4. `optionals`
5. `checkout`
6. `travel-carriers`
7. `policy-documentation`
8. `payment`
9. `confirmation`

| Scenario | Travelers | Selected plan | Add-ons | Sample total |
|---|---:|---|---|---:|
| `purchase-standard` | 1 | Preferred | None | $100 |
| `purchase-family` | 4 | Preferred | CFAR | $355 |
| `purchase-premium` | 2 | Deluxe | CFAR and TMEUP | $530 |
| `purchase-minimal` | 1 | Essential only | None | $65 |
| `purchase-stress` | 4 | Deluxe with long sample text | CFAR and TMEUP | $14,129 |

For the original single-traveler comparisons use `optionals-standard` ($100), `optionals-cfar` ($135) or `optionals-both` ($150). For the cards alone on Optionals use `.product-display:has([data-quote-key="allOptionalsResponse"])`. Check for overlap with sticky elements when cropping tall sections on mobile.

Use only the configured QA Author or local AEM. The renderer allows the requested page and selected same-origin static assets, with a bundled copy of Material Symbols Rounded for offline icons. Each page is an independent snapshot. Payment fields that require a hosted service may be missing. No document requests, purchases, live prices or payment processing are supported. Never supply a real session or attempt to progress through the forms.

Label screenshots as synthetic. All reports include `synthetic: true`, the scenario and any warnings. Both sides of a baseline comparison use the same scenario. `previewOnly` identifies temporary visual edits. Omit `purchaseScenario` when verifying persisted content. If a page fails to settle, report the missing check.
