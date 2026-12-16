// One version for the server, the plugin manifest and the stdio handshake.
import { readFileSync, writeFileSync } from "node:fs";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const path = "../plugins/aem-lite/.claude-plugin/plugin.json";
const source = readFileSync(path, "utf8");
const manifest = JSON.parse(source);
if (manifest.name !== "aem-lite") throw Error("Unexpected plugin identity");
const next = source.replace(`"version": "${manifest.version}"`, `"version": "${version}"`);
if (JSON.parse(next).version !== version) throw Error("Unable to synchronize " + path);
if (next !== source) writeFileSync(path, next);
