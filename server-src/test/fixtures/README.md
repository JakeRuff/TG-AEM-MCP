# Test fixtures from real AEM projects

Unmodified excerpts, used so the dialog parser and policy resolver are tested against content that
real AEM projects ship rather than against hand-written stand-ins.

| Directory | Source | Commit | Licence |
| --- | --- | --- | --- |
| `aem-core-wcm-components/` | https://github.com/adobe/aem-core-wcm-components | `eea8d834c1aef5685713c8f6ac3a77a02d0ab6bc` (2026-11-30) | Apache-2.0, see `LICENSE` there |
| `aem-guides-wknd/` | https://github.com/adobe/aem-guides-wknd | `503c33312a907ddd9c30e7c56ca9c7409e457028` (2026-10-15) | MIT, see `LICENSE` there |

What is included: component definitions and edit dialogs of the Core Components that the WKND
proxies extend, the shared dialog snippets they include, WKND's own component definitions, its
editable templates and policies, and two sample article pages.

`test/fixtures.mjs` loads these FileVault `.content.xml` trees into the JSON the mock AEM serves.
