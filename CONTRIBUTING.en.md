# Contributing

English | [简体中文](CONTRIBUTING.md)

Thanks for your interest in Agent Platform. This is a local-first desktop agent: a Bun + LangGraph
core inside a Tauri 2 shell. Please read [README.en.md](README.en.md) and
[docs/architecture.md](docs/architecture.md) (currently in Chinese) before you start.

## Project scope

This project is primarily for learning and technical research, not a production-grade commitment.
Issues and pull requests are welcome, but response times, review cycles, and merge outcomes are not
guaranteed. Please keep changes scoped and include tests or reproduction steps where possible.

## Requirements

| Dependency | Version | Notes |
|---|---|---|
| [Bun](https://bun.sh/) | 1.4.5+ | Runs the core, tests, and sidecar builds |
| [Rust](https://rustup.rs/) | 1.100.1 (see `rust-toolchain.toml`) | Desktop shell only |
| Visual Studio Build Tools | 2022 with the C++ workload | Windows desktop shell only |
| Xcode Command Line Tools | Latest | macOS desktop shell only |
| WebView2 | Bundled with Windows 11 | Desktop shell only |

After the first clone:

```bash
bun install
bun test
bun run typecheck
```

## Common commands

```bash
bun run core            # start the core WS service (mock provider by default)
bun run desktop         # start the frontend dev server (http://localhost:5173)
bun run shell           # start the Tauri shell (builds the sidecar automatically)
bun run test            # all unit tests
bun run test:coverage   # unit tests with coverage
bun run typecheck       # typecheck core + desktop
bun run lint            # Biome static checks
bun run check           # typecheck + lint + test
bun run sidecar         # build the single-file sidecar
```

## Repository layout

- `apps/core` — agent core: LangGraph graph, providers, tools, sandbox, WS service, SQLite persistence.
- `apps/desktop` — React frontend + the `src-tauri` desktop shell.
- `packages/shared` — shared types, zod protocol, and data models.

## Code conventions

- Code and comments are written in Simplified Chinese; identifiers, protocol fields, and log keys
  are in English.
- Use consecutive `//` lines for file/module notes; use standard JSDoc for exported
  functions/classes/methods (summary plus `@param` / `@returns` / `@throws` when relevant).
- Keep changes minimal and prefer reusing the existing tool registry, protocol, and runtime.
- When changing the protocol (`packages/shared/src/protocol.ts`), update the smoke scripts,
  frontend, and tests together.
- When adding a tool, define its risk level and sandbox boundary, and add unit tests under
  `apps/core/test/`.
- After changing a dynamically imported third-party package, run `bun run sidecar` to verify
  `bun build --compile`.

## Commit messages

The prefix must be one of:

| Prefix | Meaning |
|---|---|
| `[ADD]` | New feature |
| `[IMP]` | Improve an existing feature |
| `[FIX]` | Bug fix |
| `[REF]` | Refactor |
| `[REM]` | Remove |
| `[OTH]` | Other (docs, build, chores) |

Do not include AI attribution (such as `Co-Authored-By`) in commit messages.

Example:

```text
[FIX] new profile disappears after restart

- read the latest file before writing profiles
- add a regression test
```

## Pull requests

1. Branch from `master` and keep one PR focused on one change.
2. Make sure `bun run check` passes before submitting; run `bun run shell` as well if you touched
   the desktop shell.
3. Describe what changed, why, and how you verified it.
4. Link the related issue. First-time contributors can claim an issue before starting.

## Reporting security issues

Do not disclose vulnerabilities publicly. Follow the private process in
[SECURITY.en.md](SECURITY.en.md).
