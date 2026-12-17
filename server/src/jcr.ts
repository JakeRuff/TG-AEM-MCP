/** Helpers for JCR JSON trees. */

const NOISE = new Set([
  "jcr:created",
  "jcr:createdBy",
  "jcr:lastModified",
  "jcr:lastModifiedBy",
  "cq:lastModified",
  "cq:lastModifiedBy",
  "jcr:uuid",
  "jcr:baseVersion",
  "jcr:predecessors",
  "jcr:versionHistory",
  "jcr:isCheckedOut",
  "cq:lastReplicated",
  "cq:lastReplicatedBy",
  "cq:lastReplicationAction",
  "cq:lastRolledout",
  "cq:lastRolledoutBy",
]);

export function trimJcr(node: any): any {
  if (Array.isArray(node)) return node.map(trimJcr);
  if (!node || typeof node !== "object") return node;
  const out: any = {};
  for (const [k, v] of Object.entries(node)) {
    if (NOISE.has(k)) continue;
    if (k.startsWith(":")) continue; // Sling-generated keys
    out[k] = trimJcr(v);
  }
  return out;
}

/** All sling:resourceType values in a content tree. */
export function resourceTypes(node: any, acc = new Set<string>()): Set<string> {
  if (node && typeof node === "object") {
    const rt = node["sling:resourceType"];
    if (typeof rt === "string") acc.add(rt);
    for (const v of Object.values(node)) if (v && typeof v === "object") resourceTypes(v, acc);
  }
  return acc;
}

/** JCR-safe node name, like AEM's own label generation. */
export function nodeName(s: string): string {
  if (/^[a-z]+:[a-zA-Z]+$/.test(s)) return s; // keep namespaced names like jcr:content
  return (
    s
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "item"
  );
}
