import type { ToolCallDto } from "@agent-platform/shared";
import type { UiMessage } from "@/hooks/useAgent";

interface ToolEntry {
  call: ToolCallDto;
  result?: UiMessage;
}

/** 会话时间线：普通消息、单个工具调用，或连续工具调用折叠组。 */
export type TimelineItem =
  | { type: "message"; key: string; message: UiMessage }
  | { type: "tool"; key: string; call: ToolCallDto; result?: UiMessage }
  | { type: "tool-group"; key: string; calls: ToolEntry[] };

/**
 * 把消息流整理成"消息 + 内联工具卡片"的时间线。
 *
 * - assistant 消息里的 `tool_calls` 与其后的 tool 结果（`toolCallId` 相同）合并；
 * - 连续的工具调用（中间没有正文/用户消息）折叠成一个工具组，避免一次运行刷出一长串卡片；
 * - 有正文的 assistant 消息作为普通消息展示，其后的调用另行成组。
 *
 * @param messages 会话消息（含 tool 结果）。
 * @returns 按展示顺序排列的消息/工具/工具组。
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
  let pending: (ToolEntry & { owner: string })[] = [];
  let seq = 0;

  const flush = () => {
    if (pending.length === 0) return;
    const first = pending[0]!;
    if (pending.length === 1) {
      items.push({
        type: "tool",
        key: `tool:${first.owner}:${first.call.id || seq}`,
        call: first.call,
        result: first.result,
      });
    } else {
      items.push({
        type: "tool-group",
        key: `group:${first.owner}:${first.call.id || seq}#${seq}`,
        calls: pending.map(({ call, result }) => ({ call, result })),
      });
    }
    seq += 1;
    pending = [];
  };

  for (const m of messages) {
    // 已配对的工具结果挂到调用卡片上，不再单独渲染。
    if (m.role === "tool" && m.toolCallId && callIds.has(m.toolCallId)) continue;

    if (m.role === "assistant" && m.toolCalls?.length) {
      // 有正文时先展示正文，工具调用从这之后开始累积（可与后续空正文调用合并）。
      if (m.content.trim()) {
        flush();
        items.push({ type: "message", key: m.id, message: m });
      }
      for (const call of m.toolCalls) {
        pending.push({ call, result: results.get(call.id), owner: m.id });
      }
      continue;
    }

    flush();
    items.push({ type: "message", key: m.id, message: m });
  }
  flush();
  return items;
}
