import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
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
