# Agent Platform 架构设计

> 一个类似 Claude Code 的通用办公 agent 桌面应用。
> 桌面 GUI + LangGraph(TypeScript) agent 内核 + bun 运行时 + 多模型可配置。

本文档为 v1 设计稿。标有 **已验证** 的是本机实测结论，标有 **待验证** 的是设计假设，动手实现前需要补测。

---

## 1. 产品定位与能力边界

- **形态**：桌面 GUI 应用（macOS 优先，架构上支持 Win/Linux）。
- **核心形态**：对话式 agent。用户在桌面 UI 里发起任务，agent 按需调用工具（网页搜索、网页读取、文档处理、沙箱文件读写等），关键动作经用户审批后执行。
- **业务定位**（通用办公 agent），非编程专用：
  - 网页检索与信息整理（搜索 → 抓取 → 汇总成文）
  - 本地文档处理（读取 PDF/Word/Excel/PPT，抽取、改写、翻译、汇总）
  - 沙箱内文件操作（工作区内读写、目录整理）
  - 可插拔的垂直工作流（后续经 LangGraph 子图扩展）

**v1 不做**：代码库重因子图。面向研发的 shell 执行与 git 操作已以受控方式接入（`shell_run`、git 封装工具 + 审批与工作区权限规则，见 §6）。

---

## 2. 技术选型与决策依据

| 层 | 选型 | 理由 |
|---|------|------|
| Agent 框架 | `@langchain/langgraph` (TS, ^1.7.x) | 官方 TS 版；与 bun 同语言单运行时；原生支持 `interrupt`/`Command` 的 Human-in-the-loop，正好用于权限审批。 |
| 运行时 | bun ≥ 1.x | 统一前后端语言；内置 `bun:sqlite` 可替代 native sqlite 依赖；`bun build --compile` 可产出单文件 sidecar。 |
| 桌面壳 | Tauri 2.x（Rust 仅做薄壳） | 体积小、内存低、用系统 WebView；核心逻辑全部在 bun sidecar，符合"用 bun 做桌面端"。 |
| 前端 | React + Vite + TypeScript（Tauri 官方模板） | 生态成熟，聊天式 UI 组件好写。 |
| 多模型 | `@langchain/anthropic`、`@langchain/openai`、`@langchain/ollama` 等 provider 包 + 统一抽象 | 通过 LangChain chat model 接口绑定工具 schema，切换模型不侵入图逻辑。 |
| 持久化 | 自实现 `BunSqliteCheckpointer`（基于 `bun:sqlite`） | 见下方实测结论：官方 sqlite checkpointer 在 bun 下不可用。 |
| MCP | `@modelcontextprotocol/sdk` | 扩展工具生态（日历、企业系统等），走 MCP server 而非写死工具。 |

### 2.1 桌面壳选型论证：为什么 Tauri + bun sidecar，而不是 Electron

- Electron 的主进程强绑 Node.js，bun 只能作为子进程，体积大、内存高。
- Tauri 的 **sidecar** 机制专门用于打包"外部可执行文件"随应用分发。bun 的 `bun build --compile` 能产出无依赖单文件可执行，两者正好配对。
- Rust 层保持最薄：只负责窗口生命周期、启动/停止 sidecar、系统能力（系统文件选择器、通知、剪贴板）。业务全在 bun。

> 备选：若完全不接受 Rust，可退化为「Electron 壳 + bun sidecar」，或「bun 起本地服务 + 系统 WebView 简易壳」。推荐 Tauri。

### 2.2 运行时探测结论（骨架阶段 bun 1.3.8；当前 bun 1.4.5 + @langchain/langgraph ^1.7.8 / @langchain/core ^1.5.4）

以下为骨架阶段实测结论（**已验证**）：

1. 包安装与核心运行正常：`StateGraph`、`Annotation.Root` reducer、节点构建均可用。**注意 langgraph 1.x 与 @langchain/core 1.x 必须同代**：langgraph 0.2.x 的 peer 只认 core <0.4，若两者混装会触发 bun 的 peer 警告。
2. **Human-in-the-loop 可用**：`interrupt()` 挂起执行流，`Command({ resume })` 从下一节点恢复，挂起时 `getState().next` 正确指向待恢复节点。
3. `graph.stream()` 在 bun 上**必须 `await` 后再迭代**——它返回 Promise，解包后是一个 `IterableReadableStreamWithAbortSignal`；第一轮事件里含 `__interrupt__` 通道。这与 Node 文档里的直接 `for await` 用法不同。**边界注意**：传入非法输入（如 `stream(undefined)`）会抛 `EmptyInputError`。
4. `MemorySaver` 内存 checkpointer 可用；`getState` / `updateState` / 按 `thread_id` 会话隔离可用。
5. **持久化方案被排除**：`@langchain/langgraph-checkpoint-sqlite` 依赖 `better-sqlite3`（native addon，装包时 gyp 编译失败），且另一依赖路径 `node:sqlite` 在 bun 1.3.8 上无法 resolve。
   → 结论：不引第三方 sqlite 包。用 bun 内置 `bun:sqlite` 实现一个 `BaseCheckpointSaver` 子类（接口在 `@langchain/langgraph-checkpoint`），把 checkpoint 表落到本地 `.db` 文件。**已验证**：自实现 `BunSqliteCheckpointer` 与 `MemorySaver` 语义对齐，跨实例恢复由 `apps/core/test/checkpoint.test.ts` 覆盖。

> 后续把 `@langchain/*` 各 provider 包在 bun 上的可用性列入 Roadmap-M2 验证项（它们多基于 fetch/eventsource，大概率兼容，但需实测）。

---

## 3. 总体架构

```mermaid
graph TB
    subgraph tauri["桌面壳 Tauri（Rust，薄壳）"]
        W["窗口 / 系统能力<br>启动并监督 sidecar"]
    end

    subgraph web["前端 React（WebView）"]
        UI["会话 UI<br>聊天流 / 工具卡片 / 审批抽屉"]
        WS["WebSocket 客户端"]
    end

    subgraph core["核心 bun sidecar（业务重心）"]
        SVR["事件服务<br>WS：127.0.0.1 + token 鉴权"]
        G["LangGraph 编译图<br>ReAct 审批循环"]
        TOOL["工具子系统<br>沙箱 / 权限 / 审批"]
        PROV["Provider 层<br>多模型抽象"]
        CKPT["SQLite Checkpointer + 会话索引"]
        MCP["MCP 客户端"]
    end

    W -. 启动并监督 .-> SVR
    UI -->|本地 WS / JSON-RPC| WS
    WS -->|事件流| SVR
    SVR --> G
    G --> TOOL
    G --> PROV
    CKPT --> G
    MCP --> TOOL
```

通信链路：**前端 ⇄ (WebSocket, 127.0.0.1) ⇄ bun sidecar**。Rust 壳负责启动 sidecar 并注入鉴权 token；业务数据不经过 Rust，避免高频事件流在进程间反复拷贝。sidecar 以 `AGENT_PORT=0` 由系统分配端口（壳从启动日志解析实际地址，再经 `window.__AGENT_WS_URL__` 注入 WebView），因此可与本机其它 core 并存。

安全边界：sidecar 只监听 loopback；握手校验随机 token（由壳经环境变量 `AGENT_WS_TOKEN` 注入，不暴露在命令行参数上，防本机 `ps` 窥探）。客户端以 `?token=` 查询参数或 `x-agent-token` 头携带同一 token，服务端常量时间比较；`/healthz` 保持公开供壳探测就绪。未设置 token 时不校验，仅限本机开发。

---

## 4. LangGraph 核心设计

### 4.1 图拓扑

```mermaid
graph TD
    START_["用户输入"] --> supervisor{"意图路由"}
    supervisor -->|自由对话| chat["chat 节点<br>无工具，直接答复"]
    supervisor -->|需要工具| react["ReAct 子图"]
    supervisor -->|工作流| wf["可选：垂直工作流子图"]
    chat --> END_
    react --> END_
    wf --> END_
```

- 顶层是一个 **supervisor 图**（意图路由），内部挂**子图**。每个"能力域"（文档处理、网页调研、未来加的垂直流程）都是一个独立子图，可独立测试、独立开关。这是 LangGraph 相对"单条 ReAct 循环"的价值所在：能力与流程可组合、可编排。
- v1 只有 `chat` 与 `react`（通用 ReAct，绑定全部已启用的工具）。`wf` 子图留接口，不在 v1 实现。
- **实现现状**：v1 落地为单条 ReAct 审批图（`agent → approve/ask → execute_tools`），supervisor 路由与子图拆分留待后续；当前只有一个"能力域"。

### 4.2 状态定义

```typescript
// apps/core/src/agent/state.ts （与实现一致）
const AgentState = Annotation.Root({
  /** 对话消息流（模型、用户、工具结果混排） */
  messages: Annotation<BaseMessage[]>({ reducer: messagesStateReducer }),

  /** agent 节点产出、等审批的 tool_calls */
  pendingCalls: Annotation<ToolCall[] | undefined>({ reducer: (_prev, next) => next }),

  /** 审批通过、待执行的 tool_calls */
  approved: Annotation<ToolCall[] | undefined>({ reducer: (_prev, next) => next }),

  /** 结构化事件日志（工具调用/搜索/生成等），供前端还原时间线 */
  meta: Annotation<AgentMeta[]>({ reducer: (a, b) => (a ?? []).concat(b ?? []) }),

  /** 较早对话的摘要；模型只看摘要 + summaryCount 之后的消息 */
  summary: Annotation<string | undefined>({ reducer: (_, n) => n }),
  summaryCount: Annotation<number>({ reducer: (_, n) => n, default: () => 0 }),

  /** 压缩事件记录；会话回放据此在触发位置插入 system 消息 */
  compactions: Annotation<CompactionRecord[]>({ reducer: (_, n) => n, default: () => [] }),
  // CompactionRecord = { ts, summarized, remaining, summaryCount }

  /** 本次会话上下文（工作区等） */
  context: Annotation<{ workspace?: string }>({ reducer: (_, n) => n }),
});

// packages/shared/src/types.ts：挂起动作对外结构
type PendingAction =
  | { kind: "tool_approval"; calls: PendingToolCall[] }
  | { kind: "ask_user"; question: string; options?: string[] };
```

注意：挂起中的审批信息不放在 state 里——`interrupt()` 挂起时节点尚未 `return`，
该步 writes 写不进 checkpoint，审批内容由 `__interrupt__` 事件直接传达。

所有字段走 `Annotation.Root`，方便后续增量加通道。

### 4.3 ReAct 子图 + 审批循环（核心）

```mermaid
graph LR
    A["agent<br>LLM 决定 tool_calls"] --> T{"有 tool_calls?"}
    T -->|无| E["总结答复 = END"]
    T -->|含 ask_user| Q["ask<br>interrupt 澄清"]
    T -->|有| AP["approve"]
    AP -->|"免审批（会话级 / 工作区规则）"| X["execute_tools<br>执行工具"]
    AP -->|"interrupt 挂起，等用户决策"| H["审批卡片"]
    H -->|"Command resume = 决策"| X
    Q -->|回答回填 ToolMessage| AP
    X --> A
```

关键点：

1. **agent 节点**：用某 provider 的绑定工具 chat model 生成回复 + `tool_calls`。
2. **审批节点**：所有非 `ask_user` 的工具调用都进入 `approve`（**当前不按低风险自动放行**）。
   免审批有两个来源：会话级（`EXEMPT_TOOLS_KEY`，按工具名）与工作区权限规则（§6.2）；命中即进
   `execute_tools`、不挂起。其余组装 `PendingAction` → `interrupt(pendingAction)` 挂起图，内容经
   `__interrupt__` 事件发给前端。挂起期间：
   - 前端收到 `__interrupt__` 事件，渲染「工具审批卡片」（工具名、参数、风险等级、原因；规则型工具展示命令全文或 unified diff 预览与「拒绝 / 本次运行 / 始终允许」三选项，其余工具为批量复选框 + 「本会话内不再询问」）。
   - 用户操作 → 前端发送决策 → 后端 `graph.invoke(new Command({ resume: decision }))` → 图从卡住的节点恢复。
   - 该机制在本机已实测通过（见 §2.2）。
3. **execute_tools 节点**：执行已批准的 `tool_calls`（自实现，非 langgraph 内置 `ToolNode`——需要按审批结果过滤执行）。沙箱与策略在工具层强制，审批只是 UX 前置。
4. 循环回到 agent 节点，直到不再产生 `tool_calls`。
5. **澄清分支**：若 agent 调用 `ask_user`，条件边转入 `ask` 节点，用
   `interrupt({ kind: "ask_user", question, options? })` 挂起；`resume` 值为回答文本，
   回填成该调用的 `ToolMessage` 后回到 agent。同轮其余工具调用原样留给随后的审批节点。

### 4.4 多轮与恢复

- checkpoint `thread_id` = 会话 id。任意时刻可 `getState/updateState` 干预（改状态、注入新消息、中止）。
- 刷新/重启后从 checkpoint 恢复，继续原 session。
- **长会话压缩**：每轮 agent 调用前估算有效 token，超过上下文窗口 75% 时，把较早消息交给模型总结成 `summary`，后续只把「摘要 + 最近消息」发给模型；完整消息仍保留在 checkpoint 供前端回看。摘要边界落在 HumanMessage 上，避免拆散 tool_call / ToolMessage；分支或回放截断时清空摘要重新计算。触发阈值与摘要输入预算见 `apps/core/src/agent/compaction.ts`。
- **手动压缩**：聊天框输入 `/compact` 走 `session.compact`，不受 75% 阈值限制，保留最近若干条消息后立即总结；会话运行中或等待审批/回答时拒绝执行，前端以临时提示反馈压缩条数。压缩后 `context.get` 按「摘要 + 最近消息」口径统计。压缩事件记录在 `compactions` 通道，会话回放时按事件时间插入一条 `system` 记录，说明本次压缩了多少条消息、保留了多少条。

---

## 5. Provider 多模型层

```mermaid
graph TB
    CFG["配置：model + provider 名"] --> FACT["Provider 工厂"]
    FACT --> ANT["Anthropic"] --> LC["LangChain ChatModel 统一接口<br>bind_tools / stream"]
    FACT --> OAI["OpenAI 兼容<br>含豆包 / 通义 / DeepSeek 等"]
    FACT --> LLM["Ollama 本地模型"]
    LC --> REACT["ReAct 子图 agent 节点"]
```

- 对外只暴露 LangChain `BaseChatModel` 统一接口；图代码不感知具体厂商。
- 支持的 provider：`openai-compatible`（自定义 baseURL，覆盖豆包、通义、DeepSeek 等）、`anthropic`、`ollama`；`mock` 仅用于后端离线测试（设置页不提供）。
- 配置项（`config.toml`）：`[model] provider, model, base_url?, active`；API key 在配置档里以 AES-GCM 密文（`api_key_enc`）保存，不再走环境变量。
- 模型名不在设置页配置，在聊天输入框右下角从当前档 Base URL 拉取选择（`models.list`）；上下文窗口优先用模型列表返回值，缺失时按模型名推断。
- 工具 schema：图表定义 Zod schema，经 `bind_tools` 传给模型。

---

## 6. 工具子系统、权限与沙箱

### 6.1 工具清单（v1）

| 工具 | 风险 | 说明 |
|------|------|------|
| `web_search` | 低 | Bing RSS（默认，无需 key）/ Tavily（设置页配置 key，可选） |
| `web_fetch` | 低 | 抓取文本；**SSRF 防护**：DNS 解析后校验全部 IP、手动跟随重定向并逐跳校验，拒绝内网/回环/私有段地址 |
| `doc_read` | 低 | PDF/Word/Excel/PPT 文本抽取（本地库处理，不上传） |
| `doc_transform` | 中 | 改写/翻译/汇总 → 产出新文件到工作区（Word 结构化排版：标题/署名/正文/小节/列表/注脚/表格/图片/页眉页脚页码；也支持 md/txt） |
| `file_list` / `file_read` / `write_memo` | 中 | **仅限用户授权的工作区内**，路径解析后必须落在工作区白名单前缀下（`write_memo` 是写文件工具） |
| `shell_run` | 高 | 工作区内执行 shell 命令（可访问工作区外文件，靠审批把关；超时默认 60s / 上限 120s、输出截断 32KB、env 密钥过滤、超时杀整个进程组） |
| `file_edit` | 中 | 精准替换文本（唯一匹配或 `replace_all`，保留 CRLF），返回 unified diff；审批卡片展示 diff 预览 |
| `grep` / `glob` | 低 | 纯 JS 内容搜索 / 文件通配查找（忽略 `.git`、`node_modules` 等，跳过符号链接） |
| `git_status` / `git_diff` / `git_log` | 低 | git 封装只读查询 |
| `git_commit` / `git_branch` | 高 | git 封装写入（不自动 `add -A`；`git_branch` 的 list 降为低） |
| `ask_user` | 低 | 请求澄清/确认，由 `ask` 节点独立 interrupt（不经审批节点） |
| `create_skill` | 中 | 把模型写好的 SKILL.md 落盘并注册为新技能 |
| `skill_<name>` | 低 | 用户/内置技能注册成的轻量工具，调用时返回 SKILL.md 正文 |

> **实现状态**：上表全部工具已实现，另有内置技能 `create-skill`（见 `apps/core/src/skills/`）；
> 规划中的 `doc_extract` 尚未实现。
>
> `web_search` 默认使用 Bing RSS；设置页「搜索」选择 Tavily 并保存 key 后自动使用 Tavily
> （环境变量 `AGENT_SEARCH_PROVIDER` / `TAVILY_API_KEY` 可临时覆盖）。
> 工具只返回标题/链接/摘要，全文交给 `web_fetch`（逐跳 SSRF 校验）。

### 6.2 权限模型

- 每个工具在注册表声明 `{ name, description, schema, risk, run, preview? }`；`preview` 是审批前展示用钩子（如 `file_edit` 算 unified diff，填进 `PendingToolCall.diff`）。
- 策略引擎按 [工具, 参数, 上下文] 三元组判级（`evaluateToolCall`）：当前按工具声明风险等级给出 `risk`/`reason`，并对 `git_branch(list)` 降为低。
  - **所有非 `ask_user` 调用都会进入审批节点**（低风险也不自动放行）；以下两个来源命中时直接放行、不挂起：
    - **会话级免审批**：审批面板勾选「本会话内该工具不再询问」，运行时按 `sessionId → Set<工具名>`（进程内内存）记录，后续同名工具直接放行（按工具名，非按参数）。
    - **工作区权限规则**：审批前读取 `<工作区>/.agent/settings.local.json` 的 `permissions.allow`；
      规则沿用 Claude Code 风格（`Bash(git status:*)` 前缀匹配、`ToolName(spec)` 精确匹配、`Bash` 为 `shell_run` 别名），
      命中则直接放行、不挂起并写 annotate。规则型工具（`shell_run` / `file_edit` / `git_commit` / `git_branch`）审批提供「拒绝 / 本次运行 / 始终允许」三选项，
      「始终允许」经 `ApprovalDecision.alwaysRules` 在 `resume()` 中写入该文件（shell 前缀取命令前两个 token，非 shell 工具写整工具规则）。
      `shell_run` 以当前用户权限运行，工作区约束只限定 cwd、超时与输出，无法阻止访问工作区外文件——由审批把关。
- 沙箱在工具实现层强制（不是只靠提示词）：路径白名单（解析真实路径，拒绝符号链接/junction 逃逸）、网络地址黑名单（DNS 解析后校验，含逐跳重定向）、超时与大小上限。即使模型被诱导，沙箱也不放行。
  - 已知边界：SSRF 校验与实际请求之间仍存在 DNS rebinding 窗口（Bun fetch 无法固定已校验 IP）；当前作为后续加强项记录。

### 6.3 工具结果回传

工具输出结构化（文本 + 元数据），写入 `messages`（tool result）与 `meta`（日志），前端据此渲染抓取摘要、生成预览等。

---

## 7. MCP 集成

- 客户端用 `@modelcontextprotocol/sdk`，按配置连接 MCP server（stdio / streamable HTTP / SSE），把远端 tools 拉平成本地工具 + 权限策略映射。
  - **已实现**：三种传输（`apps/core/src/mcp/manager.ts`），`config.toml` 的 `[mcp.servers]` 配置，
    启动时连接并注册工具（命名 `服务名_工具名`，风险默认 medium），`mcp.list` 查状态、`mcp.set` 应用并重连（设置页可增删改）；
    每个 server 支持 `enabled` 启停（停用的不连接、不注册工具，`mcp.list` 状态为 `disabled`）。
    项目级 `.mcp.json`（`mcpServers` 映射）默认从进程工作目录读取，`AGENT_MCP_JSON` 可覆盖；同名时 `config.toml` 优先，
    未修改的项目级服务不会复制进用户配置。状态里的 `source` 标明 `config` / `project`。
- 配置位置：用户配置文件 + 项目级 `.mcp.json`（类 Claude Code 的习惯）。
- `.mcp.json` 的 `${VAR}` 会按环境变量展开；URL 仅允许 http/https。stdio 的 `env` 与远端 `headers` 目前明文保存在 `config.toml`。
- **已验证**：MCP SDK 的 stdio / streamable HTTP / SSE 通道在 bun 上均可用（测试 fixture 端到端通过）。

---

## 8. 数据与持久化

- **配置**：`~/.agent-platform/config.toml`（模型、provider、搜索、MCP）。TOML 便于人工编辑。
  - `[model]`：provider / model / base_url / active（当前激活档名）。
  - **多套配置档**：`[providers.<name>]` 存多套 provider/base_url/model；API key 以 **AES-GCM 密文**存
    `api_key_enc`（主密钥在 `~/.agent-platform/secret.key`，见 `security/crypto.ts`），明文不落盘。
    `[model].active` 指定当前档；设置页（左右分栏）以列表增删改并「设为生效」（`config.saveProfiles`/`config.activate`）。
  - **模型名不在设置页配置**：在聊天输入框右下角从当前档 Base URL 拉取并选择（`models.list` 拉列表，
    `config.saveProfiles` 写回当前档 model 并即时重建图）。
  - **搜索**：`[search] provider` 记录搜索源；Tavily key 以 AES-GCM 密文存 `api_key_enc`（设置页「搜索」保存，
    `config.saveSearch`）。环境变量 `AGENT_SEARCH_PROVIDER` / `TAVILY_API_KEY` 优先于配置文件。
  - 旧配置（仅 `[model]`）启动时自动迁移为名为 `default` 的单档；旧 `api_key_env` 若其值形如密钥则加密迁移（`api_key_enc`）。
  - **默认工作区不在 `config.toml`**：首次引导保存的默认工作区存在前端 WebView 的 `localStorage`
    （`lib/preferences.ts`），新建会话时预填；每次会话的 `workspace` 单独存在会话索引里。
- **技能**：`~/.agent-platform/skills/<name>/SKILL.md`（可用 `AGENT_SKILLS_DIR` 覆盖）；内置技能随代码分发、只读。
- **会话**：`~/.agent-platform/agent.db`（bun:sqlite，会话索引与 checkpoint 同库）。
  - langgraph checkpoint 表：**自实现 `BunSqliteCheckpointer`**（实测官方方案不可用，见 §2.2）。
  - 会话索引表（id、标题、created_at、last_active、workspace、消息预览），供左侧会话列表。
- **工作区权限规则**：`<工作区>/.agent/settings.local.json` 的 `permissions.allow`（数组），由「始终允许」写入或用户手工维护。
- **key 加密落盘**：API key 以 AES-GCM 密文保存在 `config.toml`（`api_key_enc`），主密钥单独在 `~/.agent-platform/secret.key`；供运行时解密。不再从环境变量读取 key。

---

## 9. 前后端协议与事件流

协议：`packages/shared/src/protocol.ts` 定义 **JSON-RPC over WebSocket**，消息体用 Zod 校验。

前端 → 后端：

| method | 入参 | 说明 |
|---|---|---|
| `session.create` | `{ workspace? }` | 新建会话，返回会话元数据（`id`） |
| `session.list` / `session.get` | — / `{ sessionId }` | 列出会话元数据 / 取会话消息（`ChatItem[]`，含压缩 `system` 记录） |
| `session.pending` | `{ sessionId }` | 查询会话挂起的审批/澄清；应用重启或切换会话后据此恢复审批面板 |
| `session.update` | `{ sessionId, title?, pinned? }` | 重命名 / 置顶 |
| `session.delete` | `{ sessionId }` | 删除会话（含其 checkpoint） |
| `session.fork` | `{ sessionId, keep }` | 从某条消息处复制前 `keep` 条消息到新会话，源会话保持不变 |
| `session.truncate` | `{ sessionId, keep }` | 只保留前 `keep` 条消息，移除其后的上下文（回放/编辑用） |
| `session.compact` | `{ sessionId }` | 手动压缩上下文（`/compact`），保留最近若干条消息；返回摘要条数与保留条数 |
| `context.get` | `{ sessionId }` | 上下文占用估算（消息 / 工具定义 / 系统提示，cl100k 估算；窗口优先用 `models.list` 返回的 `context_window`，缺失时按模型名推断） |
| `tools.list` | — | 已注册工具及参数 JSON Schema |
| `run.invoke` | `{ sessionId, content }` | 发起一轮 agent 运行 |
| `run.resume` | `{ sessionId, decision }`，`decision.kind` 为 `tool_approval`（`allows`/`always`/`alwaysRules?`）或 `ask_user`（`answer`） | 恢复 interrupt（审批/澄清）；`alwaysRules` 为「始终允许」的规则列表，写入工作区权限文件 |
| `run.cancel` | `{ sessionId }` | 中止 |
| `config.get` / `config.check` | — | 读取当前配置（不回传 key）/ 检查凭据是否就绪 |
| `config.saveProfiles` | `{ profiles, active, keys? }` | 保存多套 provider 配置档并激活（key 加密落盘） |
| `config.activate` | `{ name }` | 切换激活的配置档（即时生效） |
| `config.getSearch` / `config.saveSearch` | — / `{ provider, apiKey? }` | 读取 / 保存搜索源与 Tavily key（加密落盘，key 不回传） |
| `models.list` | `{ provider, baseUrl?, profileName?, apiKey? }` | 拉取模型名列表与 provider 返回的上下文窗口（`context_window` 等字段）；`apiKey` 用于设置页校验尚未保存的 key，优先于该档已存 key |
| `mcp.list` / `mcp.set` | — / `{ servers }` | 查询状态 / 替换 `[mcp.servers]` 并重连 |
| `skill.list` / `skill.get` | — / `{ name }` | 列出 skill / 读取单个 skill 的完整手册正文 |
| `skill.create` / `skill.delete` | `{ name, content }` / `{ name }` | 创建（或覆盖）/ 删除 skill；写入 `~/.agent-platform/skills/<name>/SKILL.md` 并重建图热加载 |

后端 → 前端（事件流）：

| event | 载荷 | 前端渲染 |
|---|---|---|
| `token` | `{ text }` | 流式打字 |
| `state` | `{ node? }` | 节点完成信号；完整消息在 `done` 后经 `session.get` 同步 |
| `tool` | `{ payload: { kind: "start" \| "end", callId, name, summary, ok? } }` | 工具卡片展开/收起；运行中在状态旁计时 |
| `interrupt` | `PendingAction` | 审批抽屉 / 澄清气泡 |
| `done` | — | 一轮结束（前端固化流式文本并拉取权威消息） |
| `error` | `{ error }` | 错误条 |

前端不直接调用 langgraph，只消费该协议；协议稳定后，换任何客户端/壳（比如加一个 CLI）都不用动核心。

消息级操作（复制整轮输出、从此处新建分支、回放、编辑）由前端基于已同步的消息列表与 `session.fork` / `session.truncate` 实现：分支复制消息前缀到新会话，源会话不变；回放/编辑先截断到目标用户消息之前，再重新发起运行。

---

## 10. 目录结构与模块职责

```text
agent_platform/
├── docs/
│   └── architecture.md        # 本文档
├── apps/
│   ├── core/                  # bun + langgraph 核心（sidecar，业务重心）
│   │   ├── src/
│   │   │   ├── agent/         # ReAct 审批图与状态定义
│   │   │   ├── tools/         # 工具实现 + 权限策略（permissions.ts）+ 沙箱 + workspaceWalk/diff
│   │   │   ├── providers/     # Provider 工厂与适配
│   │   │   ├── search/        # 联网搜索（Bing RSS / Tavily）
│   │   │   ├── skills/        # 技能发现/校验/内置技能
│   │   │   ├── security/      # API Key 加密（AES-GCM，本地主密钥）
│   │   │   ├── mcp/           # MCP 客户端
│   │   │   ├── store/         # BunSqliteCheckpointer + 会话索引
│   │   │   ├── context.ts     # 上下文占用估算（token + 窗口）
│   │   │   ├── config.ts      # 运行时配置（环境变量 / config.toml 读取与迁移）
│   │   │   └── server/        # WS 服务、运行时、配置/MCP 服务
│   │   ├── test/              # bun:test 单测 + 图集成测试
│   │   └── package.json
│   └── desktop/               # Tauri 壳
│       ├── src-tauri/         # Rust：窗口、sidecar 启停、token 注入
│       ├── script/            # sidecar 编译复制（prepare-sidecar）与产物收集（collect-outputs / build-mac）
│       └── src/               # React + Vite 前端（设置页拆在 components/settings/）
├── packages/
│   └── shared/                # 共享 TS 类型 + Zod 协议 schema（core 与 desktop 共用）
└── package.json               # workspace 根（bun workspaces：apps/*, packages/*）
```

> 包管理：先 `bun`（项目要求 bun 生态统一）；若多人协作需要严格 lockfile 再评 pnpm workspaces。core 直接用 bun 跑，desktop 的 Vite 用 node_modules 由 bun 安装亦可运行。

---

## 11. 关键风险与待验证项

| # | 项 | 影响 | 对策 |
|---|----|----|----|
| 1 | `@langchain/*` provider 包在 bun 上的兼容性 | 中 | OpenAI 兼容（DeepSeek）已验证；anthropic / ollama 待实测 |
| 2 | 自实现 `BunSqliteCheckpointer` 对齐 langgraph 内部数据结构 | 中 | 已实现，并用 round-trip 集成测试覆盖（`apps/core/test/checkpoint.test.ts`） |
| 3 | MCP SDK 在 bun 的进程间通道（stdio） | 低 | 已验证：测试 fixture 的最小 stdio server 端到端通过（`apps/core/test/mcp.test.ts`） |
| 4 | Tauri sidecar + `bun build --compile` 在 macOS 签名/公证 | 低 | 走 Tauri 官方 bundler 流程，机构分发前再做公证，本地调试不受影响 |
| 5 | 文档解析（docx/xlsx/pdf）依赖纯 JS 库体积与稳定性 | 中 | `doc_read` 已用 unpdf/mammoth/read-excel-file/jszip 全 JS 实现，测试覆盖 txt/docx/xlsx/pptx |

---

## 12. 里程碑路线图

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M1 核心 loop（纯 bun，无 UI）** | Provider 抽象 + chat 节点 + react 子图 + 1 个工具（`web_fetch`）+ MemorySaver + 本地 WS 服务与协议 | 命令行 `bun run core` 起服务；用 curl/ws 客户端发消息，能看到 token 流与工具调用；`interrupt` 后可 resume |
| **M2 可用的 agent** | 真实 provider 接入（`@langchain/openai`/`anthropic`/`ollama`，OpenAI 兼容已用 DeepSeek 验证）；`BunSqliteCheckpointer`（bun:sqlite）+ 会话索引；跨实例/重启恢复测试；配置 TOML 化 + MCP v1（stdio） | 多会话持久化可恢复；审批流程完整；核心单测+图集成测试过 |
| **M3 桌面壳 + UI** | Tauri 工程搭建；前端会话列表/聊天/工具卡片/审批抽屉；sidecar 打包链路（壳、临时端口、token 注入已完成；0.2.0 已产出便携版、MSI 与 NSIS，macOS 侧 `shell:mac` 产出 .dmg 与 .app zip，干净机器验收待做） | 双击 .app 能完成一轮"搜索→汇总→写文件"全流程 |
| **M4 生态扩展** | 多套 provider 配置档 + 模型在聊天右下角选择；MCP 服务启用/停用；AskUser/澄清；会话级免审批；MCP http/sse 与 `.mcp.json`、web_search、doc_read/doc_transform、首次启动引导、长会话压缩与 `/compact`（均已实现） | 多档切换 / 模型选择 / 启停 / 远端 MCP / 搜索与文档产出可用 |
| **M4.5 技能与开发能力** | Agent Skills 技能体系（`skill_<name>` 轻量工具 + 设置页「技能」面板 + 内置 `create-skill` + `create_skill` 工具）；开发类工具（`shell_run`、`file_edit`、`grep`/`glob`、git 封装）；工作区权限规则（`.agent/settings.local.json`）与审批三选项 + diff 预览（均已实现） | 对话中创建/调用技能；shell 与文件编辑经审批三选项，可「始终允许」落规则 |
| **M5 发布** | 打包、签名（必要时公证）、更新通道、首次引导（配 key/工作区）；0.2.0 已提供 Windows 便携版、MSI 与 NSIS，macOS 提供 .dmg 与 .app zip | 干净机器可安装即用 |

---

## 附: 实现顺序建议

1. 先建 `apps/core` + `packages/shared`，不必等桌面壳。核心循环用最小脚本即可验证（M1）。
2. 图先用"一条 react 子图绑定全部工具"跑通，再抽 supervisor。
3. 审批先用 `ask_user` 场景打通 interrupt 闭环，再做工具审批页面。
4. 壳层（M3）尽量留到最后——核心协议稳定后，UI 只是消费方。