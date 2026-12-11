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
bun run core       # 启动 core WS 服务（默认 127.0.0.1:8765）
```

参数走环境变量：`AGENT_MODEL_PROVIDER`（骨架内置 `mock`）、`AGENT_PORT` 等，见
`apps/core/src/config.ts`。

## M1 里程碑（当前）

- [x] workspace + shared 协议
- [x] langgraph ReAct 图：agent → 审批 → 执行工具 循环
- [x] mock 模型（无需 key，可触发工具调用，用于验证闭环）
- [x] WebSocket JSON-RPC 服务：会话 / 发起 / 审批恢复
- [ ] 真实 provider 接入（M2）
- [ ] bun:sqlite 持久化 checkpointer（M2）
- [ ] 桌面壳 + 前端 UI（M3）