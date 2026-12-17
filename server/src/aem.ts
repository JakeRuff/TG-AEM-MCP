import type { AemInstanceConfig } from "./config.js";

/** A readable reason for a failed connection, with a hint when a certificate is the cause. */
export function connectionError(e: any): string {
  const cause = e?.cause?.code ?? e?.cause?.message ?? e?.message ?? String(e);
  const cert = /CERT|certificate|unable to verify/i.test(String(cause) + " " + (e?.cause?.message ?? ""));
  return cert ? `${cause} (the certificate is not trusted: on a network that inspects HTTPS, the company root certificate must be in the system store or in NODE_EXTRA_CA_CERTS; restart after fixing it)` : String(cause);
}

export class AemError extends Error {
  constructor(message: string, public status?: number, public body?: string) {
    super(message);
  }
}

export interface WriteGuard {
  allowedRoots: string[];
  setting?: "AEM_NODE_ROOTS";
}

type FormValue = string | number | boolean | string[];

/** Servlets that take the content path in the body. Their callers check that path with assertWritable. */
const BODY_PATH_SERVLETS = new Set(["/bin/wcmcommand", "/bin/replicate.json", "/libs/cq/experience-fragments/content/commons/targetexporter.html"]);

/** Upper bound on requests for one tree read, so a huge subtree fails loudly instead of hammering author. */
const MAX_TREE_REQUESTS = 1500;

const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 120_000;

type Read = { json: any } | { allowed: number };

/** Settle a bounded batch before reporting any result. Consumers handle failures in plan order. */
export async function* orderedReads<T, R>(items: T[], concurrency: number, read: (item: T, slots: number) => Promise<R>) {
  const limit = Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 4 ? concurrency : 1;
  for (let i = 0; i < items.length; i += limit) {
    const batch = items.slice(i, i + limit);
    // A single large subtree can use the whole budget. Sibling subtrees must share it.
    const slots = Math.floor(limit / batch.length);
    const results = await Promise.allSettled(batch.map(async item => read(item, slots)));
    for (const [j, item] of batch.entries()) yield [item, results[j]] as const;
  }
}

/**
 * Minimal HTTP client for AEM 6.5 (on-prem / AMS, service packs, non-LTS).
 * Uses only APIs that exist on classic 6.5: Sling GET/POST servlets, WCMCommand,
 * QueryBuilder, Assets HTTP API, replication servlet, Granite CSRF token.
 */
export class AemClient {
  private csrf?: { token: string; fetchedAt: number };
  private user?: Promise<string | undefined>;

  constructor(public readonly cfg: AemInstanceConfig, private guard?: WriteGuard, public readonly label = "target") {}

  get readConcurrency() { return this.cfg.readConcurrency ?? 4; }

  authHeaders(): Record<string, string> {
    if (this.cfg.cookie) return { Cookie: this.cfg.cookie };
    if (this.cfg.token) return { Authorization: `Bearer ${this.cfg.token}` };
    if (this.cfg.user) {
      const b = Buffer.from(`${this.cfg.user}:${this.cfg.password ?? ""}`).toString("base64");
      return { Authorization: `Basic ${b}` };
    }
    return {};
  }

  url(path: string, query?: string): string {
    if (!path.startsWith("/")) throw new AemError("Use an absolute AEM repository path.");
    // fetch() would resolve dot segments, so "/content/../system/console" must never reach it.
    if (path.split("/").some((seg) => seg === "." || seg === "..")) throw new AemError(`Path may not contain '.' or '..' segments: ${path}`);
    const encoded = path
      .split("/")
      .map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ":").replace(/%40/g, "@"))
      .join("/");
    return this.cfg.url + encoded + (query ? `?${query}` : "");
  }

  async request(path: string, init: RequestInit = {}, query?: string): Promise<Response> {
    const headers = { "Cache-Control": "no-cache", ...this.authHeaders(), ...(init.headers as Record<string, string> | undefined) };
    const method = init.method ?? "GET";
    const read = method === "GET";
    // Writes get longer: a slow author still finishes them, and a timed-out write has an unknown outcome.
    const timeout = read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;
    let res: Response;
    for (let attempt = 0; ; attempt++) {
      const retry = read && attempt < 2 && !init.signal?.aborted;
      let delay = 200 * 2 ** attempt;
      try {
        res = await fetch(this.url(path, query), { ...init, headers, redirect: "manual", signal: init.signal ?? AbortSignal.timeout(timeout) });
        if (!retry || ![429, 502, 503, 504].includes(res.status)) break;
        const header = res.headers.get("retry-after");
        if (header) {
          const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
          if (!Number.isFinite(wait) || wait > 5000) break;
          delay = Math.max(delay, wait);
        }
        await res.body?.cancel();
      } catch (e: any) {
        if (e?.name === "TimeoutError") {
          throw new AemError(`AEM ${this.label} did not answer ${method} ${path} within ${timeout / 1000}s.` +
            (read ? "" : " The write may still have been applied. Inspect the content before retrying."));
        }
        if (!retry || !["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET"].includes(e.cause?.code)) {
          throw new AemError(`Cannot reach AEM ${this.label} at ${this.cfg.url}: ${connectionError(e)}`);
        }
      }
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 300) {
      throw new AemError(`AEM ${this.label} redirected ${init.method ?? "GET"} ${path} (HTTP ${res.status}) — usually an expired session.`, res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new AemError(`AEM ${this.label} refused ${init.method ?? "GET"} ${path} (HTTP ${res.status}). Check credentials/ACLs.`, res.status);
    }
    return res;
  }

  async getText(path: string, query?: string): Promise<{ status: number; text: string }> {
    const res = await this.request(path, {}, query);
    return { status: res.status, text: await res.text() };
  }

  /**
   * Read a node tree as JSON, complete to the requested depth.
   *
   * Sling's GET servlet refuses deep reads that touch more than json.maximumresults nodes (200 by
   * default) with HTTP 300 and the depths it will serve. A real page passes that limit quickly,
   * so the tree is then read at the offered depth and every node at the cut is read on its own.
   * The result is never silently shallower than asked for.
   */
  async getJson(path: string, depth: number | "infinity" = 1, slots?: number): Promise<any> {
    return this.readTree(path, depth === "infinity" ? Infinity : depth, { left: MAX_TREE_REQUESTS }, slots);
  }

  private async readOnce(path: string, selector: string, budget: { left: number }): Promise<Read> {
    if (--budget.left < 0) {
      throw new AemError(`${path} is too large to read in one call (more than ${MAX_TREE_REQUESTS} requests). Read a sub-path instead.`);
    }
    // Sling defaults to depth zero. An explicit .0 can resolve to a literal sibling instead.
    const url = selector === "0" ? `${path}.json` : `${path}.${selector}.json`;
    const res = await this.request(url);
    const text = await res.text();
    if (res.status === 404) throw new AemError(`Not found on ${this.label}: ${path}`, 404);
    if (res.status === 300) {
      let allowed = 0;
      try {
        const m = String(JSON.parse(text)[0] ?? "").match(/\.(\d+)\.json$/);
        if (m) allowed = Number(m[1]);
      } catch {
        /* no list: fall back to depth 1, which Sling always serves */
      }
      return { allowed };
    }
    if (!res.ok) throw new AemError(`GET ${url} failed (HTTP ${res.status})`, res.status, text.slice(0, 500));
    try {
      return { json: JSON.parse(text) };
    } catch {
      throw new AemError(`GET ${url} did not return JSON`, res.status, text.slice(0, 300));
    }
  }

  private async readTree(path: string, depth: number, budget: { left: number }, slots?: number): Promise<any> {
    const first = await this.readOnce(path, depth === Infinity ? "infinity" : String(depth), budget);
    if ("json" in first) return first.json;
    const level = Math.max(1, Math.min(first.allowed, depth));
    const top = await this.readOnce(path, String(level), budget);
    if (!("json" in top)) throw new AemError(`${path}: AEM offered depth ${level} and then refused it. Read a sub-path instead.`, 300);
    if (level >= depth) return top.json;
    const cut: { parent: any; key: string; path: string }[] = [];
    const walk = (node: any, p: string, d: number) => {
      for (const [k, v] of Object.entries(node)) {
        if (!v || typeof v !== "object" || Array.isArray(v)) continue;
        if (d + 1 === level) cut.push({ parent: node, key: k, path: `${p}/${k}` });
        else walk(v, `${p}/${k}`, d + 1);
      }
    };
    walk(top.json, path, 0);
    if (slots !== undefined) {
      const reads = orderedReads(cut, slots, (c, share) => this.readTree(c.path, depth - level, budget, share));
      for await (const [c, result] of reads) {
        if (result.status === "rejected") throw result.reason;
        c.parent[c.key] = result.value;
      }
      return top.json;
    }
    for (let i = 0; i < cut.length; i += 4) {
      await Promise.all(
        cut.slice(i, i + 4).map(async (c) => {
          c.parent[c.key] = await this.readTree(c.path, depth - level, budget);
        })
      );
    }
    return top.json;
  }

  async exists(path: string): Promise<boolean> {
    const res = await this.request(`${path}.json`, { method: "GET" });
    await res.arrayBuffer();
    if (res.status === 404) return false;
    if (!res.ok) throw new AemError("Could not confirm " + path + " (HTTP " + res.status + ").", res.status);
    return true;
  }

  /** The signed-in user's ID, read once. Undefined when AEM does not report it. */
  userId(): Promise<string | undefined> {
    return (this.user ??= (async () => {
      try {
        const res = await this.request("/libs/granite/security/currentuser.json");
        const id = res.ok ? ((await res.json()) as { authorizableId?: unknown }).authorizableId : undefined;
        return typeof id === "string" && id ? id : undefined;
      } catch {
        return undefined;
      }
    })());
  }

  async queryBuilder(params: Record<string, string>): Promise<any> {
    const res = await this.request("/bin/querybuilder.json", {}, new URLSearchParams(params).toString());
    const text = await res.text();
    if (!res.ok) throw new AemError(`QueryBuilder failed (HTTP ${res.status})`, res.status, text.slice(0, 500));
    try {
      return JSON.parse(text);
    } catch {
      throw new AemError("QueryBuilder did not return JSON — usually an expired session.", res.status, text.slice(0, 200));
    }
  }

  // ---------- writes ----------

  assertWritable(path: string): void {
    if (!this.guard) throw new AemError(`AEM ${this.label} is read-only in this server.`);
    const setting = this.guard.setting ?? "AEM_ALLOWED_ROOTS";
    if (!this.guard.allowedRoots.length) throw new AemError("No writable roots configured. Set " + setting + " to the paths this task may change.");
    const p = path.replace(/\/$/, "");
    if (p.split("/").includes("..")) throw new AemError(`Path may not contain '..': ${path}`);
    const ok = this.guard.allowedRoots.some((root) => p === root || p.startsWith(root + "/"));
    if (!ok) {
      throw new AemError(`Refusing to write ${path}: outside ${setting} (${this.guard.allowedRoots.join(", ")}).`);
    }
  }

  /** Every write goes through here, so a tool that forgets its own check still cannot leave the allowed roots. */
  private assertRequestWritable(path: string): void {
    if (!this.guard) throw new AemError(`AEM ${this.label} is read-only in this server.`);
    if (BODY_PATH_SERVLETS.has(path)) return;
    if (path === "/api/assets" || path.startsWith("/api/assets/")) return this.assertWritable("/content/dam" + path.slice("/api/assets".length));
    this.assertWritable(path);
  }

  private async csrfToken(): Promise<string | undefined> {
    if (this.csrf && Date.now() - this.csrf.fetchedAt < 4 * 60_000) return this.csrf.token;
    const res = await this.request("/libs/granite/csrf/token.json");
    if (!res.ok) return undefined; // CSRF filter may be disabled on some instances
    try {
      const { token } = (await res.json()) as { token?: string };
      if (token) this.csrf = { token, fetchedAt: Date.now() };
      return token;
    } catch {
      return undefined;
    }
  }

  private async post(path: string, body: BodyInit, contentType: string, method = "POST") {
    this.assertRequestWritable(path);
    const token = await this.csrfToken();
    const headers: Record<string, string> = { "Content-Type": contentType, Accept: "application/json" };
    if (token) headers["CSRF-Token"] = token;
    const res = await this.request(path, { method, body, headers });
    const text = await res.text();
    if (!res.ok) {
      throw new AemError(`${method} ${path} failed (HTTP ${res.status}): ${summarize(text)}`, res.status, text.slice(0, 1000));
    }
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      /* AEM often answers HTML */
    }
    return { status: res.status, json, text: json ? undefined : summarize(text) };
  }

  /** POST form fields in the given order. Sling creates nodes in the order their parameters arrive. */
  async postParams(path: string, pairs: [string, string][]) {
    const form = new URLSearchParams();
    form.append("_charset_", "utf-8");
    for (const [k, v] of pairs) form.append(k, v);
    return this.post(path, form.toString(), "application/x-www-form-urlencoded; charset=utf-8");
  }

  async postForm(path: string, fields: Record<string, FormValue>) {
    const pairs: [string, string][] = [];
    for (const [k, v] of Object.entries(fields)) {
      if (Array.isArray(v)) v.forEach((x) => pairs.push([k, x]));
      else pairs.push([k, String(v)]);
    }
    return this.postParams(path, pairs);
  }

  async postBinary(path: string, data: Uint8Array, contentType: string) {
    return this.post(path, data as unknown as BodyInit, contentType);
  }

  async putBinary(path: string, data: Uint8Array, contentType: string) {
    return this.post(path, data as unknown as BodyInit, contentType, "PUT");
  }

  async postJson(path: string, data: unknown) {
    return this.post(path, JSON.stringify(data), "application/json");
  }
}

/** Pull the human-readable message out of an AEM HTML status page. */
export function summarize(html: string): string {
  const msg = html.match(/<div id="?Message"?>([\s\S]*?)<\/div>/i)?.[1];
  const status = html.match(/<div id="?Status"?>([\s\S]*?)<\/div>/i)?.[1];
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  const parts = [status && `status ${status.trim()}`, msg?.trim(), !msg && title?.trim()].filter(Boolean);
  if (parts.length) return parts.join(": ");
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}
