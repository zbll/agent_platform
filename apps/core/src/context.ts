import { getEncoding } from "js-tiktoken";
import type { ContextCategory, ContextStats } from "@agent-platform/shared";

// 上下文占用估算：
// - token 用 cl100k_base 计数（与多数 OpenAI/Claude 分词近似）；
// - 窗口大小优先用 provider 模型列表返回值，缺失时按模型名粗略匹配（未知模型 128k）；
// - 只统计消息、工具定义与系统提示，不含服务端内部开销，属于估算值。

let encoder: ReturnType<typeof getEncoding> | undefined;

/**
 * 统计一段文本的 token 数（cl100k_base）。
 *
 * 首次调用会加载分词器 ranks；空文本返回 0。
 *
 * @param text 待统计文本。
 * @returns 估算 token 数。
 */
export function countTokens(text: string): number {
  if (!text) return 0;
  encoder ??= getEncoding("cl100k_base");
  return encoder.encode(text).length;
}

/**
 * 按模型名推断上下文窗口（token）。
 *
 * 仅在 provider 模型列表没有返回 `context_window` 时作为回退。
 *
 * @param model 模型名（大小写不敏感）。
 * @returns 推断的窗口大小；未知模型回退 128k。
 */
export function contextWindowFor(model: string): number {
  const m = model.toLowerCase();
  if (m.includes("claude")) return 200_000;
  if (m.includes("gemini")) return 1_000_000;
  if (m.includes("deepseek")) return 64_000;
  if (m.startsWith("gpt-3.5")) return 16_385;
  if (m.startsWith("gpt-4o") || m.startsWith("gpt-4.1") || m.startsWith("gpt-4-turbo")) return 128_000;
  if (m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4")) return 200_000;
  if (m.includes("qwen") || m.includes("glm") || m.includes("doubao") || m.includes("hunyuan")) {
    return 128_000;
  }
  return 128_000;
}

export interface ContextStatsInput {
  sessionId: string;
  model: string;
  /** 已序列化为文本的消息（角色 + 内容 + 工具调用/结果）。 */
  messages: string[];
  /** 绑定给模型的工具定义（name/description/parameters）。 */
  tools: unknown;
  /** 系统提示；当前实现为空。 */
  systemPrompt?: string;
  /** provider 模型列表返回的上下文窗口；缺省时按模型名推断。 */
  contextWindow?: number;
}

const MESSAGE_OVERHEAD = 4;

/**
 * 计算上下文占用分类与百分比。
 *
 * @param input 会话 id、模型名、消息文本、工具定义、系统提示与可选真实窗口。
 * @returns 各分类 token/百分比及合计占用。
 */
export function computeContextStats(input: ContextStatsInput): ContextStats {
  const messageTokens =
    input.messages.reduce((sum, text) => sum + countTokens(text) + MESSAGE_OVERHEAD, 0);
  const toolTokens = countTokens(JSON.stringify(input.tools ?? []));
  const systemTokens = countTokens(input.systemPrompt ?? "");

  const contextWindow =
    input.contextWindow && input.contextWindow > 0
      ? input.contextWindow
      : contextWindowFor(input.model);
  const percent = (tokens: number) =>
    contextWindow > 0 ? Math.min(100, Math.round((tokens / contextWindow) * 10_000) / 100) : 0;

  const categories: ContextCategory[] = [
    { key: "messages", label: "对话消息", tokens: messageTokens, percent: percent(messageTokens) },
    { key: "tools", label: "工具定义", tokens: toolTokens, percent: percent(toolTokens) },
    { key: "system", label: "系统提示", tokens: systemTokens, percent: percent(systemTokens) },
  ];
  const usedTokens = messageTokens + toolTokens + systemTokens;

  return {
    sessionId: input.sessionId,
    model: input.model,
    contextWindow,
    usedTokens,
    percent: percent(usedTokens),
    categories,
    updatedAt: new Date().toISOString(),
  };
}
