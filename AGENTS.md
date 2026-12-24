# AGENTS.md

面向 AI 编程助手（Claude Code / Cursor / Copilot 等）的快速上手文档。技术细节与设计背景见 [docs/architecture.md](docs/architecture.md)。

## 项目是什么

类似 Claude Code 的**通用办公 agent 桌面应用**。核心是一个跑在 bun 上的 langgraph agent（`apps/core`），通过本地 WebSocket 对外提供服务；桌面壳在 `apps/desktop/src-tauri`（Tauri 2，薄壳）。

当前进度：0.2.0 已发布（Windows x64 便携版 + MSI + NSIS）。M1/M2 与 M3/M4 已完成：ReAct 审批循环、多 provider、sqlite 持久化、config.toml、MCP stdio/http/sse 与 `.mcp.json`、web_search、doc_read/doc_transform、首次启动引导、长会话自动压缩与 `/compact`。已在 master 合入（未发版）：技能体系（`skill_<name>`、设置页「技能」面板、内置 `create-skill` + `create_skill`）与开发类工具（`shell_run`、`file_edit`、`grep`/`glob`、git 封装、工作区权限规则 `.agent/settings.local.json` 与审批三选项 + diff 预览）。剩余：代码签名与自动更新、macOS/Linux 实机验收、anthropic/ollama 实测。

## 快速命令

```bash
bun install
bun test                  # 全部单测（bun:test；core 在 apps/core/test，前端 lib 在 apps/desktop/test）
bun run check             # typecheck + biome lint + bun test
bun run e2e               # Playwright 端到端（首次先 bun run e2e:install）
bunx tsc --noEmit -p apps/core/tsconfig.json   # 类型检查
bunx tsc --noEmit -p apps/desktop/tsconfig.json # 前端类型检查
AGENT_DB_PATH=:memory: bun run core           # 启动 WS 服务（默认 mock provider）
bun run desktop           # 启动前端 dev server（apps/desktop，默认 5173）
bun run shell             # 启动 Tauri 桌面壳（需 Rust + MSVC Build Tools）
bun run shell:portable    # 打包便携版 exe（自动编译 sidecar 并放到 exe 同目录）
bun run shell:build       # 打包 MSI 安装包（需 GitHub 下载 WiX）
bun run shell:build:nsis  # 打包 NSIS 安装包（需能下载/解压 NSIS）
bun run shell:mac         # 打包 macOS .app 便携 zip + .dmg（需在 macOS 上执行）
bun run outputs           # 把已有安装包收集到根目录 outputs/
bun run sidecar           # 编译 core 为单文件 sidecar（apps/core/dist/agent-core）
bun --cwd apps/core script/smoke.mjs             # mock 审批闭环冒烟
```

## 发版

每个版本必须产出 Windows x64 三类产物与 macOS 两类产物，全部上传到同一个 GitHub Release，缺一不可。

Windows x64（在 Windows 上执行）：

```bash
bun run shell:portable    # 便携版 exe + sidecar；两个 exe 打成 agent-platform-<ver>-windows-x64-portable.zip
bun run shell:build       # MSI 安装包
bun run shell:build:nsis  # NSIS setup.exe
```

macOS（在 macOS 上执行，默认当前机器架构）：

```bash
bun run shell:mac                                 # .dmg + agent-platform-<ver>-macos-<arm64|x64>.zip
MAC_TARGET=x86_64-apple-darwin bun run shell:mac  # 在 Apple Silicon 上交叉构建 Intel 版（需先 rustup target add）
```

- 产物统一收集到仓库根目录 `outputs/`；Windows 与 macOS 产物都要上传，只上传版本号与本次版本一致的产物，不要带上一版残留。
- 计算各产物（含 macOS 的 `.dmg` 与 `.app` zip）的 SHA256，连同版本说明一起上传到同一个 GitHub Release。
- 未配置 Developer ID 证书时 macOS 产物为 ad-hoc 签名，首次启动需右键「打开」（或 `xattr -dr com.apple.quarantine`）。
- 版本号需同步：根 `package.json`、`apps/core`、`apps/desktop`、`packages/shared`、`tauri.conf.json`、`Cargo.toml`，再跑 `bun install` 更新 `bun.lock`。

provider 默认由环境变量配置：`AGENT_MODEL_PROVIDER`（mock/openai-compatible/anthropic/ollama）、`AGENT_MODEL_NAME`、`AGENT_BASE_URL`、`AGENT_DB_PATH`。也可在前端**设置页**保存到 `~/.agent-platform/config.toml`（优先级 环境变量 > 配置文件 > 默认值）。API key 不再从环境变量读取，改为在设置页填入、**加密落盘**（AES-GCM 存 `api_key_enc`，主密钥在 `~/.agent-platform/secret.key`）。联网搜索同样在设置页「搜索」配置（`[search]`；Tavily key 加密存 `api_key_enc`），环境变量 `AGENT_SEARCH_PROVIDER` / `TAVILY_API_KEY` 可覆盖。`AGENT_WS_TOKEN` 设置后 WS 握手需带同一 token（查询参数或 `x-agent-token` 头），供桌面壳注入；未设置时不校验（本机开发）。

## 架构核心

- **图**（`apps/core/src/agent/graph.ts`）：`agent → approve → execute_tools → agent` ReAct 循环（含 `ask` 澄清分支）。
  - `agent` 让绑定工具后的模型生成回复或 `tool_calls`；
  - `approve` 用 `interrupt(pendingAction)` 挂起，把审批内容经 `__interrupt__` 事件发出，等待 `Command({ resume: decision })` 恢复；免审批来源有两层：会话级（config 里的 `EXEMPT_TOOLS_KEY`，按工具名）与**工作区权限规则**（`<工作区>/.agent/settings.local.json` 的 `permissions.allow`，Claude Code 风格 `ToolName(spec)`，`spec` 以 `:*` 结尾为前缀匹配，`Bash` 等别名映射到本平台工具名），命中即直接放行、不挂起并写 annotate `工作区权限允许：<规则>`；
  - `ask` 处理 `ask_user` 调用：`interrupt({kind:"ask_user",...})` 挂起，resume 值为回答文本，回填成 `ToolMessage` 后回 agent；
  - `execute_tools` 执行**已批准**的调用（自实现，未用 langgraph `ToolNode`，因为要按审批结果过滤）。
- **状态**（`apps/core/src/agent/state.ts`）：`messages` / `pendingCalls` / `approved` / `meta` / `summary` / `summaryCount` / `compactions` / `context`。挂起中的审批**不在 state 里**（interrupt 挂起时节点尚未 return，写不进 checkpoint），一律通过事件传达。
- **运行时**（`apps/core/src/server/runtime.ts`）：会话生命周期 + 图运行，产出事件流，不依赖传输层。配置档/Key 拆在 `profileStore.ts` + `configService.ts`，MCP 连接在 `mcpService.ts`，模型窗口缓存在 `modelContextCache.ts`，消息序列化在 `serialize.ts`。
- **服务**（`apps/core/src/server/server.ts`）：Bun WebSocket，JSON-RPC 协议（`packages/shared/src/protocol.ts`，zod 校验）；设置 `AGENT_WS_TOKEN` 时握手校验 token（`?token=` / `x-agent-token`，常量时间比较），`/healthz` 保持公开：
  - 客户端 → 服务端：`session.create/list/get/pending/update/delete`、`session.fork`、`session.truncate`、`context.get`、`session.compact`、`tools.list`、`run.invoke`、`run.resume`、`run.cancel`、`config.get`、`config.check`、`config.saveProfiles`、`config.activate`、`config.getSearch`、`config.saveSearch`、`models.list`、`mcp.list`、`mcp.set`、`skill.list`、`skill.get`、`skill.create`、`skill.delete`
  - 服务端 → 客户端事件：`token` / `state` / `tool` / `interrupt` / `done` / `error`
- **工具**（`apps/core/src/tools/registry.ts`）：注册表 + 风险等级。**内置工具副作用注册**需显式 `import "../tools/registerBuiltins"`（在 graph.ts 顶部；测试里也要 import，否则 listTools 为空）。已内置：`web_fetch`、`web_search`（Bing RSS 默认，Tavily 可设置页配置、环境变量覆盖）、`write_memo`、`file_list`、`file_read`、`doc_read`（pdf/docx/xlsx/pptx 本地解析）、`doc_transform`（结构化 Word：标题/署名/正文/小节/列表/注脚/表格/图片/页眉页脚页码，中文办公排版；也支持 md/txt）、`ask_user`（澄清，`ask` 节点接管，`run` 不会被调用）、`create_skill`（把模型写好的 SKILL.md 落盘成新技能，risk medium 走审批），以及**开发类工具**：`shell_run`（risk high，在工作区内以系统 shell 执行命令：`/bin/sh -c` / `cmd /c`，不经 `shell: true`；cwd 经 `resolveInWorkspace`；子进程 env 剔除键名含 KEY/TOKEN/SECRET/PASSWORD/CREDENTIAL 的变量；超时默认 60s 上限 120s；stdout/stderr 各截 32KB；非 0 退出/超时结果以「执行失败」开头）、`file_edit`（risk medium，old_string→new_string 精准替换，要求唯一匹配或 `replace_all`，保留 CRLF/LF，返回纯文本 diff；`preview` 钩子算 unified diff 给审批卡片）、`grep` / `glob`（risk low，纯 JS 实现不依赖 ripgrep；共用 `tools/workspaceWalk.ts` 遍历，忽略 `.git`/`node_modules` 等目录、跳过符号链接、单文件 1MB/5000 文件上限）、git 封装工具（`tools/builtin/git.ts`，`Bun.spawn(["git", ...])` 不经 shell、cwd 固定工作区根：`git_status`/`git_diff`/`git_log` 为 low，`git_commit`（`git add -- <files>` 后 `commit -m`，不自动 `add -A`）/`git_branch`（create/switch）为 high，`git_branch(list)` 经 `evaluateToolCall` 参数级降为 low）；**审批三选项与 diff 预览**：`RegisteredTool.preview?` 钩子由 `approvalNode` 调用，结果填 `PendingToolCall.diff`；「始终允许」经 `ApprovalDecision.alwaysRules` 在 `runtime.resume()` 写入 `.agent/settings.local.json`（规则前缀取 shell 命令前两个 token，如 `Bash(git status:*)`；非 shell 工具写整工具规则）；MCP 远端工具经 `mcp/manager.ts`（stdio / streamable HTTP / SSE；`[mcp.servers]` 与项目级 `.mcp.json`，设置页可增删改、保存即重连）拉平注册，命名 `服务名_工具名`。**技能（skill）**经 `skills/manager.ts`：扫描 `~/.agent-platform/skills/<name>/SKILL.md`（对齐 Agent Skills 开放规范：frontmatter 写 `name` + `description`（写「做什么 + 什么时候用」，是触发的唯一依据），可另带 `when_to_use` 扩展；name 规则 1–64 字符、仅小写字母/数字/连字符、无首尾/连续连字符、与目录名一致），把每份操作手册注册成轻量工具 `skill_<name>`（risk low，调用时返回手册正文）；常驻上下文的只有一行 description，全文只在被调用后进入对话流（受会话压缩覆盖）。增删走 `skill.create`/`skill.delete` 后重建图热加载（落盘前 `validateSkillContent` 校验 name 一致与 description ≤1024；当前只支持 SKILL.md 单文件，暂不拆分 scripts/references/assets）；设置页「技能」面板可可视化创建/编辑/删除。**内置技能**（`skills/builtin.ts`，随代码分发、只读、名字保留）目前有 `create-skill`：一份"如何写技能"的元手册，用户想在对话里创建新技能时模型调用它，按指引澄清需求、写 SKILL.md，最终调 **`create_skill` 工具**（`tools/builtin/createSkill.ts`，risk medium 走审批，经 `config.configurable` 的 `createSkill` 回调落盘并热注册）。沙箱（`tools/sandbox.ts`）：工作区路径白名单（解析真实路径，拒绝符号链接/junction 逃逸）、SSRF 地址黑名单（DNS 解析后校验，`web_fetch` 逐跳校验重定向）。已知边界：`shell_run` 的命令以当前用户权限运行，无法阻止其读取工作区外文件（由审批把关）；审批面板中规则型调用（shell_run / file_edit / git_commit / git_branch）逐个给「拒绝 / 本次运行 / 始终允许」三按钮，并展示命令全文或彩色 unified diff（`components/DiffView.tsx`），其余工具保持批量 checkbox + 本会话免审批。
- **持久化**：`apps/core/src/store/checkpointer.ts`（bun:sqlite 自实现 langgraph checkpointer）+ `sessions.ts`（会话索引）/ `db.ts`（打开数据库，支持 `:memory:`）。长会话压缩在 `agent/compaction.ts`：超过模型窗口 75% 时生成 `summary`，模型只接收摘要 + 最近消息；`/compact` 走 `session.compact` 手动压缩，压缩事件写入 `compactions` 通道，会话回放按事件位置插入 `system` 记录。
- **前端**（`apps/desktop/src`）：设置页左右分栏（模型 / 搜索 / MCP / 技能 / 外观），模型面板管理多套 provider 配置档并「设为生效」，搜索面板配置 Bing/Tavily 与加密保存 Tavily key，技能面板可视化创建/编辑/删除技能；首次启动在没有可用 provider 时弹出引导（provider / Key / 模型 / 默认工作区），保存后直接建会话；新建会话弹窗预填默认工作区。模型名不在设置里，改在聊天输入框右下角从当前档 Base URL 拉取选择；设置相关组件拆在 `components/settings/`。mock 仅后端离线测试用，设置页不再提供。聊天区 assistant 消息按 Markdown 渲染；工具调用与结果按 `toolCallId` 合并成内联的单行卡片，连续调用折叠为「调用 N 个工具」分组，展开看输入/输出原文（失败自动展开）；运行中由 `phase` 显示"思考中/执行工具/等待审批"；用户消息与 agent 最终答复显示时间（中间的工具调用/分步输出不算一次对话）；模型下拉框右侧的上下文占用由 `context.get` 估算（消息/工具/系统提示分类）；窗口优先用 `models.list` 返回的 `context_window`，缺失时按模型名推断。实时时间线按 agent 文本与工具批次交错渲染，多轮工具调用按轮次分组；工具运行中在状态旁计时；用户消息与最终答复底部悬停显示时间及复制/新建分支/回放/编辑操作（`session.fork` / `session.truncate` 支撑）；输入框从一行自适应到最多 15 行；`/compact` 期间显示进度并禁用输入，压缩记录按触发位置显示在会话中。
- **桌面壳**（`apps/desktop/src-tauri`）：Tauri 2 薄壳，`lib.rs` 生成 token、以 `AGENT_PORT=0` 拉起 sidecar、解析其实际 WS 地址后注入 WebView（`__AGENT_WS_URL__` / `__AGENT_WS_TOKEN__`），退出时回收子进程；构建脚本见 `apps/desktop/script/prepare-sidecar.mjs` 与 `package.json` 的 `dev:shell` / `build:shell`。

## 关键技术约束（踩过的坑，务必备照执行）

1. **版本必须同代**：`@langchain/langgraph`（^1.7.x）与 `@langchain/core`（^1.x）必须同时代。langgraph 0.2.x 只认 core <0.4，混装会触发 bun peer 警告。改任意一个都要检查另一个。
2. **`graph.stream()` 在 bun 上要先 `await`**：它返回 Promise，`await` 后才可 `for await`。非法输入（如 `stream(undefined)`）抛 `EmptyInputError`。
3. **不用官方 `@langchain/langgraph-checkpoint-sqlite`**：依赖 `better-sqlite3`（native addon，bun 下安装编译失败）；`node:sqlite` 在 bun 上也 resolve 不了。用它那套的直接等价的 `bun:sqlite` 自实现（已存在，沿用）。
4. **bun:sqlite 的类是 `Database`**，不是 Node 的 `DatabaseSync`。
5. **ESM 循环依赖坑**：registry ↔ builtin 之间有 import 环，`registerBuiltins.ts` 专门负责副作用注册，别把内置工具 import 挪回 registry.ts 底部。
6. **不要给 `interrupt` 显式泛型**：langgraph 1.x 把它当 payload/resume 统一类型用，显式泛型会让类型报错；用 `as ApprovalDecision` 收窄 resume 值即可。`Command` 传给 `graph.stream` 也需要 `as never`（类型签名的节点名方案过严）。
7. **API key 加密落盘**：key 以 AES-GCM 密文存 `config.toml`（`api_key_enc`），主密钥在 `~/.agent-platform/secret.key`（见 `security/crypto.ts`）；绝不把明文 key 写进代码/提交。新增 key 相关逻辑走加密工具，不再使用环境变量。
8. **动态 import 的第三方包要写子路径**：`bun build --compile` 会连动态 import 一起打包，根导出不存在会直接构建失败。已踩过：`read-excel-file` v9 的 `exports` 只有子路径，须 `import("read-excel-file/universal")` 并用其 `readSheet`（默认导出已改为返回全部 sheet）。改了动态依赖后跑一次 `bun run sidecar`。
9. **Tauri sidecar 约定**：core 产物须按 `<name>-<target-triple>[.exe]` 放在 `apps/desktop/src-tauri/binaries/`（`apps/desktop/script/prepare-sidecar.mjs` 自动编译并复制，该目录被 `src-tauri/.gitignore` 忽略）。壳生成随机 token 后经 `AGENT_WS_TOKEN` 传给 sidecar，并设 `AGENT_PORT=0` 让 sidecar 用系统分配端口；壳从 sidecar 输出的 `[core] ws://host:port` 解析实际地址，然后把 `window.__AGENT_WS_URL__` 与 `window.__AGENT_WS_TOKEN__` 一起注入 WebView——不要改成命令行参数或写进前端构建产物。壳与独立 core 可并存（端口不冲突），但默认共用同一个 `agent.db`。
10. **消息时间存在 `additional_kwargs.ts`**：用户消息在 `runtime.invoke` 创建 HumanMessage 时写入，agent 消息在 `graph.ts` 的 agent 节点返回前写入；`serializeMessage` 转成 `ChatItem.ts`。前端只给用户消息与"没有 tool_calls 的最终答复"展示时间，不要在 UI 里用加载时间冒充消息时间。

## 新增改动时的检查清单

- [ ] `apps/core/test/` 或 `apps/desktop/test/` 下加对应单测（图的审批闭环、sandbox 边界、协议 schema、前端纯函数）
- [ ] `bun run check` 全绿（typecheck + biome lint + test）
- [ ] 涉及 UI / 前端流程时跑一次 `bun run e2e`
- [ ] 若动了协议（`packages/shared/src/protocol.ts`），同步 smoke 脚本与前端（如已建）
- [ ] 若动了壳或 sidecar，跑一次 `bun run shell`（窗口能连上、关窗后无残留进程）；改了动态依赖再跑 `bun run sidecar`
- [ ] 设计文档 `docs/architecture.md` 与技术现状保持一致（已删通道/已实现的功能及时同步）

## 开发规范（本仓库要求）

- 代码与注释使用简体中文；标识符、协议字段用英文。
- 注释规范：
  - 文件/模块说明用 `//` 连续行，不用 `/** */`；
  - 导出的函数/类/方法用标准 JSDoc：多行摘要 + 需要时 `@param` / `@returns` / `@throws`；
  - 简单 getter、内部小函数用 `//` 行注释；类型/接口字段保留单行 `/** */`。
- 每项工作保持最小必要改动，优先复用现有工具注册表/协议/运行时，不重复造轮子。
- **git 提交信息必须**：
  - 前缀：`[IMP]` 改进现有功能 / `[FIX]` 修 bug / `[REF]` 重构 / `[ADD]` 新功能 / `[REM]` 删除 / `[OTH]` 其他；
  - 正文不带任何 AI 相关署名（不写 Co-Authored-By 等）。