// Keep the reminder independent of author content, credentials and the current directory.
let raw = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const { hook_event_name: event, tool_input: input, tool_name: name } = JSON.parse(raw);
if (input?.dryRun === false) {
  const tool = name.split("__").at(-1);
  let message = "Check the actual result and any receipt. For visible changes verify fresh renders without preview. Report any missing checks.";
  if (event === "PostToolUseFailure") {
    message = "The operation may have partially completed. Inspect current author state and available receipts before any retry.";
  } else if (tool === "aem_publish") {
    message = "Distinguish a replication request from verified delivery. Report which was confirmed.";
  } else if (["aem_upload_assets", "figma_export_to_dam"].includes(tool)) {
    message = "Check each asset result including partial failures. Upload and publication have separate scopes.";
  } else if (tool === "aem_edit_node") {
    message = "Check readback, property types and the receipt. Refresh affected policy mappings before relying on them.";
  }
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: message } }));
}
