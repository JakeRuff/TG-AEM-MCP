---
name: check-setup
description: Check the AEM connection, browser, permissions and optional integrations in Claude Code or Codex.
---

Call aem_info. If setupRequired is true, describe the local setup below. Never request secrets in chat, read the profile into the conversation or print credentials.

- Claude Code uses the plugin Configure options form. Check the author URL, author account or session cookie, then restart the conversation.
- Codex uses ~/.aem-mcp/codex.json in the user home. The user should create it privately outside the project, with mode 600 on macOS or Linux. Use AEM_URL and either AEM_USER with AEM_PASSWORD or AEM_COOKIE. Restart Codex after saving. Leave write settings absent for read-only use.
- If the server is missing check Node.js 20.18.1 or newer, the installed plugin and MCP startup diagnostics.

Report the target, writable paths and direct edit roots separately, upload and publishing flags, evidence folder, guides and browser availability. The source author is optional. Figma is read through the separate Figma MCP server (figma-gateway); if its tools are missing, tell the user to run `/setup-figma-mcp`. A redirect can mean an expired cookie. A 403 can indicate missing permissions.
