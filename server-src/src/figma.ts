import { connectionError } from "./aem.js";
/** Figma REST API helpers + a compact node simplifier so agents get structure, not noise. */

const API = "https://api.figma.com/v1";

export function parseFigmaUrl(input: string): { fileKey: string; nodeId?: string } {
  if (!/^https?:/.test(input)) return { fileKey: input };
  const u = new URL(input);
  const parts = u.pathname.split("/").filter(Boolean); // [design|file, key, name] or [design, key, branch, branchKey, name]
  let fileKey = parts[1];
  const bi = parts.indexOf("branch");
  if (bi >= 0 && parts[bi + 1]) fileKey = parts[bi + 1];
  const node = u.searchParams.get("node-id");
  return { fileKey, nodeId: node ? node.replace(/-/g, ":") : undefined };
}

export class FigmaClient {
  constructor(private token?: string) {}

  private async get(path: string): Promise<any> {
    if (!this.token) throw new Error("FIGMA_TOKEN is not set; add a Figma personal access token to the server's env.");
    let res: Response;
    try {
      res = await fetch(API + path, { headers: { "X-Figma-Token": this.token } });
    } catch (e: any) {
      throw new Error(`Cannot reach the Figma API: ${connectionError(e)}`);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`Figma API ${path} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
    return JSON.parse(text);
  }

  async nodes(fileKey: string, ids: string[], depth?: number) {
    const q = new URLSearchParams({ ids: ids.join(",") });
    if (depth) q.set("depth", String(depth));
    return this.get(`/files/${fileKey}/nodes?${q}`);
  }

  async file(fileKey: string, depth = 2) {
    return this.get(`/files/${fileKey}?depth=${depth}`);
  }

  async imageUrls(fileKey: string, ids: string[], format: "png" | "jpg" | "svg" = "png", scale = 2) {
    const q = new URLSearchParams({ ids: ids.join(","), format, scale: String(scale) });
    const r = await this.get(`/images/${fileKey}?${q}`);
    return r.images as Record<string, string | null>;
  }

  async imageFills(fileKey: string) {
    const r = await this.get(`/files/${fileKey}/images`);
    return (r.meta?.images ?? {}) as Record<string, string>;
  }

  async download(url: string): Promise<{ data: Uint8Array; contentType: string }> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}) for ${url}`);
    return { data: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }
}

const hex = (c: any) =>
  c ? "#" + [c.r, c.g, c.b].map((v: number) => Math.round(v * 255).toString(16).padStart(2, "0")).join("") + (c.a !== undefined && c.a < 1 ? Math.round(c.a * 255).toString(16).padStart(2, "0") : "") : undefined;

export interface SimpleNode {
  id: string;
  name: string;
  type: string;
  component?: string;
  text?: string;
  textStyle?: Record<string, unknown>;
  box?: { w: number; h: number; x?: number; y?: number };
  sizing?: { horizontal?: string; vertical?: string; positioning?: string };
  imageScaleMode?: string;
  layout?: Record<string, unknown>;
  fill?: string;
  stroke?: { color?: string; weight?: number };
  radius?: number | number[];
  opacity?: number;
  imageRef?: string;
  link?: string;
  variant?: Record<string, unknown>;
  children?: SimpleNode[];
  truncated?: number;
}

/** Reduce a Figma node tree to what matters for building a page. */
export function simplify(node: any, components: Record<string, any> = {}, depth = 0, maxDepth = 8, parentBox?: { x: number; y: number }): SimpleNode | null {
  if (!node || node.visible === false) return null;
  const out: SimpleNode = { id: node.id, name: node.name, type: node.type };
  if (node.type === "INSTANCE" && node.componentId) {
    out.component = components[node.componentId]?.name ?? node.componentId;
    if (node.componentProperties) {
      out.variant = Object.fromEntries(Object.entries<any>(node.componentProperties).map(([k, v]) => [k.replace(/#.*$/, ""), v.value]));
    }
  }
  if (node.characters) out.text = node.characters;
  if (node.type === "TEXT" && node.style) {
    const s = node.style;
    out.textStyle = {
      font: s.fontFamily,
      size: s.fontSize,
      weight: s.fontWeight,
      lineHeight: s.lineHeightPx ? Math.round(s.lineHeightPx * 100) / 100 : undefined,
      letterSpacing: s.letterSpacing || undefined,
      case: s.textCase,
      align: s.textAlignHorizontal,
    };
  }
  const bb = node.absoluteBoundingBox;
  if (bb) {
    out.box = { w: Math.round(bb.width), h: Math.round(bb.height) };
    if (parentBox) {
      out.box.x = Math.round(bb.x - parentBox.x);
      out.box.y = Math.round(bb.y - parentBox.y);
    }
  }
  if (node.layoutSizingHorizontal || node.layoutSizingVertical || node.layoutPositioning) {
    out.sizing = {
      horizontal: node.layoutSizingHorizontal,
      vertical: node.layoutSizingVertical,
      positioning: node.layoutPositioning,
    };
  }
  if (node.layoutMode && node.layoutMode !== "NONE") {
    out.layout = {
      mode: node.layoutMode,
      gap: node.itemSpacing,
      primaryAlign: node.primaryAxisAlignItems,
      counterAlign: node.counterAxisAlignItems,
      crossAxisGap: node.counterAxisSpacing,
      padding: [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft].map((v) => v ?? 0),
      wrap: node.layoutWrap === "WRAP" || undefined,
    };
  }
  for (const f of node.fills ?? []) {
    if (f.visible === false) continue;
    if (f.type === "SOLID" && !out.fill) out.fill = hex({ ...f.color, a: f.opacity ?? f.color?.a });
    if (f.type === "IMAGE" && f.imageRef) {
      out.imageRef = f.imageRef;
      out.imageScaleMode = f.scaleMode;
    }
  }
  const stroke = (node.strokes ?? []).find((x: any) => x.visible !== false && x.type === "SOLID");
  if (stroke) out.stroke = { color: hex({ ...stroke.color, a: stroke.opacity ?? stroke.color?.a }), weight: node.strokeWeight };
  if (node.rectangleCornerRadii) out.radius = node.rectangleCornerRadii;
  else if (node.cornerRadius) out.radius = node.cornerRadius;
  if (node.opacity !== undefined && node.opacity < 1) out.opacity = node.opacity;
  if (node.hyperlink?.url) out.link = node.hyperlink.url;

  if (node.children?.length) {
    if (depth >= maxDepth) out.truncated = node.children.length;
    else {
      const kids = node.children.map((c: any) => simplify(c, components, depth + 1, maxDepth, bb)).filter(Boolean) as SimpleNode[];
      if (kids.length) out.children = kids;
    }
  }
  return out;
}
