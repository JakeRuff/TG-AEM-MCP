import { readFileSync, existsSync } from "node:fs";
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
  source?: AemInstanceConfig; // optional older AEM instance to migrate from (read-only)
  /** Content writes are only permitted under these JCR paths. Empty = no writes. */
  allowedRoots: string[];
  nodeRoots: string[];
  allowUploads: boolean;
  allowPublish: boolean;
  figmaToken?: string;
  /** Where receipts and task evidence are written. */
  taskDir: string;
  /** Optional directory of markdown recipes exposed to agents. */
  recipesDir?: string;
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
  return {
    url: url.replace(/\/$/, ""),
    user: env(`${prefix}_USER`),
    password: env(`${prefix}_PASSWORD`),
    cookie: env(`${prefix}_COOKIE`),
    token: env(`${prefix}_TOKEN`),
  };
}

export function loadConfig(): Config {
  const sourceUrl = env("AEM_SOURCE_URL");
  const reads = env("AEM_READ_CONCURRENCY", "4")!;
  const bundled = fileURLToPath(new URL("../recipes/", import.meta.url));
  const recipesDir = env("AEM_RECIPES_DIR") ?? (existsSync(bundled) ? bundled :
    fileURLToPath(new URL("../../plugins/aem-page-builder/recipes/", import.meta.url)));
  return {
    target: {
      ...instance("AEM", env("AEM_URL", "http://localhost:4502")!),
      readConcurrency: /^[1-4]$/.test(reads) ? Number(reads) : 1,
    },
    source: sourceUrl ? instance("AEM_SOURCE", sourceUrl) : undefined,
    allowedRoots: (env("AEM_ALLOWED_ROOTS", "") || "")
      .split(",")
      .map((s) => s.trim().replace(/\/$/, ""))
      .filter(Boolean),
    nodeRoots: (env("AEM_NODE_ROOTS") ?? "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean),
    allowUploads: bool("AEM_ALLOW_UPLOADS", false),
    allowPublish: bool("AEM_ALLOW_PUBLISH", false),
    figmaToken: env("FIGMA_TOKEN"),
    taskDir: resolve(env("AEM_TASK_DIR") ?? join(env("CLAUDE_PLUGIN_DATA") ?? join(homedir(), ".aem-mcp"), "tasks")),
    recipesDir: resolve(recipesDir),
    limits: { buildComponents: 300, updateChanges: 100 },
  };
}

export function readJsonFile(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}
