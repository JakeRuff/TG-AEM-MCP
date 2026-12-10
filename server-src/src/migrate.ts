import { AemClient } from "./aem.js";
import { trimJcr } from "./jcr.js";

export interface MappedComponent {
  path: string; // relative to jcr:content
  resourceType: string;
  props: Record<string, unknown>;
  form?: boolean;
  fragment?: { path: string; components: MappedComponent[] } | { path: string; error: string };
}

const SKIP = /^(jcr:primaryType|sling:resourceType|cq:responsive|textIsRich)$/;

/**
 * Compact map of an existing page: every component with its authored properties, form
 * configuration kept in full, and Experience Fragments expanded one level.
 */
export async function mapPage(aem: AemClient, page: string, expandFragments = true) {
  const p = page.replace(/\.html$/, "").replace(/\/jcr:content.*$/, "");
  const jc = trimJcr(await aem.getJson(`${p}/jcr:content`, "infinity"));
  const pageProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(jc)) if (!(v && typeof v === "object" && !Array.isArray(v))) pageProps[k] = v;
  const components = await walk(aem, jc, "", expandFragments, 0);
  return {
    page: p,
    template: jc["cq:template"],
    pageProperties: pageProps,
    components,
    forms: components.filter((c) => c.form).map((c) => c.path),
    fragments: collectFragments(components),
  };
}

async function walk(aem: AemClient, node: any, rel: string, expand: boolean, depth: number): Promise<MappedComponent[]> {
  const out: MappedComponent[] = [];
  for (const [k, v] of Object.entries<any>(node)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const path = rel ? `${rel}/${k}` : k;
    const rt: string | undefined = v["sling:resourceType"];
    if (rt) {
      const isForm = /form/i.test(rt);
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries<any>(v)) {
        if (SKIP.test(pk)) continue;
        if (pv && typeof pv === "object" && !Array.isArray(pv)) {
          // inline multifield items etc. (children without a resource type)
          if (!pv["sling:resourceType"]) props[pk] = trimJcr(pv);
          continue;
        }
        props[pk] = typeof pv === "string" && pv.length > 1500 && !isForm ? pv.slice(0, 1500) + "…" : pv;
      }
      const mc: MappedComponent = { path, resourceType: rt, props };
      if (isForm) mc.form = true;
      const xf: string | undefined = v.fragmentVariationPath ?? v.fragmentPath;
      if (xf && expand && depth === 0) {
        try {
          const xjc = trimJcr(await aem.getJson(`${xf.replace(/\.html$/, "")}/jcr:content`, "infinity"));
          mc.fragment = { path: xf, components: await walk(aem, xjc, "", false, depth + 1) };
        } catch (e: any) {
          mc.fragment = { path: xf, error: e.message };
        }
      }
      out.push(mc);
    }
    out.push(...(await walk(aem, v, path, expand, depth)));
  }
  return out;
}

function collectFragments(cs: MappedComponent[]): string[] {
  return cs.filter((c) => c.fragment).map((c) => c.fragment!.path);
}
