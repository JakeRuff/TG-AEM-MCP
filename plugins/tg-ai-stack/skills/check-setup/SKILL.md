---
name: check-setup
description: Check TG-AI-Stack connections and AEM permissions without changing content.
disable-model-invocation: true
---

Check each service independently. Use only read operations. Show the status, limits and any next step for each. Distinguish missing tools, required sign-in, permission denials and checks you could not perform. Keep credentials and returned business data out of the report.

1. On TG-AEM call aem_info once. Report the author, rootWarnings, writableRoots, nodeRoots, uploadRoots, upload, publish and Target export switches, browser detection and whether a migration source is configured. Empty roots mean read-only. Never test permissions by writing. In Claude Code use `/plugin configure tg-ai-stack@tgaem-plugins` for changes. If setupRequired is returned in Codex, follow the private profile guidance and stop the AEM check.
2. Check for the user-scope chrome-devtools tools and call list_pages. Report whether it connected to Chrome. If it is missing, report: `claude mcp add -s user chrome-devtools -- npx -y chrome-devtools-mcp@1.16.0 --autoConnect`.
3. In Claude Code inspect the user-scope adobe-target and adobe-cja servers separately. If one is missing, report `claude mcp add -s user --transport http <name> <url>` using https://targetmcp.adobe.io/mcp or https://cja-mcp.adobe.io/mcp. Use the smallest available read for accessible workspaces or offers and for data views. Avoid running reports. If needed, direct the user to `/mcp` to sign in to each service with the intended Adobe organization. These permissions are independent of TG-AEM.
4. Check for the managed figma-gateway tools. Only test file access when the user supplied a frame. Use the organization's `/setup-figma-mcp` if missing. Never ask for tokens in chat.
