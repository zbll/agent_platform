# 贡献指南

简体中文 | [English](CONTRIBUTING.en.md)

感谢你愿意参与 Agent Platform。这个项目是本地优先的桌面 agent，核心用 Bun + LangGraph，
桌面壳用 Tauri 2。开始之前请先读 [README.md](README.md) 与 [docs/architecture.md](docs/architecture.md)。

## 项目定位

本项目主要用于学习与技术研究，不代表生产级质量承诺。欢迎提交 issue 与 PR，但不保证响应时间、
评审周期或合并结果；提交前请先确认改动范围，并尽量附带测试或复现步骤。

## 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| [Bun](https://bun.sh/) | 1.4.5+ | 运行 core、测试、构建 sidecar |
| [Rust](https://rustup.rs/) | 1.100.1（见 `rust-toolchain.toml`） | 仅桌面壳需要 |
| Visual Studio Build Tools | 2022，含 C++ 工作负载 | 仅 Windows 桌面壳需要 |
| Xcode Command Line Tools | 最新版 | 仅 macOS 桌面壳需要 |
| WebView2 | Windows 11 自带 | 仅桌面壳需要 |

首次 clone 后：

```bash
bun install
bun test
bun run typecheck
```

## 常用命令

```bash
bun run core            # 启动 core WS 服务（默认 mock provider）
bun run desktop         # 启动前端 dev server（http://localhost:5173）
bun run shell           # 启动 Tauri 桌面壳（自动编译 sidecar）
bun run test            # 全部单测
bun run test:coverage   # 带覆盖率
bun run typecheck       # core + desktop 类型检查
bun run lint            # Biome 静态检查
bun run check           # typecheck + lint + test
bun run sidecar         # 编译单文件 sidecar
```

## 目录结构

- `apps/core` — agent 核心：LangGraph 图、provider、工具、沙箱、WS 服务、SQLite 持久化。
- `apps/desktop` — React 前端 + `src-tauri` 桌面壳。
- `packages/shared` — 前后端共享的类型、zod 协议与数据模型。

## 改动约定

- 代码与注释使用简体中文；标识符、协议字段、日志键名使用英文。
- 文件/模块说明用连续 `//` 行；导出函数/类/方法使用标准 JSDoc（摘要 + 必要的
  `@param` / `@returns` / `@throws`）。
- 保持最小必要改动，优先复用现有工具注册表、协议与运行时。
- 修改协议（`packages/shared/src/protocol.ts`）时同步 smoke 脚本、前端和测试。
- 新增工具时确认风险等级与沙箱边界，并补 `apps/core/test/` 下的单测。
- 改了动态 import 的第三方包后，跑一次 `bun run sidecar` 验证 `bun build --compile`。

## 提交信息

前缀必须是以下之一：

| 前缀 | 含义 |
|---|---|
| `[ADD]` | 新功能 |
| `[IMP]` | 改进现有功能 |
| `[FIX]` | 修 bug |
| `[REF]` | 重构 |
| `[REM]` | 删除 |
| `[OTH]` | 其他（文档、构建、杂项） |

正文不要包含任何 AI 署名（如 `Co-Authored-By`）。

示例：

```text
[FIX] 重启后新增配置档消失

- 配置档写入前先读取最新文件
- 补回归测试
```

## Pull Request

1. 从 `master` 切分支，保持一个 PR 只做一件事。
2. 提交前确保 `bun run check` 全绿；动了桌面壳再跑一次 `bun run shell`。
3. PR 描述写清楚：改了什么、为什么改、怎么验证。
4. 关联相关 issue；首次贡献可以直接在 issue 里认领。

## 报告安全问题

请勿公开披露漏洞，按 [SECURITY.md](SECURITY.md) 的流程私密报告。
