---
name: check-setup
description: Check the AEM connection, browser and permissions of the AEM Lite plugin.
---

1. Call aem_info.
2. If target does not start with "ok", report the message and how to fix it. Never request secrets in chat or print credentials.
   - Settings are in the plugin's Configure options form: author URL, author account or session cookie. Restart the conversation after changing them.
   - A redirect can mean an expired cookie. A 403 can mean missing permissions.
   - If the tools are missing, check Node.js 20.18.1 or newer and that the plugin's aem server shows Connected in /mcp.
3. Report each on its own line: target, writable paths, publishing, export to Adobe Target, browser, where receipts are kept.
4. Figma is read through the separate Figma MCP server (figma-gateway). If its tools are missing, tell the user to run `/setup-figma-mcp`.
