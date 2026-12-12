import type { UiMessage } from "@/hooks/useAgent";

/**
 * 计算每条 agent 最终答复要复制的整轮文本。
 *
 * 一轮的起点是最近一条用户消息之后；该轮里所有 agent 输出（含工具调用前后的
 * 中间说明）按发生顺序用换行拼接，避免一次 ReAct 多轮输出只复制到最后一段。
 *
 * @param messages 权威消息列表（与渲染顺序一致）。
 * @returns 消息 id → 复制文本；只有没有工具调用的最终答复才会出现在结果里。
 */
export function buildCopyTexts(messages: UiMessage[]): Map<string, string> {
  const out = new Map<string, string>();
  let roundStart = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    if (m.role === "user") {
      roundStart = i + 1;
      continue;
    }
    if (m.role !== "assistant" || m.toolCalls?.length) continue;
    const texts = messages
      .slice(roundStart, i + 1)
      .filter((x) => x.role === "assistant" && x.content.trim())
      .map((x) => x.content.trim());
    out.set(m.id, texts.join("\n"));
  }
  return out;
}
