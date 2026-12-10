// The real WKND site (templates, policies, Core Component dialogs, two article pages) plus a few
// additions that exercise cases the sample content does not have.
import { fileURLToPath } from "node:url";
import { wkndRepo } from "./fixtures.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const T = "nt:unstructured";

export const PAGE = "/content/wknd/us/en/magazine/western-australia";
export const MAIN = `${PAGE}/jcr:content/root/container/container`;
export const BIG_PAGE = "/content/wknd/us/en/big";
export const ASSET = "/content/dam/wknd-shared/x.jpg";
/** A page on the landing template, which (unlike the article template) maps policies for nested containers, tabs and accordions. */
export const LANDING = "/content/wknd/us/en/landing";

export function wkndSite({ core = here("./fixtures/aem-core-wcm-components"), wknd = here("./fixtures/aem-guides-wknd") } = {}) {
  const repo = wkndRepo({ core, wknd });

  repo.content.dam = { "jcr:primaryType": "sling:Folder", "wknd-shared": { "jcr:primaryType": "sling:Folder", "x.jpg": { "jcr:primaryType": "dam:Asset", "jcr:content": { "jcr:primaryType": "dam:AssetContent", metadata: { "jcr:primaryType": T, "dc:format": "image/jpeg", "tiff:ImageWidth": 1600, "tiff:ImageLength": 900 } } } } };

  // A large page: 150 teasers, each with a two-row actions multifield. More than 600 nodes below
  // jcr:content, so Sling refuses to serve it in one deep read.
  const big = { "jcr:primaryType": T, "sling:resourceType": "wknd/components/container", layout: "responsiveGrid" };
  for (let i = 0; i < 150; i++) {
    big[`teaser_${i}`] = { "jcr:primaryType": T, "sling:resourceType": "wknd/components/teaser", "jcr:title": `Teaser ${i}`, actionsEnabled: "true", actions: { "jcr:primaryType": T, item0: { "jcr:primaryType": T, link: "/content/wknd/us/en", text: "One" }, item1: { "jcr:primaryType": T, link: "/content/wknd/us/en", text: "Two" } } };
  }
  repo.content.wknd.us.en.big = { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": "cq:PageContent", "jcr:title": "Big", "cq:template": "/conf/wknd/settings/wcm/templates/article-page-template", "sling:resourceType": "wknd/components/page", root: { "jcr:primaryType": T, "sling:resourceType": "wknd/components/container", container: { "jcr:primaryType": T, "sling:resourceType": "wknd/components/container", container: big } } } };

  repo.content.wknd.us.en.landing = { "jcr:primaryType": "cq:Page", "jcr:content": { "jcr:primaryType": "cq:PageContent", "jcr:title": "Landing", "cq:template": "/conf/wknd/settings/wcm/templates/landing-page-template", "sling:resourceType": "wknd/components/page", root: { "jcr:primaryType": T, "sling:resourceType": "wknd/components/container", container: { "jcr:primaryType": T, "sling:resourceType": "wknd/components/container", layout: "responsiveGrid" } } } };

  // A custom component whose dialog writes to a child node, a common pattern for embedded images.
  const F = (rt, props) => ({ "jcr:primaryType": T, "sling:resourceType": `granite/ui/components/coral/foundation/form/${rt}`, ...props });
  repo.apps.wknd.components.promo = { "jcr:primaryType": "cq:Component", "jcr:title": "Promo", componentGroup: "WKND.Content", "cq:dialog": { "jcr:primaryType": T, "sling:resourceType": "cq/gui/components/authoring/dialog", content: { "jcr:primaryType": T, items: { "jcr:primaryType": T, heading: F("textfield", { name: "./heading", required: true }), img: F("pathfield", { name: "./image/fileReference" }), imgType: F("hidden", { name: "./image/sling:resourceType", value: "wknd/components/image" }) } } } };
  return repo;
}
