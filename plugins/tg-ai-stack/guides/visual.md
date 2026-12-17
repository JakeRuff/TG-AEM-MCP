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
3. Served markup: aem_check with expect. Each selector defaults to one match. Use count 0 for a removed wrapper. Check classes on the wrapper that carries them, and the element with data-show-hide-condition for each rule.

    {"page":"/content/example/en/details","expect":[{"selector":"#details","classes":["card"]},{"selector":"#rail-details","condition":{"kind":"options","name":"transport","operand":"eq","value":"Rail"}}]}

4. Appearance: aem_visual without preview at every agreed width, on the affected section and the layout around it. Where a reference capture exists, aem_visual compare at the same width and crop.
5. Report expected and observed behavior, remaining issues, receipt and capture IDs and what was not verified. Keep an author save, a publication and a Target export apart.

aem_apply already returns readback and a check of the page. Reuse them. Without expect, aem_check only proves the page renders. Markup checks cannot confirm JavaScript behavior. Look at the images: a lower pixel error can coexist with missing content. Check wrapping, cropping, horizontal overflow, empty and repeated states. If no browser is available, say visual review is pending.

Results carry wrapper metrics. options {"detail":true} adds child metrics. options {"images":false} returns capture IDs without images.

## Tune styles against a reference

aem_visual tune tries a component's policy style options against a reference capture and proposes the closest. It needs page, section, a selector that is the component's own wrapper (its data-cq-resource-path, or a unique authored id) and reference. Put further widths in options otherViews. Inspect the proposal. If it returns a previewId, apply it only after approval. A previewOnly result cannot be applied.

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
