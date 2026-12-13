import { Annotation, messagesStateReducer } from "@langchain/langgraph";
import type { BaseMessage, ToolCall } from "@langchain/core/messages";
import type { AgentMeta } from "@agent-platform/shared";

/**
 * 一次上下文压缩的记录（用于在会话记录中展示压缩痕迹）。
 */
export interface CompactionRecord {
  /** 压缩完成时间（ISO 8601）。 */
  ts: string;
  /** 本次并入摘要的消息条数。 */
  summarized: number;
  /** 压缩后保留的最近消息条数。 */
  remaining: number;
  /** 累计已被摘要覆盖的消息条数。 */
  summaryCount: number;
}

/**
 * LangGraph 图状态（设计文档 architecture.md §4.2）。
 *
 * 通道分三类：
 * - **对话流**：`messages` 用 langgraph 内置 reducer 增量合并；
 * - **审批流**：`pendingCalls` / `approved` 都是"当前这一轮"的覆盖语义，
 *   每轮由模型产出、节点消费后即清空，天然表达"此轮待办"；
 * - **上下文/日志**：`meta` 追加合并（结构化时间线），`context` 覆盖（会话级配置）。
 *
 * ## 一个反直觉的设计：挂起中的审批不在 state 里
 *
 * `approve` 节点执行到 `interrupt(pendingAction)` 时**尚未 return**，该步的
 * 通道写入写不进 checkpoint（langgraph 只在节点结束后落盘）。因此审批内容
 * 一律经 `__interrupt__` 事件直接传达给前端，`resume` 时再以 `Command.resume`
 * 传回决策。理解这一点才不会在"如何取回挂起内容"上走弯路。
 *
 * 所有字段走 `Annotation.Root`，后续加新通道只增不改。
 */
export const AgentState = Annotation.Root({
  /** 对话消息流（用户、模型、工具结果混排），增量合并。 */
  messages: Annotation<BaseMessage[]>({ reducer: messagesStateReducer }),

  /** agent 节点产出、等待审批的 tool_calls；审批节点消费后置回 undefined。 */
  pendingCalls: Annotation<ToolCall[] | undefined>({ reducer: (_prev, next) => next }),

  /** 审批通过、待执行的 tool_calls；execute_tools 执行后置回 undefined。 */
  approved: Annotation<ToolCall[] | undefined>({ reducer: (_prev, next) => next }),

  /** 结构化运行日志（工具开始/结束、授权/拒绝标注），追加合并，供前端还原时间线。 */
  meta: Annotation<AgentMeta[]>({ reducer: (a, b) => (a ?? []).concat(b ?? []) }),

  /** 较早对话的摘要；模型只看到摘要 + summaryCount 之后的消息。 */
  summary: Annotation<string | undefined>({ reducer: (_prev, next) => next }),

  /** 已被摘要覆盖的消息条数（完整消息仍保留在 messages 中供前端回看）。 */
  summaryCount: Annotation<number>({ reducer: (_prev, next) => next, default: () => 0 }),

  /** 压缩事件记录（覆盖语义，调用方负责追加）；分支/回放截断时清空。 */
  compactions: Annotation<CompactionRecord[]>({ reducer: (_prev, next) => next, default: () => [] }),

  /** 会话级上下文（当前仅工作区目录），覆盖语义。 */
  context: Annotation<{ workspace?: string }>({ reducer: (_prev, next) => next }),
});

/** 图状态的具体实例类型（节点函数签名里的 `s: AgentStateType`）。 */
export type AgentStateType = typeof AgentState.State;