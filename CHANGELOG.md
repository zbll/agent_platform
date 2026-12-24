# Changelog

本项目的显著变更记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Planned

- 桌面安装包、代码签名与自动更新（M5）
- macOS / Linux 桌面壳实机验收
- anthropic / ollama provider 实测

### Added

- 开发能力工具集：`shell_run`（工作区内 shell 执行，超时/输出截断/env 密钥变量过滤）、`file_edit`（精准替换 + unified diff）、`grep` / `glob`（纯 JS 搜索与通配查找）、git 封装（`git_status`/`git_diff`/`git_log`/`git_commit`/`git_branch`）。
- 工作区权限规则：审批前读取 `<工作区>/.agent/settings.local.json` 的 `permissions.allow`（Claude Code 风格 `Bash(git status:*)` 前缀/精确匹配），命中则自动放行；`shell_run`/`file_edit`/git 写操作审批卡片提供「拒绝 / 本次运行 / 始终允许」三选项，「始终允许」按命令前缀写入规则；`run.resume` 协议新增 `alwaysRules`、`PendingToolCall` 新增 `diff` 预览。
- 文件编辑审批卡片支持 unified diff 预览（红删绿增），工具卡片输出同样以彩色 diff 展示。
- 技能（skill）动态加载：把 `~/.agent-platform/skills/<name>/SKILL.md` 里的操作手册注册成轻量工具 `skill_<name>`，模型调用时才把全文放进上下文（常驻的只有一行 description），减少固定上下文占用；协议新增 `skill.list`/`skill.get`/`skill.create`/`skill.delete`，设置页新增「技能」面板可视化创建/编辑/删除。
- 内置技能 `create-skill`（AI 辅助创建技能）：用户想在对话里沉淀新技能时，模型调用它按指引澄清需求、写 SKILL.md，再调 `create_skill` 工具（risk medium 走审批）落盘并热注册；内置技能只读、设置页标「内置」、不可编辑删除。
- macOS 发版产物：新增 `bun run shell:mac`，在 macOS 上打包 `.dmg` 与 `.app` 便携 zip（`agent-platform-<ver>-macos-<arm64|x64>.zip`）；sidecar 按 darwin target triple 编译，`MAC_TARGET` 可交叉构建 Intel 版。
- CI 的 Rust 检查增加 macOS 任务（windows-latest + macos-latest）。

### Changed

- Tauri `bundle.targets` 改为 `all`，安装包格式由脚本显式指定：Windows 仍分别产出 MSI / NSIS，macOS 产出 .app / .dmg。

## [0.2.0] - 2026-12-13

新增联网搜索、文档产出、MCP 远端接入、首次启动引导与长会话压缩。

### Added

- `session.pending` 协议与会话列表 `pending` 标注：应用重启或切换会话后可恢复挂起的审批/澄清，侧栏继续显示「等待审批」。
- 新增 `web_search` 工具：默认 Bing RSS（无需 key），可在设置页「搜索」配置 Tavily；`TAVILY_API_KEY` / `AGENT_SEARCH_PROVIDER` 环境变量可覆盖。
- 设置页新增「搜索」面板：选择 Bing / Tavily，Tavily key 以 AES-GCM 密文保存到 `config.toml`（`[search]`），不回传明文。
- 新增 `doc_transform` 工具：把改写/翻译/汇总后的文本写成工作区文档；Word 支持结构化排版（标题黑体 22pt 居中、正文宋体 12pt、1.5 倍行距、首行缩进 2 字符、两端对齐），支持表格、图片、页眉页脚与页码，也支持 md/txt，写文件走审批。
- MCP 支持 streamable HTTP 与 SSE 传输；设置页可选择传输方式并填写 URL / 请求头。
- 支持项目级 `.mcp.json`（`mcpServers` 映射，`${VAR}` 环境变量展开）；同名服务以 `config.toml` 为准，未修改的项目级服务不会复制进用户配置。
- 新增首次启动引导：未配置可用 provider 时，引导填写模型服务、Base URL、API Key、模型名与默认工作区；保存后直接创建会话。
- 长会话自动压缩：上下文超过模型窗口 75% 时，把较早消息总结为摘要，模型只看摘要 + 最近消息；原消息仍保留在 checkpoint，分支/回放时重置摘要。
- 新增 `/compact` 命令：在聊天框输入即可手动压缩历史，保留最近若干条消息；压缩期间显示进度并暂时禁用输入，运行中或等待审批时拒绝执行；压缩后会话中会按压缩时间留下一条“上下文已压缩”的系统记录。

### Changed

- Windows 安装包默认只产 MSI（避开部分环境 NSIS 解压被安全软件拒绝）；NSIS 保留为 `bun run shell:build:nsis`。
- 安装包构建后自动复制到根目录 `outputs/`（已 gitignore）；新增 `bun run outputs` 只收集现有产物。

### Fixed

- 修复压缩记录总是显示在会话末尾：新压缩按事件位置插入；旧会话从 checkpoint 历史还原每次压缩发生的位置。
- 工作区路径解析改为按真实路径校验，拒绝指向工作区外的符号链接 / junction 与悬空链接。
- `web_fetch` 先解析 DNS 并校验全部地址，再手动跟随重定向、逐跳重新校验，阻止 302 跳到内网。
- 挂起审批期间拒绝新的 `run.invoke`，避免图状态冲突。
- 未知协议方法返回带原请求 id 的错误，客户端不再等到超时；便于定位前后端版本不一致。

### Removed

- 移除文档与设置页中的内置 `echo` 示例 MCP；`mcp-echo.mjs` 仅作为集成测试 fixture 保留在 `apps/core/test/fixtures/`。

## [0.1.1] - 2026-12-12

小修复版本：完善聊天区交互与消息操作。

### Added

- 聊天消息操作：agent 回复支持复制整轮输出与从此处新建分支；用户消息支持新建分支、回放、编辑、复制，操作栏悬停显示。
- 协议新增 `session.fork` / `session.truncate`，支持从消息处派生新会话与截断上下文。
- 工具运行中在状态旁显示计时，完成或失败后移除。
- 输入框由单行自适应增高到最多 15 行，发送/停止按钮内嵌右下角。

### Changed

- 实时时间线按 agent 文本与工具批次交错渲染，多轮 ReAct 的工具调用按轮次分组。
- 主题切换移入设置页「外观」；设置页长文本截断，模型列表仅在配置变化时拉取。
- 消息与侧栏时间改为「刚刚 / N 分钟前 / 今天 / 昨天」相对格式；中间 agent 输出不再显示时间。

### Fixed

- 修复切换会话时流式文本串到其他会话、工具完成状态丢失与历史/实时工具卡片重复。
- 修复运行中 agent 文本与工具调用错位。
- 修复停止按钮响应延迟与长输出请求超时。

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
