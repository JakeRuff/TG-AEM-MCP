# TG-AI-Stack

Install in Claude Code with Node 24.5+ and Chrome available.

```text
/plugin install tg-ai-stack --marketplace JakeRuff/TG-AEM-MCP
```

Set the AEM author and credentials in `/plugin configure tg-ai-stack@tgaem-plugins`. Leave writable paths and direct node paths empty for read-only use. Use `/mcp` for Adobe Target and Customer Journey Analytics sign-in. Keep the managed Figma connector. In a new session run `/tg-ai-stack:check-setup`.

TG-AEM and Chrome DevTools run locally. Adobe hosts its two MCP services. TG-AEM stores task receipts and captures privately. Review each preview before applying. Check delivery and exported offers separately.

## Optional Codex compatibility

The same plugin also exposes TG-AEM to Codex through `mcp.json`. The Claude-specific connections are configured separately by that host. Until a profile exists, Codex exposes only setup guidance.

Create `~/.aem-mcp/codex.json` outside the repository, accessible only to your account (mode 600 on macOS or Linux). This file contains plaintext credentials. Use a private editor. Supply `AEM_URL` and either `AEM_USER` with `AEM_PASSWORD` or `AEM_COOKIE`. Omit write grants for read-only use. Restart and check `aem_info`. The adapter ignores inherited author credentials and grants.
