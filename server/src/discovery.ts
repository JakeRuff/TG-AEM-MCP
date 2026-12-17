import { load } from "cheerio";
import type { Page } from "puppeteer-core";
import type { StyleGroup } from "./policy.js";
import { differences, normalize, type Target, type Actual } from "./quality.js";

type Detail = { groups: StyleGroup[]; htmlId?: string; ids: string[]; defaultClasses?: string; type: string };
const tokens = (value?: string) => value?.split(/\s+/).filter(Boolean) ?? [];
const selected = (detail: Detail, ids: string[]) => detail.groups.flatMap(g =>
  g.styles.filter(s => ids.includes(s.id)).flatMap(s => tokens(s.classes)));

// Restrict text hints to visible authoring fields. Never match against form values or configuration.
export function textHints(node: any) {
  const hints = new Set<string>();
  function walk(n: any) {
    if (!n || typeof n !== "object" || hints.size >= 6) return;
    for (const k of ["jcr:title","jcr:description","text"]) {
      if (typeof n[k] !== "string" || /\/form\//.test(n["sling:resourceType"])) continue;
      const s = load(n[k], null, false).root().text().replace(/\s+/g," ").trim();
      if (s.length >= 3) hints.add(s.slice(0,100));
    }
    for (const child of Object.values<any>(n)) if (child?.["sling:resourceType"]) walk(child);
  }
  walk(node);
  return [...hints];
}

// A hint scopes read-only measurement. It can never identify a write target.
export async function resolveElement(tab: Page, path: string, detail: Detail, selector?: string, node?: any) {
  const input = {
    path, htmlId: detail.htmlId, selector, hints: textHints(node), kind: detail.type.split("/").pop()!,
    classes: selected(detail, detail.ids), defaults: tokens(detail.defaultClasses)
  };
  return tab.evaluate(({path, htmlId, selector, hints, kind, classes, defaults}) => {
    // Object methods avoid esbuild name helpers outside the serialized browser callback.
    const {visible,chain} = {
      visible(el: Element) { return !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden"; },
      chain(el: Element) {
        const parts: string[] = [];
        for (let n: Element | null = el; n; n = n.parentElement) {
          if (n.id && document.querySelectorAll("#" + CSS.escape(n.id)).length === 1) {
            parts.unshift("#" + CSS.escape(n.id)); break;
          }
          parts.unshift(n.localName + ":nth-child(" + (n.parentElement ? Array.from(n.parentElement.children).indexOf(n) + 1 : 1) + ")");
        }
        return parts.join(" > ");
      }
    };
    const attrs = ["data-cq-resource-path","data-cq-path","data-resource-path","data-path"];
    const paths = document.querySelectorAll(attrs.map(k => "[" + k + '="' + CSS.escape(path) + '"]').join(","));
    const id = htmlId ? "#" + CSS.escape(htmlId) : "";
    let root = paths.length === 1 ? paths[0] : !paths.length && id && document.querySelectorAll(id).length === 1 ? document.querySelector(id) : null;
    let evidence = paths.length === 1 ? "repository path" : root ? "authored id" : "selector only";
    let candidates: Element[] = Array.from(paths);
    if (!root && !paths.length && !id) {
      const required = classes.length ? classes : defaults;
      const pool = Array.from(document.getElementsByClassName(kind)).filter(el =>
        visible(el) && !attrs.some(k => el.hasAttribute(k)) && required.every(c => el.classList.contains(c)));
      candidates = pool;
      if (!pool.length && required.length && hints.length)
        candidates = Array.from(document.getElementsByClassName(required.join(" "))).filter(el => visible(el) && !attrs.some(k=>el.hasAttribute(k)));
      const hits = candidates.filter(el => {
        const copy = el.textContent?.replace(/\s+/g," ").trim() ?? "";
        return hints.every(h=>copy.includes(h));
      });
      if (hits.length === 1 && (hints.length || required.length)) {
        root = hits[0];
        evidence = "inferred from unique component, policy and available text. Verify visually";
      }
      if (hits.length) candidates = hits;
    }
    // A child selector may occur once in just one of several similar wrappers.
    const matches = selector ? Array.from(document.querySelectorAll(selector)).filter(visible) : [];
    if (!root && !id && !paths.length && matches.length === 1) {
      const parents = candidates.filter(c=>c.contains(matches[0]));
      if (parents.length === 1) { root = parents[0]; evidence = "inferred from selector and component wrapper"; }
    }
    const scoped = root ? selector ? matches.filter(el => root!.contains(el)) : [root] : selector ? matches : candidates;
    if ((selector || root) && scoped.length === 1)
      return { wrapper: root ? chain(root) : undefined, selector: chain(scoped[0]), scoped: !!root, evidence };
    return { matches: scoped.length, candidates: scoped.slice(0,8).map(chain) };
  }, input);
}

export type Ancestor = {section:string;detail:Detail;node:any;path:string};
type Trial = { ids: string[]; label: string; classes: string[]; parent?:{section:string;remove:string[];ids:string[]} };
export function choices(detail: Detail) {
  const styles = detail.groups.flatMap(g => g.styles);
  if (detail.ids.some(id=>!styles.some(s=>s.id===id))) return [];
  const variants = new Map<string,Trial>();
  const add = (ids: string[], label: string) => {
    const key = JSON.stringify([...ids].sort());
    if (!variants.has(key)) variants.set(key,{ids,label,classes:selected(detail,ids)});
  };
  add(detail.ids, "Current");
  for (const id of detail.ids) add(detail.ids.filter(i=>i!==id), "Remove " + styles.find(s=>s.id===id)!.label);
  add([], "Policy defaults");
  for (const g of detail.groups) for (const s of g.styles) {
    if (detail.ids.includes(s.id)) continue;
    const keep = detail.ids.filter(id=>g.multiple || !g.styles.some(o=>o.id===id));
    add([...keep,s.id], g.label + " / " + s.label);
  }
  // Allow replacing a conflicting selection even across different groups.
  for (const g of detail.groups) for (const s of g.styles) {
    if (detail.ids.includes(s.id)) continue;
    for (const id of detail.ids) {
      const keep = detail.ids.filter(i=>i!==id && (g.multiple || !g.styles.some(o=>o.id===i)));
      add([...keep,s.id], g.label + " / " + s.label + " without " + styles.find(o=>o.id===id)!.label);
      if (variants.size > 500) return [...variants.values()];
    }
  }
  return [...variants.values()];
}

// Only try removing an already-selected ancestor style. Never generate a write from this result.
export function ancestorTrials(parent: Ancestor, candidates:Trial[]) {
  const {section,detail} = parent;
  const all = selected(detail,detail.ids);
  return detail.ids.slice(0,8).flatMap(id=>{
    const ids=detail.ids.filter(i=>i!==id);
    const keep = [...selected(detail,ids),...tokens(detail.defaultClasses)];
    const remove=all.filter(c=>!keep.includes(c));
    if (!remove.length) return [];
    return candidates.map(trial=>({...trial,parent:{section,remove,ids}}));
  });
}

export async function measureChoices(tab: Page, wrapper: string, selector: string, detail: Detail, trials: Trial[], word?: string, parentSelector?:string) {
  await tab.evaluate(async()=>{ await document.fonts.ready; });
  return tab.evaluate(({wrapper, selector, current, defaults, trials, word, parentSelector}) => {
    const root = document.querySelector(wrapper), node = document.querySelector(selector);
    if (!root || !node || !root.contains(node) || !current.every(c=>root.classList.contains(c))) return [];
    const original = root.getAttribute("class");
    const ancestor = parentSelector ? document.querySelector(parentSelector) : null;
    if (parentSelector && (!ancestor || ancestor===root || !ancestor.contains(root))) return [];
    const ancestorClasses = ancestor?.getAttribute("class");
    const fixed = defaults.filter(c=>root.classList.contains(c));
    const { px } = { px(s:string) { return parseFloat(s) || 0; } };
    const runs = word ? [node,...node.querySelectorAll("*")].filter(el=>Array.from(el.childNodes)
      .some(n=>n.nodeType===3 && n.textContent?.replace(/\s+/g," ").includes(word))) : [node];
    if (runs.length !== 1) return [];
    const target = runs[0];
    try {
      return trials.map(({classes:list,remove},index) => {
        if (ancestor && ancestorClasses) ancestor.setAttribute("class",ancestorClasses);
        if (remove?.length) {
          if (!ancestor || !remove.every(c=>ancestor.classList.contains(c))) return null;
          ancestor.classList.remove(...remove);
        }
        if (index) {
          root.setAttribute("class",original ?? "");
          root.classList.remove(...current);
          root.classList.add(...fixed,...list);
        }
        const s = getComputedStyle(target), b = target.getBoundingClientRect();
        if (!target.getClientRects().length || s.visibility === "hidden") return null;
        // Core Containers put layout properties on their direct inner element.
        const inner = target===root ? root.querySelector(":scope > .cmp-container") ?? target : target;
        const box = inner.getBoundingClientRect(), css = getComputedStyle(inner);
        const left = box.left + px(css.borderLeftWidth) + px(css.paddingLeft);
        const right = box.right - px(css.borderRightWidth) - px(css.paddingRight);
        return { width:b.width,height:b.height,x:b.x+scrollX,y:b.y+scrollY,
          contentWidth:right-left, insetLeft:left, insetRight:innerWidth-right,
          paddingLeft:left-b.left,paddingRight:b.right-right,paddingTop:box.top-b.top+px(css.paddingTop),
          paddingBottom:b.bottom-box.bottom+px(css.paddingBottom),textAlign:s.textAlign,
          fontSize:px(s.fontSize),lineHeight:parseFloat(s.lineHeight),fontWeight:Number(s.fontWeight),color:s.color,
          fontStyle:s.fontStyle,fontFamily:s.fontFamily.split(",")[0].replace(/["']/g,"").trim(),background:s.backgroundColor,
          gap:parseFloat(css.columnGap),rowGap:parseFloat(css.rowGap), overflow:document.documentElement.scrollWidth>innerWidth+1 ? 1 : 0 };
      });
    } finally {
      if (ancestor && ancestorClasses) ancestor.setAttribute("class",ancestorClasses);
      if (original===null) root.removeAttribute("class"); else root.setAttribute("class",original);
    }
  },{wrapper,selector,current:selected(detail,detail.ids),defaults:tokens(detail.defaultClasses),trials:trials.map(t=>({classes:t.classes,remove:t.parent?.remove})),word,parentSelector});
}

export function rank(trials: Trial[], views: {width:number; expected:Target; values:(Actual|null)[]}[], truncated:boolean) {
  if (!views.length || views.some(v=>!v.values[0])) return {unavailable:"Verify the component wrapper, active classes and unique text run at every width."};
  const rows = trials.flatMap(({ids,label,parent},i)=>{
    if (views.some(v=>!v.values[i])) return [];
    const measurements = views.map(v=>{
      const value = normalize(v.values[i]!);
      const remaining = differences(value,v.expected);
      const fields = new Set(["contentWidth","insetLeft","insetRight","overflow",...Object.keys(v.expected)]);
      const actual = Object.fromEntries(Object.entries(value).filter(([k])=>fields.has(k)));
      return {width:v.width,actual,remaining};
    });
    const remaining = measurements.flatMap(m=>m.remaining);
    return [{ids,label,measurements,remaining,ancestor:parent && {section:parent.section,ids:parent.ids,
      warning:"Changing an ancestor affects other content. Check siblings and authorization before considering this alternative."},distance:remaining.reduce((n,d)=>n+d.distance,0)}];
  });
  const [current,...alternatives]=rows;
  const closer = alternatives.filter(r=>r.distance<current.distance && r.measurements.every((m,i)=>
    (!m.actual.overflow || current.measurements[i].actual.overflow) &&
    (Object.keys(views[i].expected).length || (Number(m.actual.contentWidth)>0 &&
      !(Number(current.measurements[i].actual.insetLeft)>0 && Number(m.actual.insetLeft)<=0))) &&
    m.remaining.reduce((n,d)=>n+d.distance,0) <= current.measurements[i].remaining.reduce((n,d)=>n+d.distance,0))).sort((a,b)=>a.distance-b.distance).slice(0,4);
  return {previewOnly:true, before:current.remaining, current:current.measurements, tested:trials.length-1,
    unmeasurable:trials.length-rows.length,truncated,closer};
}

// If an otherwise exact desktop match fails another width, check for inherited constraints.
export async function compareAncestors(
  trials: Trial[], views: {width:number; expected:Target; values:(Actual|null)[]; tab:Page; wrapper?:string; selector:string}[],
  detail: Detail, parents: () => Promise<Ancestor[]>, truncated:boolean
) {
  const baseline=rank(trials,views,truncated);
  if (!baseline.closer || baseline.closer.some(c=>!c.remaining.length) || !baseline.before?.length || views.length<2 ||
      !views[0].expected.contentWidth || views.some(v=>!v.wrapper)) return baseline;
  const shortlist=trials.filter((_,i)=>views[0].values[i] && !differences(normalize(views[0].values[i]!),views[0].expected).length).slice(0,10);
  if (!shortlist.length) return baseline;
  for (const parent of await parents()) {
    const more=ancestorTrials(parent,shortlist);
    if (!more.length) continue;
    const results=[];
    for (const view of views) {
      const match=await resolveElement(view.tab,parent.path,parent.detail,undefined,parent.node);
      if (!match.wrapper) break;
      const values=await measureChoices(view.tab,view.wrapper!,view.selector,detail,[trials[0],...more],undefined,match.wrapper);
      if (!values.length) break;
      results.push({...view,values:[...view.values,...values.slice(1)]});
    }
    if (results.length!==views.length) continue;
    const ranked=rank([...trials,...more],results,truncated);
    if (ranked.closer?.[0]?.ancestor && !ranked.closer[0].remaining.length) return ranked;
  }
  return baseline;
}
