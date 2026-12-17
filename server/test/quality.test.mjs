import test from "node:test";
import assert from "node:assert/strict";
import { parseRoots } from "../dist/config.js";
import { PolicyResolver } from "../dist/policy.js";
import { inspectTree, teaserCandidate } from "../dist/quality.js";

test("reject malformed scope entries without repairing or widening them", () => {
  const warnings = [];
  assert.deepEqual(parseRoots("paths", "/content/site/,typo/content/site,/conf/site,/a/../b,/,/root//", warnings),
    ["/content/site", "/conf/site"]);
  assert.equal(warnings.length, 4);
  assert.match(warnings[0], /entry 2/);
});

test("legacy formatted choices retain literal parentheses, precedence and ambiguity", () => {
  const groups = [{ label: "Scale", multiple: false, styles: [
    { id: "a", label: "Wide (50%)", classes: "half large" },
    { id: "b", label: "Wide (50%) (half large)", classes: "other" },
  ] }];
  const resolve = label => PolicyResolver.prototype.resolveStyles(groups, [label]);
  assert.deepEqual(resolve("Scale / Wide (50%) (half large)").ids, ["b"]);
  groups[0].styles.pop();
  assert.deepEqual(resolve("Scale / Wide (50%) (half large)").ids, ["a"]);
  groups.push({ ...groups[0], label: "Layout" });
  assert.match(resolve("Wide (50%) (half large)").errors[0], /ambiguous/);
});

test("compiled content review distinguishes standalone fields, forms and actionable cards", () => {
  const inspect = tree => {
    const errors = [], warnings = [];
    inspectTree(tree, "root", false, errors, warnings);
    return { errors, warnings };
  };
  const node = (type, properties = {}) => ({ "sling:resourceType": "example/" + type, ...properties });
  const field = node("form/text", { type: "password" });
  assert.match(inspect(node("container", { field })).errors[0], /outside a form/);
  assert.deepEqual(inspect(node("form/container", { field })).errors, []);
  const card = node("container", { visual: node("image"), name: node("title", { "jcr:title": "TODO" }), action: node("button") });
  const { warnings } = inspect(card);
  for (const pattern of [/placeholder/, /destination/]) assert.match(warnings.join(" "), pattern);
  const allowed = ["example/container", "example/teaser"];
  assert.equal(teaserCandidate(card, allowed), "example/teaser");
  card.visual = node("text");
  assert.equal(teaserCandidate(card, allowed), "example/teaser");
  assert.equal(teaserCandidate(card, ["example/container"]), undefined);
  assert.equal(teaserCandidate(card, null), undefined);
  assert.equal(teaserCandidate({ ...card, action: node("image") }, allowed), undefined);
  card.action.linkURL = "/content/go";
  assert.doesNotMatch(inspect(card).warnings.join(" "), /destination/);
});

test("markup checks content and actual destinations independently of successful HTTP", async () => {
  const { markupChecks, verifyMarkup } = await import("../dist/markup.js");
  const html = '<a href="/help">Get  <em>help</em></a>';
  const checks = markupChecks.parse([{ selector: "a", href: "/help", text: "Get help" }]);
  assert.deepEqual(verifyMarkup(html, checks), []);
  assert.equal(verifyMarkup("<a>Elsewhere</a>", checks).length, 2);
});

test("served copy stays grouped by component, including repeated labels, missing fields and destinations", async () => {
  const {verifyAuthored} = await import("../dist/parity.js");
  const row = (title, description) => ({
    "sling:resourceType": "brand/components/teaser", "jcr:title":title, "jcr:description":description,
    actions:{item0:{text:"Explore",link:"/content/site/go"}}
  });
  const content = {first:row("Red","<p>One</p>"), second:row("Blue","Two")};
  const html = (title,description) => `<section class="cmp-teaser">
    <h2 class="cmp-teaser__title">${title}</h2>
    <p class="cmp-teaser__description">${description}</p>
    <a class="cmp-teaser__action-link" href="/content/site/go.html?wcmmode=disabled">Explore</a></section>`;
  const ok = html("Red","One")+html("Blue","Two");
  assert.equal(verifyAuthored(content,ok).fields,8);
  assert.equal(verifyAuthored(content,ok).status,"matched");
  const wrong = verifyAuthored(content,html("Explore","")+html("Blue","Two"));
  assert.equal(wrong.mismatches,1);
  assert.match(wrong.issues[0],/first.*title.*description/);
  assert.equal(verifyAuthored(content,html("Red","Two")+html("Blue","One")).mismatches,2);
  assert.match(verifyAuthored(content,ok.replace("/go.","/other.")).issues[0],/href/);
  assert.equal(verifyAuthored({a:content.first,b:content.first},html("Red","One")).mismatches,1);
  assert.equal(verifyAuthored({title:{"sling:resourceType":"brand/title","jcr:title":"Title",titleFromPage:true}},"").status,"unverified");
});

test("asset intents stay bounded, deduplicate queries and paths, and report incomplete searches", async () => {
  const {findCandidates}=await import("../dist/assets.js");
  const calls=[];
  const content={async assets(root,term){
    calls.push(term);
    if(term==="absent") throw Error("unavailable");
    return [{path:root+"/other.svg"},{path:root+"/wheel.svg",title:"Bicycle"},{path:root+"-other/private.svg"}];
  }};
  const r=await findCandidates(content,"/content/dam/brand",[
    {intent:"bike",terms:["wheel","bicycle"]},{intent:"transport",terms:["Wheel","absent"]}]);
  assert.equal(r.results[0].uniqueHits,2);
  assert.equal(r.results[0].candidates[0].score,8);
  assert.deepEqual(calls,["wheel","bicycle","absent"]);
  assert.deepEqual(r.failed,["absent"]);
  await assert.rejects(findCandidates(content,"/content/site",[]),/DAM path/);
});

test("evidence counts receipts once, scopes pages, preserves targets and does not invent captures", async () => {
  const {EvidenceBook}=await import("../dist/evidence.js");
  const book=new EvidenceBook();
  const page="/content/site/en";
  assert.deepEqual(book.coverage(page,[1024]).widths,[1024]);
  book.page(page).design=[{width:1100,selector:"h1",expected:{fontWeight:700}}];
  const save={task:"one",id:"test-1"};
  book.saved(page,save);
  book.saved(page+".html",save);
  assert.equal(book.summary(page).verifiedSaves,1);
  assert.equal(book.summary(page+"2").verifiedSaves,0);
  assert.deepEqual(book.coverage(page,[1440]).widths,[1440,768,390,320,1100]);
  assert.equal(book.coverage(page).design.length,1);
});

test("a destructive or shared change never receives the named-page shortcut", async () => {
  const {Previews}=await import("../dist/previews.js");
  for (const [op,path] of [["publish","/content/b"],["remove","/content/b"],["change","/content/experience-fragments/b"]])
    assert.match(new Previews().offer(op,{},async()=>{},path).next,/After approval/);
});
