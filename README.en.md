# Agent Platform

English | [简体中文](README.md)

[![CI](https://github.com/zbll/agent_platform/actions/workflows/ci.yml/badge.svg)](https://github.com/zbll/agent_platform/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/zbll/agent_platform)](https://github.com/zbll/agent_platform/releases)

A local-first desktop agent similar to Claude Code: a Bun + LangGraph core (`apps/core`) served over
a local WebSocket, inside a Tauri 2 thin shell (`apps/desktop`) with a React frontend. The UI is
currently in Simplified Chinese.

![Screenshot](docs/assets/screenshot.png)

See [docs/architecture.md](docs/architecture.md) for the design (currently in Chinese), and
[AGENTS.md](AGENTS.md) / [CONTRIBUTING.en.md](CONTRIBUTING.en.md) for development conventions.

## Highlights

- **Chat and tools**: ReAct loop (`agent → approval → execute tools → agent`); tool calls are
  gated by risk level with approval, offering **Deny / Run once / Always allow**, session-level
  exemptions and workspace permission rules.
- **Built-in tools**: web fetch and search, workspace file read/write, document parsing and Word
  output, and developer tools (shell / file editing / code search / git).
- **Multiple models**: named provider profiles (OpenAI-compatible, Anthropic, Ollama), model
  picker populated from the Base URL, encrypted API keys.
- **Extensibility**: MCP (stdio / streamable HTTP / SSE, including project-level `.mcp.json`) and
  user-defined skills (`SKILL.md`, with a built-in `create-skill` skill for AI-assisted creation).
- **Conversation UX**: Markdown, streaming, tool cards with diff preview, branch / replay / edit,
  long-session auto-compaction and `/compact`, `/` slash-command suggestions.
- **Desktop**: Tauri 2 sidecar architecture (temporary port + handshake token injection), release
  scripts for Windows x64 and macOS.

## Repository layout

```text
apps/
  core/      agent core (Bun + LangGraph), local WebSocket service, sidecar
  desktop/   Tauri 2 shell (src-tauri, thin) + React frontend (Vite)
packages/
  shared/    shared types / zod protocol / data models
```

## Quick start

```bash
bun install        # install all workspace dependencies
bun test           # all unit tests (core graph/tools + frontend lib)
bun run check      # typecheck + lint + test
bun run e2e        # Playwright E2E (run bun run e2e:install first)
bun run core       # start the core WS service (127.0.0.1:8765; mock provider when no profile is configured)
bun run desktop    # start the frontend dev server (http://localhost:5173)
bun run shell      # start the Tauri shell (builds the sidecar; needs Rust and platform build tools, see below)
bun run shell:portable # Windows portable build (release exe + sidecar copied to outputs/portable/)
bun run shell:build # build the MSI installer (needs GitHub access for WiX)
bun run shell:build:nsis # build the NSIS installer (needs NSIS download/extraction)
bun run shell:mac    # macOS build: .app zip + .dmg (run on macOS)
bun run outputs      # copy existing installers to the root outputs/ directory
```

> The desktop shell generates a random token and makes the sidecar listen on a **temporary port**
> (`AGENT_PORT=0`), then injects the actual WS address and token into the WebView. It therefore
> never fights with an existing core on 8765. Both still share `~/.agent-platform/agent.db` by
> default, so avoid concurrent writes when running them together. The browser dev server still
> connects to `ws://127.0.0.1:8765` by default; override it with `VITE_AGENT_URL`.

## Configuration and environment variables

Configuration is available through environment variables (see `apps/core/src/config.ts`), but the
**settings page** (gear icon at the bottom of the sidebar) is recommended: saving writes
`~/.agent-platform/config.toml` and takes effect immediately. Priority: environment variables >
config file > defaults.

| Variable | Default | Description |
|---|---|---|
| `AGENT_MODEL_PROVIDER` | `mock` | `mock` / `openai-compatible` / `anthropic` / `ollama` |
| `AGENT_MODEL_NAME` | `mock-default` | Model name (e.g. `deepseek-chat`) |
| `AGENT_BASE_URL` | none | Base URL for OpenAI-compatible endpoints |
| `AGENT_DB_PATH` | `~/.agent-platform/agent.db` | Session and checkpoint storage |
| `AGENT_CONFIG_PATH` | `~/.agent-platform/config.toml` | Settings file (profiles etc.; API keys are stored encrypted as `api_key_enc`) |
| `AGENT_SKILLS_DIR` | `~/.agent-platform/skills` | Directory scanned for user skills (`SKILL.md`) |
| `AGENT_MCP_JSON` | `<cwd>/.mcp.json` | Project-level MCP config path; same-named `config.toml` entries win |
| `AGENT_HOST` / `AGENT_PORT` | `127.0.0.1` / `8765` | WS listen address; `AGENT_PORT=0` lets the OS choose (used by the shell) |
| `AGENT_WS_TOKEN` | none | WS handshake token; when set, clients must present it (`?token=` or `x-agent-token`). `/healthz` stays public |
| `AGENT_SEARCH_PROVIDER` | settings page (auto when unset: `tavily` with a Tavily key, otherwise `bing`) | Overrides the `web_search` source: `bing` / `tavily` |
| `TAVILY_API_KEY` | settings page | Overrides the Tavily key saved on the settings page (used only by `web_search`) |

> Model API keys are not read from environment variables: fill them in for a profile on the
> settings page; they are stored in `config.toml` as AES-GCM ciphertext. Search settings are saved
> on the **Search** tab (the Tavily key is encrypted too).

For frontend development: `VITE_AGENT_URL` (override the WS address) and `VITE_AGENT_TOKEN`
(handshake token, matching `AGENT_WS_TOKEN` on the core).

### Where data lives

By default, everything is local under `~/.agent-platform/`:

| File / directory | Contents |
|---|---|
| `config.toml` | Active provider/model, profiles, MCP servers, search config; API keys stored encrypted as `api_key_enc` |
| `secret.key` | Local AES-256-GCM master key (permissions tightened where possible); deleting it makes saved keys undecryptable |
| `agent.db` | SQLite: session index and LangGraph checkpoints (messages, tool calls, pending approvals) |
| `skills/<name>/SKILL.md` | User-defined skills (see "Skills" below) |

Frontend preferences (theme, default workspace chosen during onboarding) live in WebView
localStorage. Files inside session workspaces are not copied anywhere else; generated documents
stay in the directory you chose. Override paths with `AGENT_CONFIG_PATH`, `AGENT_DB_PATH`, or
`AGENT_SKILLS_DIR`.

## Usage

### Configuring a model: DeepSeek and other OpenAI-compatible endpoints

In **Settings → Model**, create a profile:

- pick "OpenAI 兼容（DeepSeek/豆包/通义…）" as the provider, set the Base URL to
  `https://api.deepseek.com`, enter the API key (stored encrypted), then **Save** and **Set active**;
- the model name is not configured here: pick it in the model dropdown at the bottom right of the
  chat box (populated from the Base URL);
- profiles can be added, removed, and switched at any time in the same panel. Doubao, Qwen, and
  Anthropic work the same way; Ollama uses the "Ollama（本地）" option and needs no key.

On first launch, if no usable provider is available (or the current one is mock), a **first-run
onboarding** dialog appears to fill in provider / API key / model / default workspace at once.

For temporary debugging you can also start the core with environment variables (the key still
needs to be saved for a profile on the settings page, or use the smoke script below):

```bash
AGENT_MODEL_PROVIDER=openai-compatible \
AGENT_MODEL_NAME=deepseek-chat \
AGENT_BASE_URL=https://api.deepseek.com \
bun run core
```

### Web search (`web_search`)

`web_search` uses Bing RSS by default and needs no API key. Pick Tavily on the settings page's
**Search** tab and enter a key to switch (the `TAVILY_API_KEY` / `AGENT_SEARCH_PROVIDER`
environment variables override it temporarily). The tool returns only titles, links, and snippets;
the model calls `web_fetch` when it needs the full page. Bing RSS is fine for local/personal use;
use a formal search API such as Tavily for production.

### Built-in tools

Registered tools can be listed through the `tools.list` protocol method; every call except
`ask_user` goes through the approval panel (low risk is not auto-approved; calls that match a
session exemption or a workspace permission rule are let through directly).

| Tool | Risk | Description |
|---|---|---|
| `web_fetch` | low | Fetch page text (resolves DNS and validates addresses, validates each redirect hop, rejects private/loopback) |
| `web_search` | low | Web search (Bing RSS by default / optional Tavily) |
| `file_list` / `file_read` | medium | List / read files in the workspace (validated by the workspace sandbox) |
| `write_memo` | medium | Write a text file in the workspace (creates parent directories) |
| `doc_read` | low | Parse pdf / docx / xlsx / pptx locally |
| `doc_transform` | medium | Write rewritten/translated/summarized output as a workspace document (structured Word layout, also md/txt) |
| `ask_user` | low | Ask the user a clarifying question and wait for an answer (interrupt channel) |
| `create_skill` | medium | Save a model-written SKILL.md as a new skill (see "Skills") |
| `shell_run` / `file_edit` / `grep` / `glob` / `git_*` | — | Developer tools, see below |
| custom skill `skill_<name>` | low | Returns the skill's manual text when called (see "Skills") |
| MCP tool `serverName_toolName` | medium by default | Flattened from connected MCP servers (see "Extending tools") |

### Developer tools and workspace permissions

Tools for development work:

| Tool | Risk | Description |
|---|---|---|
| `shell_run` | high | Run a command in the workspace via the system shell (`/bin/sh -c` or `cmd /c`, not `shell: true`); cwd restricted to the workspace, timeout 60s default (120s max), stdout/stderr truncated at 32KB each; secret-looking env vars are filtered out of the child process |
| `file_edit` | medium | Replace `old_string` with `new_string` in a file (requires a unique match, or `replace_all=true`); preserves CRLF; shows a unified diff preview before approval |
| `grep` / `glob` | low | Search file contents by regex (`files_with_matches` / `content` modes, `glob` filename filter, 100 results by default up to 500) / find files by glob pattern (up to 500); pure JS, ignores `.git`, `node_modules`, etc. |
| `git_status` / `git_diff` / `git_log` | low | Read-only git queries |
| `git_commit` / `git_branch` | high | Git writes (`git_commit` never runs `add -A` automatically, only stages given/staged files; `git_branch` list is downgraded to low) |

Rule-based tools (`shell_run`, `file_edit`, `git_commit`, `git_branch`) each get **Deny / Run once /
Always allow** in the approval dialog. "Always allow" writes a rule into the workspace
`.agent/settings.local.json` under `permissions.allow`; later calls matching the rule run without
asking:

```json
{
  "permissions": {
    "allow": ["Bash(git status:*)", "Bash(echo hello-from-shell:*)", "file_edit"]
  }
}
```

Rule syntax follows Claude Code: `ToolName` allows the whole tool; in `ToolName(spec)`, a `spec`
ending with `:*` is a prefix match (`Bash(git status:*)` matches `git status` and its arguments),
anything else is an exact match; `Bash` is an alias for `shell_run` (also `Edit`/`Read`/`Grep`/`Glob`).
"Always allow" uses the first two tokens of the command as the prefix (e.g. `git status -s` →
`Bash(git status:*)`). Prefix matching only normalizes whitespace and does not parse shell syntax
(`git status && rm -rf /` matches `Bash(git:*)`) — only use it when you trust the command prefix.
`shell_run` runs with the current user's privileges and cannot be prevented from accessing files
outside the workspace, so review commands at approval time.

### Skills

A skill is a reusable operating manual (`SKILL.md`) for a recurring workflow. User skills live at
`~/.agent-platform/skills/<name>/SKILL.md` (override with `AGENT_SKILLS_DIR`); each is registered as
a lightweight tool `skill_<name>`: only a one-line description stays in context permanently, and the
full text enters the conversation only when the model calls it.

`SKILL.md` starts with YAML frontmatter; `name` (lowercase letters/digits/hyphens, 1–64 chars, must
match the directory name) and `description` (what it does + when to use it, the sole trigger) are
required; the body holds steps and output format:

```markdown
---
name: weekly-report
description: Prepare a weekly report from this week's work. Use when the user asks for a weekly report or a summary of this week.
---

# Weekly report workflow
...
```

Two ways to create one:

- **Settings → Skills**: create / edit / delete in the UI (entries badged「内置」are read-only);
- **In chat, let the AI help**: the model calls the built-in `create-skill` skill to clarify
  requirements and draft `SKILL.md`, then calls the `create_skill` tool (medium risk, needs
  approval) to save it.

### Extending tools (MCP)

Declare any MCP server in `config.toml`; the core pulls its tools into the registry at
startup (named `serverName_toolName`; risk defaults to medium, so calls require approval).
`stdio`, `http` (streamable HTTP), and `sse` transports are supported. Example (stdio requires Node
on the target machine):

```toml
[mcp.servers.filesystem]
type = "stdio"
command = "npx"
args = ["-y", "@modelcontextprotocol/server-filesystem", "C:/some/dir"]
enabled = true

[mcp.servers.remote]
type = "http"
url = "https://example.com/mcp"
headers = { Authorization = "Bearer ..." }
```

`command` is resolved from PATH. You can also add/edit servers, pick a transport, and
enable/disable them under **Settings → MCP** and click "save and reconnect" (same `config.toml`).

Project-level config follows Claude Code's `.mcp.json` (`mcpServers` map). The core reads
`.mcp.json` from its working directory by default; set `AGENT_MCP_JSON` to point elsewhere.
A same-named `config.toml` entry wins. Unmodified project servers are not copied into user
config; editing one in Settings writes a `config.toml` override. `${VAR}` in `.mcp.json` is
expanded from the environment.

`mcp.list` reports connection status and source (`config` / `project`). Headers and stdio `env`
are currently stored in plaintext in `config.toml`; avoid long-lived secrets in a shared config.

### Long sessions and manual compaction

When the context approaches the model window limit, the core automatically summarizes older
messages into a summary (the model sees the summary plus recent messages; the full history stays
local). Type `/compact` in the chat box to compact immediately while keeping the last few turns;
a progress status appears and input is disabled while it runs. It is unavailable while a run is
active or an approval is pending. After compaction, the conversation shows a system record at the
time compaction happened; new messages appear after it. Compaction calls the current model once to
produce the summary, and reports when there is nothing to compact.

Typing `/` in the composer shows local command suggestions (currently `/compact`). Skills are not
slash commands; the model decides to call them based on their description.

## Development and debugging

### Smoke scripts

```bash
# mock closed loop (no network; start bun run core first, then run in another terminal)
bun --cwd apps/core script/smoke.mjs
# real provider end-to-end (this dev script reads the key from AGENT_API_KEY for this run only)
AGENT_MODEL_PROVIDER=openai-compatible AGENT_MODEL_NAME=deepseek-chat \
AGENT_BASE_URL=https://api.deepseek.com AGENT_API_KEY=sk-xxxx \
bun --cwd apps/core script/deepseek-smoke.ts
```

## Desktop shell and releases

Requires Rust (version pinned in `rust-toolchain.toml`, currently 1.100.1); Windows additionally
needs the C++ workload from Visual Studio Build Tools (WebView2 ships with Windows 11); macOS needs
the Xcode Command Line Tools.

```bash
bun run shell           # tauri dev: build the sidecar, then start Vite and the Tauri window
bun run shell:portable  # portable build: release exe with the sidecar copied to outputs/portable/
bun run shell:build     # MSI installer (needs GitHub access for WiX)
bun run shell:build:nsis # NSIS installer (needs NSIS download/extraction; see mirror note below)
```

Every release must build all three Windows x64 artifacts and both macOS artifacts (each on its own
platform) and upload everything to the same GitHub Release.

Windows x64:

```bash
bun run shell:portable    # portable: outputs/portable/ gets agent-platform.exe and agent-core.exe; zip them as agent-platform-<ver>-windows-x64-portable.zip
bun run shell:build       # MSI
bun run shell:build:nsis  # NSIS setup.exe
```

macOS (run on macOS; host architecture by default):

```bash
bun run shell:mac         # .dmg + agent-platform-<ver>-macos-<arm64|x64>.zip (zipped by the script)
MAC_TARGET=x86_64-apple-darwin bun run shell:mac  # cross-build Intel on Apple Silicon (needs rustup target add)
```

Artifacts are collected into `outputs/`; upload both the Windows and macOS artifacts to that
release. Check that each filename carries the current version and compute SHA256 for every artifact
before uploading; never attach installers left over from the previous version. Without a Developer
ID certificate, macOS artifacts are ad-hoc signed and need right-click → Open on first launch (or
`xattr -dr com.apple.quarantine`).

Shell flow (`apps/desktop/src-tauri/src/lib.rs`): generate a random token → spawn `agent-core` as
a sidecar (`AGENT_WS_TOKEN` via env, `AGENT_PORT=0` for an OS-assigned port) → parse the actual
address from the sidecar's `[core] ws://host:port` output → inject `window.__AGENT_WS_URL__` and
`window.__AGENT_WS_TOKEN__` via `initialization_script` → kill the child process on exit. The
sidecar is built by `apps/desktop/script/prepare-sidecar.mjs` and copied to
`src-tauri/binaries/agent-core-<target-triple>` (Tauri's `externalBin` convention).

> The first `bun run shell:build` downloads WiX from GitHub and may fail on restricted
> networks. In that case use `bunx tauri build --no-bundle` to produce the release exe, then copy
> `src-tauri/binaries/agent-core-<triple>[.exe]` next to the exe as `agent-core[.exe]` and run it
> as a portable build.
> The NSIS build (`bun run shell:build:nsis`) also downloads NSIS; it can use a GitHub
> mirror through `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE` or
> `TAURI_BUNDLER_TOOLS_GITHUB_MIRROR`.
>
> Installers are written to `apps/desktop/src-tauri/target/release/bundle/msi/` (and `bundle/nsis/`).
> Build scripts also copy them to the root `outputs/` directory (gitignored); run `bun run outputs`
> to collect existing artifacts only.
> If NSIS extraction was interrupted and left a partial cache (e.g. blocked by antivirus), delete
> the `nsis-3.13` directory under Tauri's cache and retry.
>
> Installer acceptance (clean Windows, no Bun/Rust installed):
> 1. run the MSI and launch the app from the Start menu;
> 2. send "帮我记录今天的工作", approve, and confirm `note.md` appears in the workspace;
> 3. close the window and confirm no `agent-core.exe` remains in Task Manager;
> 4. reopen the app and open that session; a still-pending approval should open its panel.
>
> On restricted networks you can also use a rustup mirror (e.g. TUNA) and set
> `CARGO_HTTP_CHECK_REVOKE=false` if cargo hits a schannel TLS handshake failure.

### Building the sidecar (standalone debugging)

```bash
bun run sidecar        # produces apps/core/dist/agent-core(.exe)
```

The output is a dependency-free single-file executable built with `bun build --compile`, meant to
be spawned by the Tauri shell. You can run it with isolated config/database paths and a token:

```bash
AGENT_CONFIG_PATH=/tmp/ap/config.toml AGENT_DB_PATH=/tmp/ap/agent.db \
AGENT_WS_TOKEN=your-token ./apps/core/dist/agent-core
```

For frontend development with a token, set `VITE_AGENT_TOKEN`; the shell injects the same token
and the sidecar address into `window.__AGENT_WS_TOKEN__` / `window.__AGENT_WS_URL__`. Note that MCP
server `command`s are still resolved from PATH (e.g. `bun`); when bundling, point them at a
bundled runtime or an absolute path.

## Milestones

- [x] M1 workspace + shared protocol
- [x] M1 LangGraph ReAct loop: agent → approval (interrupt) → tool execution
- [x] M1 WebSocket JSON-RPC service: sessions / invoke / approval resume
- [x] M2 real providers (OpenAI-compatible verified with DeepSeek; Anthropic / Ollama implemented, pending verification)
- [x] M2 bun:sqlite checkpointer + session index (survives restart)
- [x] M2 `config.toml` settings (provider saved from the UI takes effect immediately; API key encrypted as `api_key_enc`)
- [x] M2 MCP integration v1 (stdio / http / sse: `[mcp.servers]` and project-level `.mcp.json`, add/edit/enable/disable in the UI; remote tools flattened into the registry)
- [x] M2 `web_search` (Bing RSS by default, no key; optional Tavily)
- [x] M3 frontend UI skeleton (sessions / chat stream / tool cards / approval drawer / settings)
- [x] M4 clarification (`ask_user`, separate ask-node interrupt) + session-level tool exemptions
- [x] M4 multiple provider profiles + model picker under the composer, populated from the Base URL
- [x] M4 enable/disable MCP servers
- [x] M3 prerequisite: single-file sidecar build + WS token authentication
- [x] M3 Tauri 2 shell: sidecar launch / temporary port / token and URL injection / child cleanup
- [x] M4 document tools (`doc_read` / `doc_transform`) and first-run onboarding
- [x] M4 long-session auto-compaction + `/compact` (records shown at the trigger position)
- [x] M5 0.2.0 release: Windows x64 portable / MSI / NSIS
- [x] M5 macOS release artifacts: `bun run shell:mac` (.dmg + .app zip)
- [x] Dynamic skills (`SKILL.md`) + built-in AI-assisted `create-skill`
- [x] Developer capabilities: `shell_run` / `file_edit` / `grep` / `glob` / git tools + workspace permission rules + diff preview
- [ ] M3 remaining: clean-machine installer acceptance (MSI and NSIS built)
- [ ] M5 remaining: code signing, auto-update, macOS/Linux acceptance

## Feedback

- Issues, suggestions, and pull requests are welcome. See [CONTRIBUTING.en.md](CONTRIBUTING.en.md) for setup and commit conventions.
- Changes: [CHANGELOG.md](CHANGELOG.md).
- Security reports: follow [SECURITY.en.md](SECURITY.en.md); do not open a public issue.

## Disclaimer

This project is for personal learning and technical research only. It is not production-grade software and comes with no guarantee of availability, correctness, or stability. The software and any artifacts it produces (including but not limited to generated code, text, files, and tool-call results) are provided "as is" and may contain errors or omissions. The author accepts no liability for any direct or indirect loss arising from the use of this project or its outputs. Evaluate the risks yourself and comply with applicable laws and third-party terms of service.

## License

[MIT](LICENSE) © 2026 zbll
