# Agent Platform

简体中文 | [English](README.en.md)

[![CI](https://github.com/zbll/agent_platform/actions/workflows/ci.yml/badge.svg)](https://github.com/zbll/agent_platform/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/zbll/agent_platform)](https://github.com/zbll/agent_platform/releases)

类似 Claude Code 的本地优先桌面 agent：bun + LangGraph 核心（`apps/core`）以本地 WebSocket 提供服务，
Tauri 2 薄壳（`apps/desktop`）承载 React 前端。面向通用办公与日常开发任务，模型 provider 可配置。

![界面截图](docs/assets/screenshot.png)

架构设计见 [docs/architecture.md](docs/architecture.md)，开发约定见 [AGENTS.md](AGENTS.md) 与 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 能力一览

- **对话与工具**：ReAct 循环（`agent → 审批 → 执行工具 → agent`）；工具调用按风险等级经审批放行，
  支持「拒绝 / 本次运行 / 始终允许」三选项、会话级免审批与工作区权限规则。
- **内置工具**：网页浏览与搜索、工作区文件读写、文档解析与 Word 产出、开发类工具（shell / 文件编辑 / 代码搜索 / git）。
- **多模型**：多套 provider 配置档（OpenAI 兼容、Anthropic、Ollama），模型名从 Base URL 动态拉取选择，API key 加密落盘。
- **扩展**：MCP（stdio / streamable HTTP / SSE，含项目级 `.mcp.json`）、用户自定义技能（SKILL.md，内置 AI 辅助创建技能 `create-skill`）。
- **对话体验**：Markdown 渲染、流式输出、工具卡片与 diff 预览、消息分支 / 回放 / 编辑、长会话自动压缩与 `/compact`、`/` 斜杠命令联想。
- **桌面**：Tauri 2 sidecar 架构（临时端口 + 握手 token 注入），Windows x64 与 macOS 发版脚本。

## 仓库结构

```text
apps/
  core/      agent 核心（bun + langgraph），本地 WS 服务，sidecar
  desktop/   Tauri 2 桌面壳（src-tauri，薄壳）+ React 前端（Vite）
packages/
  shared/    core 与前端共享的类型 / zod 协议 / 数据模型
```

## 快速开始

```bash
bun install        # 安装全部 workspace 依赖
bun test           # 全部单测（core 图/工具 + 前端 lib）
bun run check      # typecheck + lint + test
bun run e2e        # Playwright 端到端（首次先 bun run e2e:install）
bun run core       # 启动 core WS 服务（默认 127.0.0.1:8765；无配置档时用 mock，无需 key）
bun run desktop    # 启动前端 dev server（http://localhost:5173）
bun run shell      # 启动 Tauri 桌面壳（自动编译 sidecar；需 Rust 与平台构建依赖，见下文「桌面壳」）
bun run shell:portable # Windows 便携版（release exe + sidecar 复制到 outputs/portable/）
bun run shell:build # 打包 MSI 安装包（首次需能访问 GitHub 下载 WiX）
bun run shell:build:nsis # 打包 NSIS 安装包（需能下载/解压 NSIS）
bun run shell:mac    # 打包 macOS .app 便携 zip + .dmg（需在 macOS 上执行）
bun run outputs      # 把已有安装包收集到根目录 outputs/
```

> 桌面壳生成随机 token，并让 sidecar 监听**临时端口**（`AGENT_PORT=0`），再把实际 WS 地址与 token
> 一起注入 WebView；因此不会和本机已有的 core 抢 8765。两者默认仍共用 `~/.agent-platform/agent.db`，
> 同时运行时避免并发写。前端 dev（浏览器）仍默认连 `ws://127.0.0.1:8765`，可用 `VITE_AGENT_URL` 覆盖。

## 配置与环境变量

参数走环境变量（见 `apps/core/src/config.ts`）；更推荐在**设置页**（侧栏底部齿轮）保存，写入
`~/.agent-platform/config.toml` 并即时生效。优先级：环境变量 > 配置文件 > 默认值。

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENT_MODEL_PROVIDER` | `mock` | `mock` / `openai-compatible` / `anthropic` / `ollama` |
| `AGENT_MODEL_NAME` | `mock-default` | 模型名（如 `deepseek-chat`） |
| `AGENT_BASE_URL` | 无 | OpenAI 兼容端点等 baseURL |
| `AGENT_DB_PATH` | `~/.agent-platform/agent.db` | 会话与 checkpoint 持久化路径 |
| `AGENT_CONFIG_PATH` | `~/.agent-platform/config.toml` | 配置文件（设置页写入 provider/配置档等；API key 加密落盘 `api_key_enc`） |
| `AGENT_SKILLS_DIR` | `~/.agent-platform/skills` | 用户自定义技能（SKILL.md）扫描目录 |
| `AGENT_MCP_JSON` | `<cwd>/.mcp.json` | 项目级 MCP 配置路径；同名服务以 `config.toml` 为准 |
| `AGENT_HOST` / `AGENT_PORT` | `127.0.0.1` / `8765` | WS 服务监听地址；`AGENT_PORT=0` 表示由系统分配（桌面壳使用） |
| `AGENT_WS_TOKEN` | 无 | WS 握手 token；设置后要求客户端带同一 token（`?token=` 或 `x-agent-token` 头），由桌面壳注入。`/healthz` 始终公开 |
| `AGENT_SEARCH_PROVIDER` | 设置页（未配置时自动：有 Tavily key 用 `tavily`，否则 `bing`） | 覆盖 `web_search` 搜索源：`bing` / `tavily` |
| `TAVILY_API_KEY` | 设置页 | 覆盖设置页保存的 Tavily key（仅 `web_search` 使用） |

> 模型 API key 不从环境变量读取：在设置页对应配置档填入，以 AES-GCM 密文保存在 `config.toml`。
> 搜索配置同样在设置页「搜索」中保存（Tavily key 加密落盘）。

前端开发期还支持：`VITE_AGENT_URL`（覆盖 WS 地址）、`VITE_AGENT_TOKEN`（握手 token，对应 core 的 `AGENT_WS_TOKEN`）。

### 数据存放位置

默认都在本机 `~/.agent-platform/`（Windows 为 `C:\Users\<用户>\.agent-platform\`）：

| 文件/目录 | 内容 |
|---|---|
| `config.toml` | 当前 provider/model、配置档、MCP 服务、搜索配置；API key 以 `api_key_enc` 密文保存 |
| `secret.key` | 本地加密主密钥（AES-256-GCM，权限尽量收紧）；删除后已保存的 key 无法解密 |
| `agent.db` | SQLite：会话索引与 LangGraph checkpoint（消息、工具调用、挂起审批） |
| `skills/<name>/SKILL.md` | 用户自定义技能目录（见下文「技能」） |

前端偏好（主题、首次引导选择的默认工作区）保存在 WebView 的 localStorage；会话工作区里的文件不会集中复制，
文档产出只写在你选择的目录。可用 `AGENT_CONFIG_PATH` / `AGENT_DB_PATH` / `AGENT_SKILLS_DIR` 改路径（`AGENT_SKILLS_DIR` 见技能一节）。

## 使用指南

### 配置模型：DeepSeek 等 OpenAI 兼容端点

在**设置页 → 模型**里新建一个配置档：

- Provider 选「OpenAI 兼容（DeepSeek/豆包/通义…）」，Base URL 填 `https://api.deepseek.com`，填入 API Key（加密保存）后「保存」并「设为生效」；
- 模型名不在这里配：在聊天输入框右下角的模型下拉框里从 Base URL 拉取并选择；
- 之后在同一面板可随时增删配置档、切换生效档。豆包 / 通义 / Anthropic 同理；Ollama 选「Ollama（本地）」无需 key。

首次启动若没有任何可用 provider（或当前是 mock），会弹出**首次启动引导**，可一次填完 provider / API Key / 模型 / 默认工作区。

临时调试也可用环境变量直接启动 core（注意 key 仍需在设置页保存到某个配置档，或走下面的冒烟脚本）：

```bash
AGENT_MODEL_PROVIDER=openai-compatible \
AGENT_MODEL_NAME=deepseek-chat \
AGENT_BASE_URL=https://api.deepseek.com \
bun run core
```

### 联网搜索（web_search）

`web_search` 默认使用 Bing RSS，无需 API key；在设置页「搜索」选择 Tavily 并填入 key 后会自动改用
Tavily（环境变量 `TAVILY_API_KEY` / `AGENT_SEARCH_PROVIDER` 可临时覆盖）。工具只返回标题、链接和摘要，
需要全文时模型会继续调用 `web_fetch`。默认 Bing RSS 适合本地/个人使用；生产环境建议配置 Tavily 等正式搜索 API。

### 内置工具

工具通过协议 `tools.list` 可查；`ask_user` 之外的所有调用都会进入审批面板（低风险也不自动放行，命中会话免审批或工作区权限规则时除外）。

| 工具 | 风险 | 说明 |
|---|---|---|
| `web_fetch` | low | 抓取网页文本（DNS 解析后校验地址，逐跳重定向校验，拒绝内网/回环） |
| `web_search` | low | 联网搜索（Bing RSS 默认 / Tavily 可选） |
| `file_list` / `file_read` | medium | 列出 / 读取工作区内文件（路径经工作区沙箱校验） |
| `write_memo` | medium | 写入工作区内文本文件（父目录自动创建） |
| `doc_read` | low | 本地解析 pdf / docx / xlsx / pptx 文本 |
| `doc_transform` | medium | 把改写/翻译/汇总结果产出为工作区文档（Word 结构化排版，也支持 md/txt） |
| `ask_user` | low | 向用户提出澄清问题并等待回答（走 interrupt 通道） |
| `create_skill` | medium | 把模型写好的 SKILL.md 落盘为新技能（见「技能」） |
| `shell_run` / `file_edit` / `grep` / `glob` / `git_*` | — | 开发类工具，见下节 |
| 自定义技能 `skill_<name>` | low | 调用时返回该技能手册正文（见「技能」） |
| MCP 工具 `服务名_工具名` | 默认 medium | 由已连接的 MCP server 拉平注册（见「扩展工具」） |

### 开发工具与工作区权限

面向开发场景的工具：

| 工具 | 风险 | 说明 |
|---|---|---|
| `shell_run` | high | 在工作区内以系统 shell 执行命令（`/bin/sh -c` 或 `cmd /c`，不经 `shell: true`）；cwd 限工作区，超时默认 60s（上限 120s），stdout/stderr 各截断 32KB；子进程环境会剔除键名疑似密钥的变量 |
| `file_edit` | medium | 把文件里的 `old_string` 精准替换为 `new_string`（要求唯一匹配，或 `replace_all=true`）；保留 CRLF 换行；审批前展示 unified diff 预览 |
| `grep` / `glob` | low | 按正则搜索内容（`files_with_matches` / `content` 两种模式，`glob` 过滤文件名，默认返回 100 条，可调至 500）/ 按通配查找文件（最多 500 条）；纯 JS 实现，忽略 `.git`、`node_modules` 等目录 |
| `git_status` / `git_diff` / `git_log` | low | 封装 git 只读查询 |
| `git_commit` / `git_branch` | high | 封装 git 写入（`git_commit` 不自动 `add -A`，只提交指定/已暂存文件；`git_branch` 的 list 动作降为 low） |

规则型工具（`shell_run`、`file_edit`、`git_commit`、`git_branch`）审批时逐个给出 **拒绝 / 本次运行 / 始终允许** 三个选项；
「始终允许」会把规则写入工作区 `.agent/settings.local.json` 的 `permissions.allow`，之后命中规则的调用直接放行：

```json
{
  "permissions": {
    "allow": ["Bash(git status:*)", "Bash(echo hello-from-shell:*)", "file_edit"]
  }
}
```

规则语法沿用 Claude Code 风格：`ToolName` 整工具放行；`ToolName(spec)` 中 `spec` 以 `:*` 结尾为前缀匹配（`Bash(git status:*)` 匹配 `git status` 及其后续参数），否则精确匹配；`Bash` 是 `shell_run` 的别名（另有 `Edit`/`Read`/`Grep`/`Glob` 别名）。「始终允许」写入的前缀取命令前两个 token（如 `git status -s` → `Bash(git status:*)`）。
注意前缀匹配只做空白归一化、不做 shell 解析（`git status && rm -rf /` 会命中 `Bash(git:*)`）——请只在确信该命令前缀安全时使用。`shell_run` 以当前用户权限运行，无法阻止命令访问工作区外的文件，由你在审批时把关。

### 技能（skill）

技能是一份可复用的操作手册（`SKILL.md`），用来沉淀固定工作流程。用户技能放在
`~/.agent-platform/skills/<name>/SKILL.md`（`AGENT_SKILLS_DIR` 可覆盖），每个技能注册成一个轻量工具
`skill_<name>`：常驻上下文的只有一句 description，模型调用时才把全文放进上下文。

`SKILL.md` 以 YAML frontmatter 开头，`name`（小写字母/数字/连字符，1–64 字符，须与目录名一致）与
`description`（写做什么 + 什么时候用，是模型触发的唯一依据）为必填，正文写步骤与产出格式：

```markdown
---
name: weekly-report
description: 按团队模板整理本周工作。当用户要求写周报、整理本周进展时使用。
---

# 周报流程
...
```

两种创建方式：

- **设置页 → 技能**：可视化新建 / 编辑 / 删除（列表里带「内置」标记的只读，不可修改）；
- **对话里让 AI 辅助创建**：模型调用内置技能 `create-skill` 按指引澄清需求并写好 `SKILL.md`，再调 `create_skill` 工具（medium 风险，走审批）落盘。

### 扩展工具（MCP）

在 `config.toml` 里声明任意 MCP server，core 启动时自动拉取其工具进注册表
（命名 `服务名_工具名`，风险默认 medium 走审批）。支持 `stdio`、`http`（streamable HTTP）
与 `sse` 三种传输。示例（stdio 需要目标机器上已安装 Node）：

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

`command` 按 PATH 查找。也可以在**设置页**「MCP 服务」区块增删/编辑、选择传输方式、启用/停用并「保存 MCP 并重连」（写入同一 `config.toml`）。

项目级配置沿用 Claude Code 的 `.mcp.json`（`mcpServers` 映射），默认读取进程工作目录下的 `.mcp.json`，也可用 `AGENT_MCP_JSON` 指定路径。同名的 `config.toml` 配置优先；未修改的项目级服务不会复制进用户配置，在设置页修改后会写入 `config.toml` 覆盖。`.mcp.json` 里的 `${VAR}` 会用环境变量展开。

`mcp.list` 可查各 server 连接状态与来源（`config` / `project`）。请求头与 stdio `env` 目前明文保存在 `config.toml`，请避免把长期密钥写进共享配置。

### 长会话与手动压缩

上下文接近模型窗口上限时，core 会自动把较早消息总结为摘要（模型只看摘要 + 最近消息，完整历史仍在本地）。
也可以在聊天框输入 `/compact` 立即压缩，保留最近几轮对话；压缩期间会显示进度并暂时禁用输入，会话运行中或等待审批时不可用。压缩完成后，会话里会按压缩时间留下一条“上下文已压缩”的系统记录，之后的新消息排在它后面。
压缩会调用当前模型生成摘要，因此会消耗一次 token；没有可压缩的历史时会提示。

输入框里键入 `/` 会弹出本地命令联想（目前含 `/compact`）；技能不是斜杠命令，而是由模型按 description 自行决定调用。

## 开发与调试

### 冒烟脚本

```bash
# mock 闭环（无需网络；先运行 bun run core，再另开终端执行）
bun --cwd apps/core script/smoke.mjs
# 真实 provider 端到端（该开发脚本直接从 AGENT_API_KEY 环境变量取 key，仅用于本次运行）
AGENT_MODEL_PROVIDER=openai-compatible AGENT_MODEL_NAME=deepseek-chat \
AGENT_BASE_URL=https://api.deepseek.com AGENT_API_KEY=sk-xxxx \
bun --cwd apps/core script/deepseek-smoke.ts
```

## 桌面壳与发版

需要 Rust（版本见 `rust-toolchain.toml`，当前 1.100.1；Windows 另需 Visual Studio Build Tools 的 C++ 工作负载，
WebView2 Win11 自带；macOS 需 Xcode Command Line Tools）。

```bash
bun run shell           # tauri dev：先编译 sidecar，再起 Vite 与 Tauri 窗口
bun run shell:portable  # 便携版：编译 release exe 并把 sidecar 放到 outputs/portable/
bun run shell:build     # MSI 安装包（需能访问 GitHub 下载 WiX）
bun run shell:build:nsis # NSIS 安装包（需能下载/解压 NSIS，受限网络见下方镜像）
```

发版时 Windows x64 三类产物与 macOS 两类产物都要构建并上传到同一个 Release（各自在对应平台上构建）。

Windows x64：

```bash
bun run shell:portable    # 便携版：outputs/portable/ 得到 agent-platform.exe 与 agent-core.exe，打成 agent-platform-<ver>-windows-x64-portable.zip
bun run shell:build       # MSI
bun run shell:build:nsis  # NSIS setup.exe
```

macOS（在 macOS 上执行，默认当前机器架构）：

```bash
bun run shell:mac         # .dmg + agent-platform-<ver>-macos-<arm64|x64>.zip（由脚本自动打进 zip）
MAC_TARGET=x86_64-apple-darwin bun run shell:mac  # 在 Apple Silicon 上交叉构建 Intel 版（需 rustup target add）
```

产物统一收集到 `outputs/`；Windows 与 macOS 产物都上传到该 Release。上传前核对文件名版本号，并计算各产物的 SHA256；不要带上一版本残留的安装包。
未配置 Developer ID 证书时 macOS 产物为 ad-hoc 签名，首次启动需右键「打开」（或 `xattr -dr com.apple.quarantine`）。

壳侧流程（`apps/desktop/src-tauri/src/lib.rs`）：生成随机 token → 以 sidecar 拉起
`agent-core`（`AGENT_WS_TOKEN` 走环境变量、`AGENT_PORT=0` 用系统分配端口）→ 从 sidecar
输出的 `[core] ws://host:port` 读出实际地址 → 用 `initialization_script` 把
`window.__AGENT_WS_URL__` 与 `window.__AGENT_WS_TOKEN__` 注入 WebView → 退出时终止子进程。
sidecar 由 `apps/desktop/script/prepare-sidecar.mjs` 编译并按 `<name>-<target-triple>`
复制到 `src-tauri/binaries/`（Tauri 的 externalBin 约定）。

> 首次 `bun run shell:build` 会从 GitHub 下载 WiX 打包工具；受限网络下可能失败。
> 此时可用 `bunx tauri build --no-bundle` 产出 release exe，再把
> `src-tauri/binaries/agent-core-<triple>[.exe]` 复制为 exe 同目录的 `agent-core[.exe]`，按便携版运行。
> 构建 NSIS 安装包（`bun run shell:build:nsis`）时还会下载 NSIS；也可让 bundler 走 GitHub 镜像：
>
> ```bash
> TAURI_BUNDLER_TOOLS_GITHUB_MIRROR_TEMPLATE="https://<镜像>/https://github.com/<owner>/<repo>/releases/download/<version>/<asset>" \
>   bun run shell:build:nsis
> # 或只给镜像基址（bundler 会把完整 GitHub 地址拼进 path）
> TAURI_BUNDLER_TOOLS_GITHUB_MIRROR="https://<镜像>/" bun run shell:build:nsis
> ```
>
> 安装包产物在 `apps/desktop/src-tauri/target/release/bundle/msi/`（NSIS 在 `bundle/nsis/`）。
> 构建脚本会自动复制到仓库根目录 `outputs/`（已 gitignore）；只收集现有产物可运行 `bun run outputs`。
> 若 NSIS 解压中断留下残缺缓存（例如被杀软拦截），删除 Tauri 缓存目录下的 `nsis-3.13` 后重试。
>
> 安装包验收（干净 Windows，未安装 Bun/Rust）：
> 1. 运行 MSI 安装包并从开始菜单启动；
> 2. 新建会话发送「帮我记录今天的工作」，批准后工作区生成 `note.md`；
> 3. 关窗后任务管理器无残留 `agent-core.exe`；
> 4. 重启应用并打开该会话，仍挂起的审批应直接弹出审批面板。
>
> 同类网络受限时：rustup 可改用 TUNA 等镜像；cargo 遇到 schannel TLS 握手失败可设
> `CARGO_HTTP_CHECK_REVOKE=false`（或写入 `~/.cargo/config.toml` 的 `[http] check-revoke = false`）。

### 构建 sidecar（独立调试）

```bash
bun run sidecar        # 产出 apps/core/dist/agent-core(.exe)
```

产物是 `bun build --compile` 的无依赖单文件可执行，供 Tauri 壳以 sidecar 方式拉起。
实跑可用环境变量隔离配置与数据库，并注入握手 token：

```bash
AGENT_CONFIG_PATH=/tmp/ap/config.toml AGENT_DB_PATH=/tmp/ap/agent.db \
AGENT_WS_TOKEN=your-token ./apps/core/dist/agent-core
```

前端开发期如需 token，设置 `VITE_AGENT_TOKEN`；桌面壳会把同一 token 与 sidecar 地址分别注入
`window.__AGENT_WS_TOKEN__` / `window.__AGENT_WS_URL__`。注意 MCP server 的 `command` 仍按 PATH
查找（如 `bun`），随壳分发时需改为随包携带的运行时或绝对路径。

## 里程碑

- [x] M1 workspace + shared 协议
- [x] M1 langgraph ReAct 图：agent → 审批(interrupt) → 执行工具 循环
- [x] M1 WebSocket JSON-RPC 服务：会话 / 发起 / 审批恢复
- [x] M2 真实 provider 接入（OpenAI 兼容已用 DeepSeek 验证；anthropic / ollama 已实现待验）
- [x] M2 bun:sqlite 持久化 checkpointer + 会话索引（跨重启可恢复）
- [x] M2 配置文件化（config.toml：provider 可经前端设置页保存并即时生效；API key 加密落盘 `api_key_enc`）
- [x] M2 MCP 集成 v1（stdio / http / sse：`[mcp.servers]` 与项目级 `.mcp.json` + 设置页增删改与启用/停用，远端工具拉平进注册表）
- [x] M2 web_search（Bing RSS 默认，无需 key；Tavily 可选）
- [x] M3 前端 UI 骨架（会话 / 聊天流 / 工具卡片 / 审批抽屉 / 设置页）
- [x] M4 澄清（`ask_user`，独立 ask 节点 interrupt）+ 会话级免审批（按工具名）
- [x] M4 多套 provider 配置档（列表切换）+ 模型名在聊天输入框右下角从 Base URL 动态拉取选择
- [x] M4 MCP 服务启用/停用
- [x] M3 前置：sidecar 单文件编译 + WS 握手 token 鉴权
- [x] M3 Tauri 2 桌面壳：sidecar 启动 / 临时端口 / token 与 URL 注入 / 退出回收
- [x] M4 文档工具（`doc_read` / `doc_transform`）与首次启动引导
- [x] M4 长会话自动压缩 + `/compact` 手动压缩（压缩记录按触发位置展示）
- [x] M5 0.2.0 发布：Windows x64 便携版 / MSI / NSIS
- [x] M5 macOS 发版产物：`bun run shell:mac` 产出 .dmg 与 .app 便携 zip
- [x] 技能（skill）动态加载 + 内置 `create-skill` AI 辅助创建
- [x] 开发能力：`shell_run` / `file_edit` / `grep` / `glob` / git 工具 + 工作区权限规则 + diff 预览
- [ ] M3 剩余：干净机器安装包验收（MSI 与 NSIS 已产出）
- [ ] M5 剩余：代码签名、自动更新、macOS/Linux 实机验收

## 反馈与问题

- 欢迎通过 GitHub issue 反馈问题与建议，也欢迎提交 PR；开发环境与提交约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)。
- 安全漏洞请按 [SECURITY.md](SECURITY.md) 私密报告，不要公开 issue。

## 免责声明

本项目仅用于个人学习与技术研究，不是生产级软件，也不提供任何形式的可用性、正确性或稳定性保证。软件及其产出物（包括但不限于生成的代码、文本、文件、工具调用结果）均按“现状”提供，可能存在错误或遗漏；因使用本项目或其产出物造成的任何直接或间接损失，作者不承担责任。使用时请自行评估风险，并遵守相关法律法规与第三方服务条款。

## 许可证

[MIT](LICENSE) © 2026 zbll
