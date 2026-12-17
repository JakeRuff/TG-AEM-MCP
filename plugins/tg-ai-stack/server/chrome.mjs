import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { brotliDecompressSync } from "node:zlib";

// Publish a complete private copy atomically, including when two sessions start together.
const data = process.env.CLAUDE_PLUGIN_DATA || join(homedir(), ".aem-mcp");
const archive = readFileSync(new URL("chrome.br", import.meta.url));
const folder = join(data, "chrome-" + createHash("sha256").update(archive).digest("hex").slice(0, 20));
const main = join(folder, "bin/chrome-devtools-mcp.js");
if (!existsSync(main)) {
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(data, ".devtools-"));
  try {
    const files = JSON.parse(brotliDecompressSync(archive).toString("utf8"));
    for (const [name, content] of Object.entries(files)) {
      if (name.split("/").some(s => !s || s === "." || s === ".." || /[\\:]/.test(s))) throw Error("Invalid archive entry");
      const path = join(temp, name);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, content, { flag: "wx", mode: 0o600 });
    }
    try { renameSync(temp, folder); }
    catch (error) { if (!existsSync(main)) throw error; }
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
if (process.env.AEM_CHROME_PATH) process.argv.push("--executable-path", process.env.AEM_CHROME_PATH);
for (const key of Object.keys(process.env)) if (key.startsWith("AEM_")) delete process.env[key];
await import(pathToFileURL(main).href);
