# Try a visual change

Use aem_render with a stable, visible parent selector. Use compact:true for PNGs with wrapper metrics. Omit compact to inspect child metrics. Set includeBaseline for before-and-after captures. For example, after confirming these selectors exist, use

    {"page":"/content/example/en/home","selector":"main","widths":[1440,390],"compact":true,"includeBaseline":true,"preview":[{"selector":"main h1","text":"Explore the coast","styles":{"line-height":"1.1","color":"#003b70"}},{"selector":"main .cards","atWidths":[390],"styles":{"gap":"16px"}}]}

Each capture starts fresh. Resend all edits each time. Each selector must match one element, a leaf for plain text. Scope edits with atWidths. Untouched widths return one original each. PNGs follow report order. To expand a native disclosure use {"selector":"main details","open":true}. Previews cannot add behavior. Opening a disclosure neither simulates a click nor proves scripted behavior.

Compare corresponding capture IDs at equal widths with aem_compare_visual. Inspect the PNGs for wrapping, cropping, overflow and missing states. If Chrome is unavailable, report visual review pending. For mockups stop here.

For implementation map the chosen result back to live dialog fields and supported style options. Recheck a fresh capture without preview after saving. Only that capture can demonstrate the persisted appearance.
