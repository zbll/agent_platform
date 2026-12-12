# Agent Platform

类似 Claude Code 的通用办公 agent 桌面应用。

架构设计见 [docs/architecture.md](docs/architecture.md)。

## 仓库结构

```text
apps/
  core/      agent 核心（bun + langgraph），本地 WS 服务，sidecar
  desktop/   Tauri 桌面壳（M3 再建）
packages/
  shared/    core 与前端共享的类型 / zod 协议 / 数据模型
```

## 快速开始（骨架阶段）

```bash
bun install        # 安装全部 workspace 依赖
bun test           # 运行测试（core 里的图/工具单测）
bun run core       # 启动 core WS 服务（默认 127.0.0.1:8765，provider=mock 无需 key）
bun run desktop    # 启动前端 dev server（http://localhost:5173）
```

参数走环境变量（见 `apps/core/src/config.ts`）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENT_MODEL_PROVIDER` | `mock` | `mock` / `openai-compatible` / `anthropic` / `ollama` |
| `AGENT_MODEL_NAME` | `mock-default` | 模型名（如 `deepseek-chat`） |
| `AGENT_BASE_URL` | 无 | OpenAI 兼容端点等 baseURL |
| `AGENT_DB_PATH` | `~/.agent-platform/agent.db` | 会话与 checkpoint 持久化路径 |
| `AGENT_CONFIG_PATH` | `~/.agent-platform/config.toml` | 配置文件（设置页写入 provider/配置档等；API key 加密落盘 `api_key_enc`） |
| `AGENT_HOST` / `AGENT_PORT` | `127.0.0.1` / `8765` | WS 服务监听地址 |
| `AGENT_WS_TOKEN` | 无 | WS 握手 token；设置后要求客户端带同一 token（`?token=` 或 `x-agent-token` 头），由桌面壳注入。`/healthz` 始终公开 |

> API key 不再从环境变量读取：在设置页对应配置档填入，以 AES-GCM 密文保存在 `config.toml`。

### 接入 DeepSeek（OpenAI 兼容端点）

```bash
AGENT_MODEL_PROVIDER=openai-compatible \
AGENT_MODEL_NAME=deepseek-chat \
AGENT_BASE_URL=https://api.deepseek.com \
bun run core
```

启动后在前端**设置页**对应配置档填入 API Key（加密保存）即可。

同法可指向豆包 / 通义 / Ollama（`provider=ollama` 不需要 key）。

> 推荐不碰环境变量：在前端**设置页**（侧栏底部齿轮）配置 provider / Base URL 并填入 API Key，
> 保存后写入 `~/.agent-platform/config.toml`（key 以 AES-GCM 密文存 `api_key_enc`）并即时生效；
> 优先级 环境变量(provider/model/base_url) > 配置文件 > 默认值。

### 扩展工具（MCP，v1 stdio）

在 `config.toml` 里声明要连接的 MCP server，core 启动时自动拉取其工具进注册表
（命名 `服务名_工具名`，如 `echo_echo`；风险默认 medium 走审批）。示例（可用仓库自带的 echo server 验证）：

```toml
[mcp.servers.echo]
type = "stdio"
command = "bun"
args = ["run", "--cwd", "apps/core", "script/mcp-echo.mjs"]
```

`mcp.list` 可查各 server 连接状态；也可以直接在**设置页**「MCP 服务」区块增删/编辑、启用/停用并「保存 MCP 并重连」（写入同一 `config.toml`）。`.mcp.json` 沿用与 http/sse 传输为后续版本。

### 冒烟脚本

```bash
# mock 闭环（无需网络）
bun script/smoke.mjs
# 真实 provider 端到端（该开发脚本直接从 AGENT_API_KEY 环境变量取 key）
AGENT_MODEL_PROVIDER=openai-compatible AGENT_MODEL_NAME=deepseek-chat \
AGENT_BASE_URL=https://api.deepseek.com AGENT_API_KEY=sk-xxxx \
bun script/deepseek-smoke.ts
```

### 构建 sidecar（M3 前置）

```bash
bun run sidecar        # 产出 apps/core/dist/agent-core(.exe)
```

产物是 `bun build --compile` 的无依赖单文件可执行，供 Tauri 壳以 sidecar 方式拉起。
实跑可用环境变量隔离配置与数据库，并注入握手 token：

```bash
AGENT_CONFIG_PATH=/tmp/ap/config.toml AGENT_DB_PATH=/tmp/ap/agent.db \
AGENT_WS_TOKEN=your-token ./apps/core/dist/agent-core
```

前端开发期如需 token，设置 `VITE_AGENT_TOKEN`；桌面壳后续把同一 token 注入 WebView 的
`window.__AGENT_WS_TOKEN__`。注意 MCP server 的 `command` 仍按 PATH 查找（如 `bun`），
随壳分发时需改为随包携带的运行时或绝对路径。

## 里程碑

- [x] M1 workspace + shared 协议
- [x] M1 langgraph ReAct 图：agent → 审批(interrupt) → 执行工具 循环
- [x] M1 WebSocket JSON-RPC 服务：会话 / 发起 / 审批恢复
- [x] M2 真实 provider 接入（OpenAI 兼容已用 DeepSeek 验证；anthropic / ollama 已实现待验）
- [x] M2 bun:sqlite 持久化 checkpointer + 会话索引（跨重启可恢复）
- [x] M2 配置文件化（config.toml：provider 可经前端设置页保存并即时生效；API key 加密落盘 `api_key_enc`）
- [x] M2 MCP 集成 v1（stdio：`[mcp.servers]` 配置 + 设置页增删改与启用/停用，远端工具拉平进注册表；http/sse 后续）
- [x] M3 前端 UI 骨架（会话 / 聊天流 / 工具卡片 / 审批抽屉 / 设置页）
- [x] M4 澄清（`ask_user`，独立 ask 节点 interrupt）+ 会话级免审批（按工具名）
- [x] M4 多套 provider 配置档（列表切换）+ 模型名在聊天输入框右下角从 Base URL 动态拉取选择
- [x] M4 MCP 服务启用/停用
- [x] M3 前置：sidecar 单文件编译 + WS 握手 token 鉴权
- [ ] M3 剩余：Tauri 桌面壳 + sidecar 打包链路（壳启动/监督、token 注入 WebView）
- [ ] M4 剩余：MCP http/sse 与 `.mcp.json` 沿用