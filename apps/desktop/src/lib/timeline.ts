import type { ToolCallDto } from "@agent-platform/shared";
import type { UiMessage } from "@/hooks/useAgent";

/** 会话时间线：普通消息，或与结果配对的工具调用。 */
export type TimelineItem =
  | { type: "message"; key: string; message: UiMessage }
  | { type: "tool"; key: string; call: ToolCallDto; result?: UiMessage };

/**
 * 把消息流整理成"消息 + 内联工具卡片"的时间线。
 *
 * assistant 消息里的 `tool_calls` 与其后的 tool 结果（`toolCallId` 相同）
 * 合并成一条工具卡片，避免工具调用与结果分成两块、并一律堆在会话末尾。
 */
export function buildTimeline(messages: UiMessage[]): TimelineItem[] {
  const results = new Map<string, UiMessage>();
  const callIds = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant") {
      for (const call of m.toolCalls ?? []) callIds.add(call.id);
    } else if (m.role === "tool" && m.toolCallId) {
      results.set(m.toolCallId, m);
    }
  }

  const items: TimelineItem[] = [];
  for (const m of messages) {
    // 已配对的工具结果挂到调用卡片上，不再单独渲染。
    if (m.role === "tool" && m.toolCallId && callIds.has(m.toolCallId)) continue;
    items.push({ type: "message", key: m.id, message: m });
    if (m.role === "assistant" && m.toolCalls?.length) {
      for (const call of m.toolCalls) {
        items.push({
          type: "tool",
          key: `${m.id}:${call.id}`,
          call,
          result: results.get(call.id),
        });
      }
    }
  }
  return items;
}
