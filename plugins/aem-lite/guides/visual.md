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
