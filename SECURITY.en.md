# Security Policy

English | [简体中文](SECURITY.md)

## Supported versions

| Version | Status |
|---|---|
| 0.2.x | Security reports accepted |
| 0.1.x | Security reports accepted |
| < 0.1 | No longer maintained |

## Reporting a vulnerability

**Please do not disclose security vulnerabilities in a public issue.**

Report them through GitHub's private security advisories:

<https://github.com/zbll/agent_platform/security/advisories/new>

Please include as much of the following as possible:

- affected version and platform;
- reproduction steps or a minimal PoC;
- impact (for example: arbitrary file read, approval bypass, API key disclosure);
- the fix direction you expect (optional).

The maintainer will acknowledge the report and share progress as soon as possible. Please do not
publish details before a fix is released.

## Security boundaries

This is a **local-first** desktop application and listens on `127.0.0.1` by default. The following
behaviors are by design:

- API keys are encrypted at rest with a local master key; this cannot protect against an attacker
  who can read both `secret.key` and `config.toml`.
- The desktop shell generates a random WS token for the sidecar. When running the core standalone
  without `AGENT_WS_TOKEN`, the handshake is not authenticated and is intended for local development
  only.
- The tool sandbox is enforced in the tool implementations. `web_fetch` validates all resolved DNS
  addresses and re-validates every redirect hop, but a DNS rebinding window remains between
  validation and the actual request.
- `shell_run` executes shell commands with the current user's privileges inside the workspace and
  cannot prevent the command from accessing files outside the workspace; it relies on approval
  (first run requires confirmation). Secret-looking env vars are filtered from the child process,
  but the command itself can still read `~/.ssh` etc. `permissions.allow` prefix matching does not
  parse shell syntax — confirm the prefix is safe before writing a broad rule.
- MCP stdio servers run with the current user's privileges; only add servers you trust.

## Hardening recommendations

- Do not set `AGENT_HOST` to `0.0.0.0`; if LAN access is required, always set a strong random
  `AGENT_WS_TOKEN` as well.
- Do not commit or share `~/.agent-platform/secret.key`, `config.toml`, or `agent.db`.
- Only enable MCP servers from trusted sources.
