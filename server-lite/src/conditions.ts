import type { FieldSchema } from "./dialog.js";

type Node = Record<string, any>;
const children = (node: Node) => Object.values(node).filter((v): v is Node =>
  !!v && typeof v === "object" && !Array.isArray(v));

// AEM fills these two selects from other controls after loading the dialog.
// Identify the dialog contract, never a site, component path or particular answer.
export function isConditionList(field: FieldSchema) {
  return field.property === "showHideItems" && field.composite &&
    ["source", "operands", "selectedSource", "dataDropdown", "showHideData"]
      .every(key => field.subfields?.some(f => f.property === key));
}

export interface Condition {
  row: Node;
  where: string;
}

export function formScope(content: Node, relativePath: string) {
  let scope = content;
  let current = content;
  for (const key of relativePath.split("/")) {
    current = current?.[key];
    if (/\/form\/container$/.test(current?.["sling:resourceType"] ?? "")) scope = current;
  }
  return scope;
}

// Resolve after all siblings have compiled, so forward references work too.
export function checkConditions(conditions: Condition[], roots: Node[], errors: string[]) {
  if (!conditions.length) return;
  const forms = new Map<Node, Map<string, Node[]>>();
  const scopes = new Map<Node, Node>();
  function visit(node: Node, scope: Node) {
    if (/\/form\/container$/.test(node["sling:resourceType"] ?? "")) scope = node;
    const controls = forms.get(scope) ?? new Map<string, Node[]>();
    forms.set(scope, controls);
    if (node.showHideItems) {
      for (const row of children(node.showHideItems)) scopes.set(row, scope);
    }
    if (node["sling:resourceType"] && typeof node.name === "string") {
      const matches = controls.get(node.name) ?? [];
      matches.push(node);
      controls.set(node.name, matches);
    }
    children(node).forEach(child => visit(child, scope));
  }
  roots.forEach(root => visit(root, roots[0]));
  for (const { row, where } of conditions) {
    const fail = (message: string) => errors.push(where + ": " + message);
    if (!row.source || !row.operands) {
      fail("Include source and operands. Hidden dialog values alone do not create a condition.");
      continue;
    }
    if (row.source === "clientSession") {
      if (!row.sessionName) fail("clientSession needs sessionName.");
      continue;
    }
    const matches = forms.get(scopes.get(row) ?? roots[0])?.get(row.source) ?? [];
    if (matches.length !== 1) {
      fail("Expected one named control for source " + row.source + ", found " + matches.length + ".");
      continue;
    }
    const control = matches[0];
    if (row.selectedSource && row.selectedSource !== row.source) fail("selectedSource disagrees with source.");
    const choices = children(control.items ?? {}).map(item => item.value).filter(v => v != null).map(String);
    if (choices.length || row.dataDropdownValue != null || row.dataDropdown != null) {
      if (row.dataDropdown == null || !choices.includes(String(row.dataDropdown))) {
        fail("dataDropdown must match an authored option of " + row.source + " (" + choices.join(", ") + ").");
      }
      for (const key of ["dataDropdownValue", "showHideData"]) {
        if (row[key] != null && row[key] !== row.dataDropdown) fail(key + " disagrees with dataDropdown.");
      }
    }
  }
}
