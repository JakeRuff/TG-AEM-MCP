---
name: check-setup
description: Check the AEM page builder connection and settings, and explain how to fix anything that is wrong.
disable-model-invocation: true
allowed-tools: mcp__plugin_aem-page-builder_aem__aem_info mcp__plugin_aem-page-builder_aem__aem_read_result
---

Run `aem_info` on the aem server and report in a short list:

- **Target**: connected or not. If it failed, explain the likely cause from the message: wrong URL, author not running, wrong user or password (401/403), or an expired login-token cookie (a redirect). Settings are changed with `/plugin`, then **aem-page-builder**, then **Configure options**; restart the conversation after changing them.
- **Writable paths**: list them. If there are none, say the agent can only read until the user adds the sandbox page and DAM folder it may change.
- **Uploads and publishing**: on or off.
- **Task folder and recipes**: where receipts go, and whether the team recipes were found (they are picked up from `agents/aem/recipes` in the open project).
- **Source instance and Figma token**: configured or not; both are optional.

If the aem server's tools are not available at all, tell the user to open `/mcp` and check that the plugin's `aem` server is enabled and shows Connected, and that Node.js 20.18.1 or newer is installed.
