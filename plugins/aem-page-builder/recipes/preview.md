# Try a visual change

Use aem_render with a stable, visible parent selector. Use compact:true for PNGs with wrapper metrics. Omit compact to inspect child metrics. Set includeBaseline for before-and-after captures. For example, after confirming these selectors exist, use

    {"page":"/content/example/en/home","selector":"main","widths":[1440,390],"compact":true,"includeBaseline":true,"preview":[{"selector":"main h1","text":"Explore the coast","styles":{"line-height":"1.1","color":"#003b70"}},{"selector":"main .cards","atWidths":[390],"styles":{"gap":"16px"}}]}

Each capture starts fresh. Resend all edits each time. Each selector must match one element, a leaf for plain text. Scope edits with atWidths. Untouched widths return one original each. PNGs follow report order. To expand a native disclosure use {"selector":"main details","open":true}. Previews cannot add behavior. Opening a disclosure neither simulates a click nor proves scripted behavior.

Compare corresponding capture IDs at equal widths with aem_compare_visual. Inspect the PNGs for wrapping, cropping, overflow and missing states. If Chrome is unavailable, report visual review pending. For mockups stop here.

For implementation map the chosen result back to live dialog fields and supported style options. Recheck a fresh capture without preview after saving. Only that capture can demonstrate the persisted appearance.

## Synthetic US purchase journey

For a visual review, call `aem_render` once per page with the same `purchaseScenario`. Each width starts in a fresh browser context. The plugin supplies invented trip, traveler, plan and coverage data appropriate to that page before native scripts start. The quote entry form may reset to its normal blank state.

    {"page":"/content/purchase/travelguard/us/en/purchase/plans","purchaseScenario":"purchase-family","selector":"body","widths":[1440,390],"compact":true}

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
