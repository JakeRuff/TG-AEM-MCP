# Try a visual change

Capture a baseline using aem_render with a unique wrapper selector and the requested widths. Repeat with preview. For example, after confirming these selectors exist, use

    {"page":"/content/example/en/home","selector":"main","widths":[1440,390],"preview":[{"selector":"main h1","text":"Explore the coast","styles":{"line-height":"1.1","color":"#003b70"}},{"selector":"main .cards","styles":{"gap":"16px"}}]}

Each capture starts fresh. Send the complete set of desired edits again for the next iteration. Plain text changes need a leaf element. Each selector must match one element. Use separate calls for different mobile and desktop edits. A preview can explore appearance but cannot add component behavior.

Inspect the PNGs for wrapping, cropping, overflow and missing states. Compare corresponding capture IDs at equal widths using aem_compare_visual. If Chrome is unavailable, report that visual review is pending. For a mockup request stop here.

For implementation map the chosen result back to live dialog fields and supported style options. Recheck a fresh capture without preview after saving. Only that capture can demonstrate the persisted appearance.
