import { load } from "cheerio";

const clean = (s:string) => s.replace(/\s+/g," ").trim();
function plain(value: unknown) {
  if (typeof value !== "string") return "";
  const fragment = load(value,null,false);
  fragment("br").replaceWith(" ");
  fragment("p,li").append(" ");
  return clean(fragment.root().text());
}
function destination(url:string) {
  // Compare AEM internal links without the author-mode suffix. Keep query and fragment differences.
  if (!url.startsWith("/content/")) return url;
  const parts = new URL(url,"https://example.invalid");
  parts.searchParams.delete("wcmmode");
  return parts.pathname.replace(/\.html$/,"") + parts.search + parts.hash;
}

// Compare complete tuples within the same rendered component. Counts alone cannot detect
// a replaced title, or a description accidentally attached to the next component.
export function verifyAuthored(content:any, html:string) {
  const $ = load(html);
  $("script,style,template,noscript,[hidden]").remove();
  $("br").replaceWith(" ");
  $("p,li").append(" ");
  const components = ["title","text","button","teaser"];
  const candidates = new Map(components.map(type=>[type,$(".cmp-"+type).toArray().map(el=>{
        const root=$(el);
        const actual: Record<string,string> = {};
        const copy = (selector:string)=>clean(root.find(selector).first().text());
        if (type==="text") {
          actual.text=clean(root.text());
          root.find("a[href]").each((i,a)=>{ actual["href"+i]=destination($(a).attr("href")??""); });
        }
        if (type==="title") actual.title=copy(".cmp-title__text");
        if (type==="button") {
          actual.title=copy(".cmp-button__text") || clean(root.text());
          actual.href=destination(root.attr("href")??"");
        }
        if (type==="teaser") {
          actual.title=copy(".cmp-teaser__title");
          actual.description=copy(".cmp-teaser__description");
          root.find(".cmp-teaser__action-link").each((i,a)=>{
            actual["action"+i]=clean($(a).text());
            actual["href"+i]=destination($(a).attr("href")??"");
          });
        }
        return {actual,root};
      })] as const));
  const errors:string[] = [];
  let fields = 0, checked = 0, skipped = 0;
  function walk(parent:any,prefix:string) {
    for (const [key,node] of Object.entries<any>(parent)) {
      if (!node || typeof node!=="object" || Array.isArray(node)) continue;
      const path = prefix ? prefix+"/"+key : key;
      const rt = node["sling:resourceType"];
      if (typeof rt !== "string") { walk(node,path); continue; }
      const type = rt.split("/").pop()!;
      if (/\/form\//.test(rt) && type!=="container") continue;
      walk(node,path);
      const pool = candidates.get(type);
      if (!pool) continue;
      const expected: Record<string,string> = {};
      const inherited = (key:string) => String(node[key])==="true";
      if (type==="text") {
        expected.text=plain(node.text);
        if (typeof node.text==="string") {
          const copy=load(node.text,null,false);
          copy("a[href]").each((i,a)=>{ expected["href"+i]=destination(copy(a).attr("href")??""); });
        }
      }
      else if (!inherited("titleFromPage") && !inherited("titleValueFromDAM"))
        expected.title=plain(node["jcr:title"]);
      if (type==="teaser") {
        if (!inherited("descriptionFromPage")) expected.description=plain(node["jcr:description"]);
        const actions = Object.values<any>(node.actions ?? {}).filter(v=>typeof v==="object" && v);
        actions.forEach((action,i)=>{
          expected["action"+i]=plain(action.text);
          if (typeof action.link==="string") expected["href"+i]=destination(action.link);
        });
      }
      if (type==="button" && typeof node.linkURL==="string") expected.href=destination(node.linkURL);
      const keys=Object.keys(expected).filter(k=>expected[k]);
      if (!keys.length) { skipped++; continue; }
      checked++;
      fields+=keys.length;
      const choices = pool.flatMap(({actual,root},index)=>{
        if (node.id && root.attr("id")!==node.id && !root.parents().toArray().some(p=>$(p).attr("id")===node.id)) return [];
        const different=keys.filter(k=>expected[k]!==actual[k]);
        return [{index,different}];
      });
      const best=choices.sort((a,b)=>a.different.length-b.different.length)[0];
      if (!best || best.different.length) errors.push(path+": check rendered "+(best?.different ?? keys).join(", "));
      else pool.splice(best.index,1);
    }
  }
  walk(content,"");
  return {checked,fields,skipped,mismatches:errors.length,issues:errors.slice(0,20),
    status:errors.length ? "needs revision" : checked ? "matched" : "unverified"};
}
