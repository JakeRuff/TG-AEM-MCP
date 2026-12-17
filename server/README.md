# TG-AEM development

Work in `server/` with Node 24 and a local Chrome executable. Users install the generated plugin directly. Developers use the lockfile.

```sh
npm ci
export AEM_CHROME_PATH="/path/to/your/Chrome/executable"
npm run bundle
npm test
npm run benchmark:build
AEM_MCP_SERVER=../plugins/tg-ai-stack/server/aem-server.mjs npm test
```

The suite uses an in-memory author, Core Component fixtures and a copied plugin. Browser tests need `AEM_CHROME_PATH`. The build benchmark checks that serial and bounded concurrent reads produce the same content, request scope and receipts. No live credentials are needed. The optional `npm run test:live -- /absolute/path/to/pairs.json` reads pre-authored outputs from a configured author. See `test/live.mjs` for the input fields.

- `src/tools.ts` registers nine tools. `previews.ts` stores short-lived approvals. `session.ts`, `build.ts` and the domain modules perform validation, scoped changes and readback. The old operation names in `test/legacy.mjs` are test adapters only.
- `src/visual.ts` handles authenticated AEM captures. The general Chrome DevTools MCP has its own launcher and isolated browser. Its upstream CLI, workers and third-party notices come from the exact pinned package. The launcher expands the checked-in archive under private plugin data on first use. No runtime npm download is needed.
- Change the version in `package.json` and update its lockfile. `npm run bundle` synchronizes both host manifests and regenerates the AEM bundle, Chrome archive and notices. Commit these with source changes. Keep the upstream license files and fixture attribution.
- From the repo root run `claude plugin validate . --strict` and `claude plugin validate plugins/tg-ai-stack --strict`. Check a clean local install before publishing.

## Private release check

In a new Claude Code session run `/tg-ai-stack:check-setup`. Confirm the correct author and empty grants, then read a known page. Verify a managed Figma frame, the intended Target workspace and a CJA data view with an authorized team account. Check an approved disposable page in a sandbox with narrowly scoped writes. Verify a small change, its receipt and its undo. Keep publication and offer export disabled for this check.
