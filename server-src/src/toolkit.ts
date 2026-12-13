import { z } from "zod";
import { PolicyResolver } from "./policy.js";
import { pagePath } from "./sites.js";

export const policyQuery = {
  page: pagePath,
  component: z.string().min(1).describe("Full resource type from aem_inventory"),
};

// Check all mappings. A component can use different styles in two containers on one page.
export async function policyGroups(policies: PolicyResolver, page: string, component: string) {
  policies.clear();
  const context = await policies.pageContext(page, 0);
  const type = component.replace(/^\/(apps|libs)\//, "");
  const mappings = await policies.mappingsFor(context, type);
  const containers = [];
  for (const mapping of mappings) {
    const resolved = context.confRoot && await policies.policyNode(context.confRoot, mapping.policy);
    containers.push({
      container: mapping.container,
      mapping: mapping.policy,
      policy: resolved ? resolved.path : null,
      groups: resolved ? policies.styleGroups(resolved.node) : [],
    });
  }
  return { page, template: context.template, component: type, containers };
}
