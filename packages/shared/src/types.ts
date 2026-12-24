// 领域模型：core 与桌面前端共享的纯数据类型。
//
// 本文件的类型与 langgraph / langchain 无关——core 内部用 langchain 的
// `BaseMessage` 承载对话消息，对外一律序列化为这里的轻量 DTO 再走 WS 协议。
// 前端只消费这些结构，不依赖任何运行框架的具体类型；协议因此保持稳定，
// 换任何客户端（桌面壳、CLI、测试脚本）都不用动核心。
//
// 地址：packages/shared（前后端经 workspace 依赖直接引用本文件源码）。

/**
 * 工具风险等级。
 * - `low`：只读/无害，自动放行（如 `web_fetch`）；
 * - `medium`：有副作用，需用户审批（如写入工作区文件）；
 * - `high`：高风险动作，审批后仍受沙箱强约束（预留，当前无内置工具使用）。
 */
export type RiskLevel = "low" | "medium" | "high";

/**
 * 一条等待用户审批的工具调用（发给前端渲染「审批卡片」）。
 *
 * @example
 * ```ts
 * const call: PendingToolCall = {
 *   id: "call_01GX...",
 *   name: "write_memo",
 *   args: { filename: "note.md", content: "备忘内容" },
 *   risk: "medium",
 *   reason: "写入工作区文件，属副作用操作，需确认",
 * };
 * ```
 */
export interface PendingToolCall {
  /** 调用唯一标识（对应模型 `tool_calls` 里的 id），审批时据此放行/拒绝。 */
  id: string;
  /** 工具名，取自工具注册表（如 `web_fetch`）。 */
  name: string;
  /** 本次调用的参数（已按工具 schema 校验）。 */
  args: Record<string, unknown>;
  /** 风险等级（由工具声明 + 审批策略评估得出）。 */
  risk: RiskLevel;
  /** 为什么需要审批，仅用于前端展示。 */
  reason?: string;
  /** 审批预览：unified diff 文本（文件编辑类工具），仅用于展示。 */
  diff?: string;
}

/**
 * 用户对一批待审批调用的决策。
 *
 * `allows` 里列出的 callId 放行，其余一律视作「拒绝」——如此设计让前端
 * 批量审批（勾选放行集）和"全部拒绝"（空数组）都走同一结构，后端无需
 * 区分显式拒绝与默认拒绝。`edited` 预留"放行同时改写参数"能力（M3 前端支持）。
 *
 * @example 放行全部：
 * ```ts
 * const decision: ApprovalDecision = { allows: ["call_01", "call_02"] };
 * ```
 * @example 全部拒绝：
 * ```ts
 * const decision: ApprovalDecision = { allows: [] };
 * ```
 */
export interface ApprovalDecision {
  /** 放行的 callId 集合（未列出者均拒绝）。 */
  allows: string[];
  /** 预留：调用名 → 改写后的参数（按 `name` 而非 `id` 区分）。 */
  edited?: Record<string, Record<string, unknown>>;
  /** 本次批准后希望「本会话内不再询问」的工具名（会话级免审批）。 */
  always?: string[];
  /** 本次批准后写入工作区权限文件（`.agent/settings.local.json`）的规则。 */
  alwaysRules?: { callId: string; rule: string }[];
}

/**
 * 一次 `run.resume` 的决策：审批放行结果，或对澄清问题的回答。
 * 与 wire protocol 的 `run.resume.decision` 一一对应（带 `kind` 判别）。
 */
export type ResumeDecision =
  | ({ kind: "tool_approval" } & ApprovalDecision)
  | { kind: "ask_user"; answer: string };

/**
 * 一次 interrupt 挂起动作：要么是需要审批的工具调用，要么是要用户澄清的问题。
 * 经 `__interrupt__` 事件送达前端（挂起内容不落图状态，见 architecture.md §4.2）。
 *
 * @example
 * ```ts
 * const action: PendingAction = {
 *   kind: "tool_approval",
 *   calls: [], // PendingToolCall[] 数组，按具体动作填充
 * };
 * ```
 */
export type PendingAction =
  | { kind: "tool_approval"; calls: PendingToolCall[] }
  | { kind: "ask_user"; question: string; options?: string[] };

/**
 * 会话元数据（左侧会话列表 / 会话管理返回所需的全部展示字段）。
 */
export interface SessionMeta {
  /** 会话 id（UUID），API 里传 workspace/会话操作的唯一句柄。 */
  id: string;
  /** 会话标题，首条消息自动生成；可由用户重命名。 */
  title: string;
  /** 创建时间（ISO 8601）。 */
  createdAt: string;
  /** 最近活跃时间（ISO 8601），会话列表按此倒序。 */
  lastActiveAt: string;
  /** 会话工作区目录（未指定时为 undefined，工具沙箱退化为进程 cwd）。 */
  workspace?: string;
  /** 上下文消息条数；骨架恒为 0（统计逻辑未接）。 */
  contextCount: number;
  /** 是否置顶（置顶会话在列表中优先展示）。 */
  pinned?: boolean;
  /** 是否有挂起的审批/澄清（`session.list` 实时检查 checkpoint 得出）。 */
  pending?: boolean;
}

/**
 * 序列化后的单条对话消息（对外的最小展示单元）。
 *
 * @example
 * ```ts
 * const item: ChatItem = {
 *   role: "assistant",
 *   content: "已为你执行完成。",
 *   toolCalls: [{ id: "call_01", name: "write_memo", argsText: "{\"filename\":\"note.md\"}" }],
 * };
 * ```
 */
export interface ChatItem {
  /** 消息角色；`system` 目前用于标记上下文压缩记录。 */
  role: "user" | "assistant" | "tool" | "system";
  /** 纯文本内容（非文本 content 会被 JSON 序列化后放入）。 */
  content: string;
  /** assistant 消息携带的工具调用；其他角色通常为空。 */
  toolCalls?: ToolCallDto[];
  /** tool 消息对应的调用 id（前端据此把结果挂到对应工具卡片）。 */
  toolCallId?: string;
  /** 消息时间（ISO 8601）。用户消息与 agent 最终答复会带，用于展示对话时间。 */
  ts?: string;
  /** 状态卡片前端画展开/收起用的稳定标识（预留，骨架未赋值）。 */
  id?: string;
}

/**
 * 工具调用的对外开放形态：分发事件与历史消息里都用它承载一次调用。
 */
export interface ToolCallDto {
  /** 调用 id（与 {PendingToolCall} 的 id 对应）。 */
  id: string;
  /** 工具名。 */
  name: string;
  /** 参数的 JSON 字符串（为便于 UI 直接展示）。 */
  argsText: string;
}

/**
 * 工具生命周期事件载荷（`tool` 事件的 body）。
 *
 * @example
 * ```ts
 * const payload: ToolEventPayload = { kind: "start", callId: "call_01", name: "web_fetch", summary: "{\"url\":\"https://example.com\"}" };
 * ```
 */
export type ToolEventPayload =
  | { kind: "start"; callId: string; name: string; summary: string }
  | { kind: "end"; callId: string; name: string; ok: boolean; summary: string };

/**
 * 结构化运行日志条目（`meta` 通道），前端据此还原会话时间线
 * （工具调用开始/结束、审批授权/拒绝等）。
 */
export interface AgentMeta {
  /** 事件发生时间（ISO 8601）。 */
  ts: string;
  /** 日志类型：tool 工具事件 / annotate 标注 / log 普通日志。 */
  type: "tool" | "annotate" | "log";
  /** type 为 `tool` 时的工具事件载荷。 */
  tool?: ToolEventPayload;
  /** type 为 `annotate`/`log` 时的文本描述。 */
  text?: string;
}

/**
 * 工具注册表对外暴露的元信息（前端展示可用工具、参数 schema 用）。
 */
export interface ToolInfo {
  /** 工具名（协议里 tool 事件的标识）。 */
  name: string;
  /** 工具用途描述（会原样绑定给模型）。 */
  description: string;
  /** 参数 JSON Schema（由 zod schema 转换而来）。 */
  parameters: Record<string, unknown>;
  /** 工具声明的风险等级。 */
  risk: RiskLevel;
}

/**
 * 一个可保存、可切换的模型配置档（多套 provider 配置）。
 * key 加密落盘（api_key_enc），key 值不回传前端。
 */
export interface ProviderProfile {
  /** 配置档名（唯一，供切换用）。 */
  name: string;
  provider: string;
  model: string;
  baseUrl?: string;
  /** 是否已保存加密的 key（用于界面提示；key 值不回传）。 */
  hasKey?: boolean;
}

/**
 * 当前 provider 配置（设置页展示/保存的数据源；**key 值从不回传**）。
 */
export interface ProviderConfig {
  provider: string;
  model: string;
  /** OpenAI 兼容端点等 baseURL（可空）。 */
  baseUrl?: string;
  /** 当前生效档是否已配置 key。 */
  keySet: boolean;
  /** 当前激活的配置档名。 */
  activeName?: string;
  /** 全部已保存的配置档。 */
  profiles?: ProviderProfile[];
  /** 是否还需要首次配置（没有用户配置档且当前 provider 不可用）。 */
  needsSetup?: boolean;
}

/** MCP server 配置（设置页新增/编辑用；stdio / http / sse）。 */
export interface McpServerConfig {
  type?: "stdio" | "http" | "sse";
  /** stdio：启动命令。 */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** http/sse：服务端 URL。 */
  url?: string;
  /** http/sse：请求头。 */
  headers?: Record<string, string>;
  /** 是否启用；停用的服务不连接、不注册工具（缺省为启用）。 */
  enabled?: boolean;
}

/** MCP server 连接状态（`mcp.list` / `mcp.set` 返回；`config` 用于设置页回填）。 */
export interface McpServerInfo {
  name: string;
  status: "connected" | "error" | "disabled";
  tools: number;
  error?: string;
  config?: McpServerConfig;
  /** 配置来源：项目级 `.mcp.json` 或用户配置。 */
  source?: "config" | "project";
}

/** 联网搜索配置（设置页展示/保存；Tavily key 值从不回传）。 */
export interface SearchConfig {
  provider: "bing" | "tavily";
  /** 是否已保存可用的 Tavily key。 */
  keySet: boolean;
}

/**
 * 模型列表拉取结果。
 * `contextWindows` 为 provider 在 `/models` 中返回的上下文窗口（按模型 id）；
 * 并非所有 provider 都提供，缺失时前端/后端回退到按模型名推断。
 */
export interface ModelListResult {
  models: string[];
  contextWindows?: Record<string, number>;
  error?: string;
}

/** 上下文占用的一个分类（消息 / 工具定义 / 系统提示）。 */
export interface ContextCategory {
  key: "messages" | "tools" | "system";
  /** 展示名（如「对话消息」）。 */
  label: string;
  /** 估算 token 数。 */
  tokens: number;
  /** 占模型上下文窗口的百分比（0–100）。 */
  percent: number;
}

/**
 * 当前会话的上下文占用估算（`context.get`）。
 *
 * 以当前模型上下文窗口为分母，分类统计消息、工具定义与系统提示的 token；
 * token 采用 cl100k_base 估算，非模型精确计量。
 */
export interface ContextStats {
  sessionId: string;
  /** 当前模型名（用于确定上下文窗口）。 */
  model: string;
  /** 估算使用的上下文窗口大小（token）。 */
  contextWindow: number;
  /** 各分类合计 token。 */
  usedTokens: number;
  /** 合计占用百分比（0–100）。 */
  percent: number;
  categories: ContextCategory[];
  /** 统计时间（ISO 8601）。 */
  updatedAt: string;
}

/** 手动压缩（`/compact`）的结果。 */
export interface CompactResult {
  /** 本次并入摘要的消息条数。 */
  summarized: number;
  /** 压缩后保留的最近消息条数。 */
  remaining: number;
  /** 已被摘要覆盖的消息总条数。 */
  summaryCount: number;
  /** 当前摘要文本。 */
  summary: string;
}

/**
 * 一个 skill 的对外元信息（`skill.list` / 设置页「技能」面板展示）。
 *
 * skill = 一段可复用的操作手册（`SKILL.md`），指导模型用现有工具完成任务；
 * 对外只暴露一行简介 + 触发场景，全文仅在模型调用 `skill_<name>` 时才进入上下文。
 */
export interface SkillInfo {
  /** 唯一标识（目录名；对外工具名是 `skill_<name>`）。 */
  name: string;
  /** 一行简介，作为工具描述常驻模型上下文。 */
  description: string;
  /** 触发场景扩写（辅助模型判断何时调用）。 */
  whenToUse?: string;
  /** 手册正文（创建/编辑回填用；仅 `skill.get` 返回，`skill.list` 不含）。 */
  content?: string;
  /** 是否内置技能（随代码分发、只读；不可编辑/删除）。 */
  builtin?: boolean;
}
