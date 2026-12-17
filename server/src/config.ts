import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

export interface AemInstanceConfig {
  url: string;
  user?: string;
  password?: string;
  /** Raw Cookie header, e.g. "login-token=..." copied from an authenticated author session. */
  cookie?: string;
  token?: string; // optional bearer token
  readConcurrency?: number;
}

export interface Config {
  target: AemInstanceConfig;
  source?: AemInstanceConfig;
  nodeRoots: string[];
  allowUploads: boolean;
  /** Content writes are only permitted under these JCR paths. Empty = read-only. */
  allowedRoots: string[];
  allowPublish: boolean;
  /** Push Experience Fragment variations to Adobe Target as offers. Off unless explicitly enabled. */
  allowTargetExport: boolean;
  /** Where receipts, captures and site profiles are written. */
  taskDir: string;
  /** Directory of the markdown guides served to agents. */
  guidesDir: string;
  limits: { buildComponents: number; updateChanges: number };
}

function env(name: string, fallback?: string): string | undefined {
  const v = process.env[name]?.trim();
  // An unfilled plugin option can arrive empty or as its literal "${user_config.x}" placeholder.
  if (v === undefined || v === "" || /^\$\{[^}]*\}$/.test(v)) return fallback;
  return v;
}

function bool(name: string, fallback: boolean): boolean {
  const v = env(name);
  if (v === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function instance(prefix: string, url: string): AemInstanceConfig {
  const endpoint = new URL(url);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === "https:" || (endpoint.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname))))
    throw Error("Use an HTTPS author URL or local HTTP without embedded credentials");
  return {
    url: url.replace(/\/$/, ""),
    user: env(`${prefix}_USER`),
    password: env(`${prefix}_PASSWORD`),
    cookie: env(`${prefix}_COOKIE`),
    token: env(`${prefix}_TOKEN`),
  };
}

export function loadConfig(): Config {
  const source = env("AEM_SOURCE_URL");
  const reads = env("AEM_READ_CONCURRENCY", "4")!;
  const bundled = fileURLToPath(new URL("../guides/", import.meta.url));
  const guidesDir = env("AEM_GUIDES_DIR") ?? (existsSync(bundled) ? bundled :
    fileURLToPath(new URL("../../plugins/tg-ai-stack/guides/", import.meta.url)));
  return {
    target: {
      ...instance("AEM", env("AEM_URL", "http://localhost:4502")!),
      readConcurrency: /^[1-4]$/.test(reads) ? Number(reads) : 1,
    },
    source: source ? instance("AEM_SOURCE", source) : undefined,
    nodeRoots: (env("AEM_NODE_ROOTS") ?? "").split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean),
    allowUploads: bool("AEM_ALLOW_UPLOADS", false),
    allowedRoots: (env("AEM_ALLOWED_ROOTS", "") || "").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean),
    allowPublish: bool("AEM_ALLOW_PUBLISH", false),
    allowTargetExport: bool("AEM_ALLOW_TARGET_EXPORT", false),
    taskDir: resolve(env("AEM_TASK_DIR") ?? join(env("CLAUDE_PLUGIN_DATA") ?? join(homedir(), ".aem-mcp"), "tasks")),
    guidesDir: resolve(guidesDir),
    limits: { buildComponents: 300, updateChanges: 100 },
  };
}
