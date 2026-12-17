import { createHash } from "node:crypto";
import { z } from "zod";
import { AemClient, AemError } from "./aem.js";
import { Builder, digest } from "./build.js";
import { nodeName } from "./jcr.js";

// Public migration pages and assets never inherit author headers or browser cookies.
export async function download(input: string, maxBytes: number) {
  const url = new URL(input);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password)
    throw new AemError("Use a public HTTPS URL or a local test URL without credentials.");
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!res.ok || !res.body) throw new AemError("Download failed, HTTP " + res.status);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new AemError("Download exceeds size limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const types: Record<string,string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", mp4: "video/mp4"
};
export const assets = z.array(z.strictObject({
  fileName: z.string().min(1).optional(), sourceUrl: z.string().url().optional(),
  base64: z.string().base64().optional(), title: z.string().optional()
})).min(1).max(50);

export async function prepareUploads(client: AemClient, builder: Builder, task: string,
  folder: string, items: z.infer<typeof assets>, overwrite: boolean) {
  if (!/^\/content\/dam\/[\w./-]+$/.test(folder) || folder.split("/").slice(1).some(s => !s || s === ".." || s === "."))
    throw new AemError("Use a DAM folder under /content/dam.");
  client.assertWritable(folder);
  const state = async (path: string) => {
    try { return digest(await client.getJson(path, 2)); }
    catch (e) { if (e instanceof AemError && e.status === 404) return null; throw e; }
  };
  const files: { damPath: string; before: string | null; data: Buffer; contentType: string; title?: string; sha256: string }[] = [];
  const paths = new Set<string>();
  let remaining = 16_000_000;
  for (const item of items) {
    if (!!item.sourceUrl === !!item.base64) throw new AemError("Supply either sourceUrl or base64.");
    if (!item.fileName && !item.sourceUrl) throw new AemError("Provide a fileName for base64 data.");
    const name = item.fileName ?? decodeURIComponent(new URL(item.sourceUrl!).pathname.split("/").pop()!);
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    if (!name.includes(".") || !Object.hasOwn(types, ext)) throw new AemError("Expected a supported asset extension.");
    const damPath = folder + "/" + nodeName(name.slice(0, name.lastIndexOf("."))) + "." + ext;
    if (paths.has(damPath)) throw new AemError("Duplicate destination " + damPath);
    paths.add(damPath);
    const before = await state(damPath);
    if (before && !overwrite) throw new AemError("Existing asset requires overwrite approval: " + damPath);
    const data = item.base64 ? Buffer.from(item.base64, "base64") : await download(item.sourceUrl!, remaining);
    remaining -= data.length;
    if (!data.length || remaining < 0) throw new AemError("Provide up to 16 MB of non-empty files or split the upload.");
    files.push({ damPath, before, data, contentType: types[ext], title: item.title,
      sha256: createHash("sha256").update(data).digest("hex") });
  }
  const results = files.map(f => ({ wouldUpload: f.damPath, title: f.title, replace: !!f.before, bytes: f.data.length, sha256: f.sha256 }));
  return { results, apply: async () => {
    for (const file of files) if (await state(file.damPath) !== file.before) throw new AemError("Asset changed since preview.");
    const receipt = builder.newReceipt("upload", task, folder);
    receipt.nodes = results.map(item => ({ path: item.wouldUpload, intended: item, status: "unknown" }));
    receipt.error = "Upload pending or interrupted. Check each destination.";
    const path = builder.saveReceipt(receipt);
    const uploaded = [];
    try {
      let current = "/content/dam";
      for (const part of folder.split("/").slice(3)) {
        current += "/" + part;
        if (!(await client.exists(current))) await client.postJson("/api/assets" + current.slice(12), { class: "assetFolder", properties: { title: part } });
      }
      for (const [i, file] of files.entries()) {
        const { damPath, data, contentType, title } = file;
        const url = "/api/assets" + damPath.slice(12);
        if (file.before) await client.putBinary(url, data, contentType);
        else await client.postBinary(url, data, contentType);
        if (title) await client.postForm(damPath + "/jcr:content/metadata", { "dc:title": title });
        if (!(await client.exists(damPath))) throw Error("Asset not found after upload: " + damPath);
        receipt.nodes[i].status = "created";
        uploaded.push({ damPath, bytes: data.length, replaced: !!file.before });
        builder.saveReceipt(receipt);
      }
      receipt.readback.ok = true;
      delete receipt.error;
    } catch (e) { receipt.error = String(e); }
    builder.saveReceipt(receipt);
    return { results: uploaded, error: receipt.error, readback: receipt.readback, receipt: { id: receipt.id, task, file: path } };
  }};
}
