import { load } from "cheerio";
import { z } from "zod";

const token = z.string().trim().min(1).max(250);
export const markupChecks = z.array(z.object({
  selector: z.string().trim().min(1).max(500),
  count: z.number().int().nonnegative().default(1),
  text: z.string().trim().min(1).max(2000).optional(),
  href: z.string().trim().min(1).max(2048).optional(),
  classes: z.array(token).max(30).optional(),
  condition: z.object({ kind: token, name: token, operand: token, value: token }).optional(),
}).strict()).min(1).max(100).describe("Assertions on the served HTML. Each needs a CSS selector and may set count (default 1, 0 for must-be-absent), classes the element must carry, or a show-hide condition. Example: [{\"selector\":\"#hero\",\"classes\":[\"cmp-teaser--dark\"]}]");

export function verifyMarkup(html: string, expected: z.infer<typeof markupChecks>) {
  const $ = load(html);
  $("script,style,noscript,template").remove();
  const errors: string[] = [];
  for (const { selector, count, classes, condition, text, href } of expected) {
    if (selector.startsWith("<")) throw new Error("Expected a CSS selector");
    const matches = $(selector);
    if (matches.length !== count) {
      errors.push(selector + ": expected " + count + " matches, found " + matches.length);
      continue;
    }
    matches.each((index, el) => {
      const at = selector + "[" + index + "]";
      const element = $(el);
      if (text !== undefined && element.text().trim().replace(/\s+/g, " ") !== text.replace(/\s+/g, " "))
        errors.push(at + ": text differs from the expected copy");
      if (href !== undefined && element.attr("href") !== href)
        errors.push(at + ": missing or unexpected link destination");
      for (const cls of classes ?? []) {
        if (!element.hasClass(cls)) errors.push(at + ": missing class " + cls);
      }
      if (condition) {
        const raw = element.attr("data-show-hide-condition") ?? "";
        const found = raw.split("[[").some(part => {
          const terms = part.split("]]").map(t => t.trim());
          return terms[0] === condition.kind + "~~" + condition.name &&
            terms[1] === "operand~~" + condition.operand && terms[2] === "value~~" + condition.value;
        });
        if (!found) errors.push(at + ": missing rendered condition for " + condition.name);
      }
    });
  }
  return errors;
}
