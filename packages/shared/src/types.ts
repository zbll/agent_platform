/**
 * 领域模型（与 langgraph / langchain 无关的纯数据，供前后端共享）。
 * core 内部用 langchain BaseMessage 承载消息，对外序列化为这里的轻量 DTO。
 */

/** 工具风险等级：低风险自动放行，中高风险走用户审批。 */
export type RiskLevel = "low" | "medium" | "high";

/** 一条等待审批的工具调用（发给前端做审批卡片）。 */
export interface PendingToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  risk: RiskLevel;
  /** 为什么需要审批，展示用。 */
  reason?: string;
}

/**
 * 审批决策。allows 里有的是放行的 callId，其余默认拒绝。
 * edited 预留：放行同时允许用户改写参数（M3 前端支持）。 */
export interface ApprovalDecision {
  allows: string[];
  edited?: Record<string, Record<string, unknown>>;
}

/** 挂起动作：要么是需要审批的工具调用，要么是要用户澄清的问题。 */
export type PendingAction =
  | { kind: "tool_approval"; calls: PendingToolCall[] }
  | { kind: "ask_user"; question: string; options?: string[] };

/** 会话元数据（左侧会话列表展示）。 */
export interface SessionMeta {
  id: string;
  title: string;
  createdAt: string;
  lastActiveAt: string;
  workspace?: string;
  contextCount: number;
}

/** 序列化后的单条消息。 */
export interface ChatItem {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  toolCalls?: ToolCallDto[];
  /** 状态卡片前端需要画展开/收起，给个 hash 或 id。 */
  id?: string;
}

export interface ToolCallDto {
  id: string;
  name: string;
  argsText: string;
}

/** 结构化运行日志（工具开始/结束等），前端据此还原时间线。 */
export type ToolEventPayload =
  | { kind: "start"; callId: string; name: string; summary: string }
  | { kind: "end"; callId: string; name: string; ok: boolean; summary: string };

export interface AgentMeta {
  ts: string;
  type: "tool" | "annotate" | "log";
  tool?: ToolEventPayload;
  text?: string;
}

/** 工具注册表对外暴露的元信息（例如前端展示可用工具、schema）。 */
export interface ToolInfo {
  name: string;
  description: string;
  /** args 的 JSON Schema。 */
  parameters: Record<string, unknown>;
  risk: RiskLevel;
}