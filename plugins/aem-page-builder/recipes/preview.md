# Try a visual change

Use aem_render with a stable, visible parent selector. Set includeBaseline to capture the original immediately before each modified view. For example, after confirming these selectors exist, use

    {"page":"/content/example/en/home","selector":"main","widths":[1440,390],"includeBaseline":true,"preview":[{"selector":"main h1","text":"Explore the coast","styles":{"line-height":"1.1","color":"#003b70"}},{"selector":"main .cards","atWidths":[390],"styles":{"gap":"16px"}}]}

Each capture starts fresh. Send the complete set of desired edits again for the next iteration. Plain text changes need a leaf element. Each selector must match one element. Use atWidths to scope each edit to selected widths. An untouched width returns one original. Reports and PNGs are in the same order. To preview an expanded native disclosure include {"selector":"main details","open":true}. This does not simulate a click or prove scripted behavior. A preview can explore appearance but cannot add component behavior.

Inspect the PNGs for wrapping, cropping, overflow and missing states. Compare corresponding capture IDs at equal widths using aem_compare_visual. If Chrome is unavailable, report that visual review is pending. For a mockup request stop here.

For implementation map the chosen result back to live dialog fields and supported style options. Recheck a fresh capture without preview after saving. Only that capture can demonstrate the persisted appearance.
