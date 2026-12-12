import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatItem } from "@agent-platform/shared";

/**
 * 把 langchain BaseMessage 序列化为对外 ChatItem。
 *
 * - `Human`→user、`AI`→assistant、其余→tool（system 预留）；
 * - 非字符串 content 会 JSON 序列化（多模态/结构化内容兜底）；
 * - AI 消息携带的 tool_calls 转成 `toolCalls` 数组（id/name/argsText）；
 * - tool 消息带 `toolCallId`，前端据此把结果挂到对应卡片；
 * - `additional_kwargs.ts` 转成消息时间。
 *
 * @param m 任意 BaseMessage（langchain 内部形态）。
 * @returns 前端可直接渲染的对外形态。
 */
export function serializeMessage(m: BaseMessage): ChatItem {
  const role = m instanceof HumanMessage ? "user" : m instanceof AIMessage ? "assistant" : "tool";
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  const item: ChatItem = { role, content };
  if (m instanceof AIMessage && m.tool_calls?.length) {
    item.toolCalls = m.tool_calls.map((c) => ({
      id: c.id ?? "",
      name: c.name,
      argsText: JSON.stringify(c.args),
    }));
  }
  if (m instanceof ToolMessage) {
    item.toolCallId = m.tool_call_id;
  }
  const ts = m.additional_kwargs?.ts;
  if (typeof ts === "string") item.ts = ts;
  return item;
}

/**
 * 把一条消息压成用于 token 估算的文本。
 *
 * @param m 任意 BaseMessage。
 * @returns 包含角色、内容、工具调用/结果 id 的文本。
 */
export function messageText(m: BaseMessage): string {
  const role = m instanceof HumanMessage ? "user" : m instanceof AIMessage ? "assistant" : "tool";
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  const calls =
    m instanceof AIMessage && m.tool_calls?.length
      ? ` tool_calls=${JSON.stringify(m.tool_calls)}`
      : "";
  const toolId = m instanceof ToolMessage ? ` tool_call_id=${m.tool_call_id}` : "";
  return `${role}: ${content}${calls}${toolId}`;
}
