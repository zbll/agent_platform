import { Annotation, messagesStateReducer } from "@langchain/langgraph";
import type { BaseMessage, ToolCall } from "@langchain/core/messages";
import type { AgentMeta } from "@agent-platform/shared";

/**
 * 图状态（设计文档 §4.2）。
 * messages 存对话流，元通道(meta)记结构化日志，审批相关通道均为覆盖语义。
 * 注意：挂起中的审批信息不放在 state 里——interrupt() 挂起时节点尚未 return，
 * 该步的 writes 写不进 checkpoint，审批内容由 __interrupt__ 事件直接传达。
 */
export const AgentState = Annotation.Root({
  /** 对话消息（增量合并）。 */
  messages: Annotation<BaseMessage[]>({ reducer: messagesStateReducer }),

  /** agent 节点产出、等审批的 tool_calls。 */
  pendingCalls: Annotation<ToolCall[] | undefined>({ reducer: (_prev, next) => next }),

  /** 审批通过、待执行的 tool_calls。 */
  approved: Annotation<ToolCall[] | undefined>({ reducer: (_prev, next) => next }),

  /** 结构化运行日志。 */
  meta: Annotation<AgentMeta[]>({ reducer: (a, b) => (a ?? []).concat(b ?? []) }),

  /** 会话上下文（工作区等）。 */
  context: Annotation<{ workspace?: string }>({ reducer: (_prev, next) => next }),
});

export type AgentStateType = typeof AgentState.State;