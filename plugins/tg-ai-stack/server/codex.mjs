// Translate a private Codex profile into the same inputs used by the shared server.
// Never mix inherited author credentials or write grants with a different profile.
import { homedir } from "node:os";
import { join } from "node:path";
import { lstatSync, readFileSync } from "node:fs";

const file = join(homedir(), ".aem-mcp", "codex.json");
const strings = ["AEM_URL", "AEM_USER", "AEM_PASSWORD", "AEM_COOKIE", "AEM_TOKEN",
  "AEM_ALLOWED_ROOTS", "AEM_NODE_ROOTS", "AEM_READ_CONCURRENCY", "AEM_SOURCE_URL", "AEM_SOURCE_USER",
  "AEM_SOURCE_PASSWORD", "AEM_SOURCE_COOKIE", "AEM_SOURCE_TOKEN"];
const flags = ["AEM_ALLOW_UPLOADS", "AEM_ALLOW_PUBLISH", "AEM_ALLOW_TARGET_EXPORT"];

function profile() {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 65536) throw Error("Expected a small regular file");
  if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))
    throw Error("Use a file owned by your account with mode 600");
  let data;
  try { data = JSON.parse(readFileSync(file, "utf8")); }
  catch { throw Error("Cannot read valid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Expected a settings object");
  // Profiles created before rc.8 may still carry this retired setting.
  delete data.FIGMA_TOKEN;
  for (const [key, value] of Object.entries(data)) {
    if (strings.includes(key) ? typeof value !== "string" : !flags.includes(key) || typeof value !== "boolean")
      throw Error("Unknown setting or incorrect type. Use JSON booleans for permissions.");
  }
  for (const value of [data.AEM_URL, ...(data.AEM_SOURCE_URL ? [data.AEM_SOURCE_URL] : [])]) {
    const url = URL.canParse(value) && new URL(value);
    if (!url || url.username || url.password || url.search || url.hash ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))))
      throw Error("Use an HTTPS author URL or local HTTP without embedded credentials");
  }
  return data;
}

for (const key of [...strings, ...flags, "CLAUDE_PLUGIN_DATA", "AEM_TASK_DIR", "AEM_GUIDES_DIR"]) delete process.env[key];
if (process.env.PLUGIN_DATA) process.env.AEM_TASK_DIR = join(process.env.PLUGIN_DATA, "tasks");
let settings;
try { settings = profile(); }
catch (error) {
  console.error("Invalid ~/.aem-mcp/codex.json. " + error.message);
  process.exit(1);
}
if (settings) {
  for (const [key, value] of Object.entries(settings)) process.env[key] = String(value);
} else {
  process.argv.push("--setup-only");
}
await import("./aem-server.mjs");
