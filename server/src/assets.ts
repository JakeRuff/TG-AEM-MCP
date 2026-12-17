import {z} from "zod";
import type {Content} from "./content.js";

const term=z.string().trim().min(1).max(100);
export const intents=z.array(z.strictObject({intent:term, terms:z.array(term).min(1).max(6)})).min(1).max(16);
const words=(s:string)=>s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
type Match = {path:string;title?:unknown;format?:unknown};

// Query individual visual concepts inside the supplied DAM root. A capped result can
// support a shortlist, never a conclusion that the design asset does not exist.
export async function findCandidates(content:Content,root:string,requests:z.infer<typeof intents>,mime?:string,limit=4) {
  if (root!=="/content/dam" && !root.startsWith("/content/dam/")) throw Error("Use a DAM path for intent search.");
  const cache=new Map<string,Match[]>();
  const queries=[...new Set(requests.flatMap(r=>r.terms.map(t=>t.toLowerCase())))];
  if (queries.length>40) throw Error("Use at most 40 distinct search terms per call.");
  const failed:string[]=[];
  for (let i=0;i<queries.length;i+=3)
    await Promise.all(queries.slice(i,i+3).map(async q=>{
      try {
        const rows=await content.assets(root,q,mime,80);
        cache.set(q,rows.filter((r:Match)=>typeof r.path==="string" && r.path.startsWith(root+"/")));
      } catch { failed.push(q); }
    }));
  const results=requests.map(({intent,terms})=>{
    const unique=new Map<string,Match>();
    for (const t of terms) for (const row of cache.get(t.toLowerCase())??[]) unique.set(row.path,row);
    const candidates=[...unique.values()].map(r=>{
      const file=r.path.split("/").at(-1) ?? "";
      const tokens=new Set(words(file+" "+String(r.title??"")));
      const matched=terms.filter(t=>words(t).length && words(t).every(w=>tokens.has(w)));
      const score=matched.length*4+words(intent).filter(w=>tokens.has(w)).length;
      return {...r,matched,score};
    }).sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));
    return {intent,searched:terms,uniqueHits:unique.size,candidates:candidates.slice(0,Math.min(limit,10))};
  });
  return {root,results,failed,capped:queries.filter(q=>cache.get(q)?.length===80),
    next:"Ranked by filename and metadata. Inspect the actual artwork before use. A shortlist cannot prove absence."};
}
