import { build } from "esbuild";
import { readFileSync, writeFileSync, readdirSync, copyFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { join } from "node:path";

const root = "../plugins/tg-ai-stack";
const json = path => JSON.parse(readFileSync(path, "utf8"));
const pkg = json("package.json");
for (const name of ["plugin.json", ".claude-plugin/plugin.json"]) {
  const path = join(root, name);
  const manifest = json(path);
  if (manifest.name !== "tg-ai-stack") throw Error("Unexpected plugin name");
  writeFileSync(path, JSON.stringify({ ...manifest, version: pkg.version }, null, 2) + "\n");
}
await build({
  entryPoints: ["src/index.ts"], outfile: join(root, "server/aem-server.mjs"),
  platform: "node", format: "esm", target: "node22", bundle: true,
  minify: true, keepNames: true, legalComments: "eof",
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
});

// Upstream ships standalone JS, workers and Markdown. Preserve their relative paths.
// Exclude the CLI skills and npm build scripts. No network access at plugin startup.
const chrome = "node_modules/chrome-devtools-mcp";
const upstream = json(join(chrome, "package.json"));
if (upstream.version !== pkg.devDependencies["chrome-devtools-mcp"]) throw Error("Unexpected DevTools version");
const src = join(chrome, "out/Default/gen/src");
const files = { "package.json": JSON.stringify({ type: "module", version: upstream.version }) };
for (const entry of readdirSync(src, { withFileTypes: true, recursive: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const bytes = readFileSync(path);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes)) throw Error("Unexpected binary file " + path);
  files[path.slice(src.length + 1).replaceAll("\\", "/")] = text;
}
const sorted = Object.fromEntries(Object.entries(files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0));
const archive = brotliCompressSync(JSON.stringify(sorted), { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
writeFileSync(join(root, "server/chrome.br"), archive);
copyFileSync(join(chrome, "LICENSE"), join(root, "server/CHROME_LICENSE"));
copyFileSync(join(src, "third_party/THIRD_PARTY_NOTICES"), join(root, "server/CHROME_NOTICES"));
