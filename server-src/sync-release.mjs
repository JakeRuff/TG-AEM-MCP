// One version for both marketplaces and the stdio handshake.
import { readFileSync, writeFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const root = "../plugins/aem-page-builder/";
for (const file of ["plugin.json", ".claude-plugin/plugin.json"]) {
  const path = root + file;
  const source = readFileSync(path, "utf8");
  const manifest = JSON.parse(source);
  if (manifest.name !== "aem-page-builder") throw Error("Unexpected plugin identity");
  const next = source.replace('"version": "' + manifest.version + '"', '"version": "' + pkg.version + '"');
  if (JSON.parse(next).version !== pkg.version) throw Error("Unable to synchronize " + path);
  if (next !== source) writeFileSync(path, next);
}
