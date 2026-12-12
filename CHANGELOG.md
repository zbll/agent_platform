# Changelog

本项目的显著变更记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Planned

- MCP http/sse 传输与 `.mcp.json` 沿用（M4 剩余）
- 桌面安装包、代码签名与自动更新（M5）
- macOS / Linux 桌面壳实机验收
- anthropic / ollama provider 实测

## [0.1.0] - 2026-12-12

首个可运行版本：本地 agent 核心 + Tauri 桌面壳。

### Added

- LangGraph ReAct 图：`agent → approve → execute_tools → agent`，含 `ask_user` 澄清分支与会话级免审批。
- 本地 WebSocket JSON-RPC 服务，消息经 zod 校验；支持会话 CRUD、运行、审批恢复、取消。
- 多 provider：mock、OpenAI 兼容（已用 DeepSeek 验证）、Anthropic、Ollama。
- bun:sqlite 持久化 checkpointer 与会话索引，跨重启可恢复。
- `~/.agent-platform/config.toml` 配置化：多套 provider 配置档、模型列表动态拉取、MCP 服务启停。
- MCP v1（stdio）：服务端工具拉平进工具注册表，界面可增删改并重连。
- 内置工具：`web_fetch`、`write_memo`、`file_list`、`file_read`、`doc_read`（pdf/docx/xlsx/pptx）、`ask_user`。
- Tauri 2 桌面壳：随机 token、临时端口、sidecar 启停与 WebView 注入。
- React 前端：会话列表、Markdown 聊天流、工具卡片、审批/澄清抽屉、设置页、主题切换。

### Security

- API Key 以 AES-256-GCM 密文保存在 `config.toml`，主密钥位于 `~/.agent-platform/secret.key`。
- WS 握手支持常量时间 token 校验。
- 工具层沙箱：工作区路径白名单与 SSRF 地址黑名单。

### Known limitations

- 尚无官方安装包，需从源码构建。
- SSRF 防护仅校验字面 host，未覆盖 DNS rebinding。
- Windows 桌面壳已实跑；macOS / Linux 未验收。
