import {
  HumanMessage,
  SystemMessage,
  type BaseMessage,
  type ToolMessage,
} from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { countTokens } from "../context";

// 长会话压缩：把较早的消息交给模型总结成一段摘要，之后只把
// 「摘要 + 最近消息」发给模型，原消息仍保留在 checkpoint 里供前端回看。
//
// 边界规则：保留段必须从一条 HumanMessage 开始，避免把 tool_call / ToolMessage
// 拆散；摘要只覆盖 summaryCount 之前的消息，下一轮可增量续写。

/** 至少保留的最近消息条数。 */
export const MIN_KEEP_MESSAGES = 4;
/** 最多保留的最近消息条数。 */
export const MAX_KEEP_MESSAGES = 20;
/** 默认触发比例：占上下文窗口 75% 时开始压缩。 */
export const DEFAULT_COMPACT_RATIO = 0.75;
/** 单次摘要请求的最大输入 token（再大就分块）。 */
const DEFAULT_SUMMARY_BUDGET = 24_000;

/** 把一条消息拍平成摘要/计数用文本。 */
function flatMessage(m: BaseMessage): string {
  const role = m instanceof HumanMessage ? "user" : m.getType() === "ai" ? "assistant" : "tool";
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  const calls =
    m.getType() === "ai" && (m as { tool_calls?: unknown }).tool_calls
      ? ` tool_calls=${JSON.stringify((m as { tool_calls?: unknown }).tool_calls)}`
      : "";
  const toolId = m.getType() === "tool" ? ` tool_call_id=${(m as ToolMessage).tool_call_id}` : "";
  return `${role}: ${content}${calls}${toolId}`;
}

/** 估算单条消息的 token。 */
function messageTokens(m: BaseMessage): number {
  return countTokens(flatMessage(m)) + 4;
}

/**
 * 计算模型实际看到的 token 数（摘要 + 最近消息）。
 *
 * @param messages 完整消息流。
 * @param summary 已有摘要。
 * @param summaryCount 已被摘要覆盖的消息条数。
 * @returns 估算 token。
 */
export function effectiveTokens(
  messages: BaseMessage[],
  summary: string | undefined,
  summaryCount: number,
): number {
  const recent = messages.slice(clampCount(summaryCount, messages.length));
  return (
    countTokens(summary ? `对话摘要：${summary}` : "") +
    recent.reduce((sum, m) => sum + messageTokens(m), 0)
  );
}

/**
 * 判断是否需要压缩，并给出摘要边界。
 *
 * @param input 消息、摘要进度、上下文窗口与触发比例。
 * @returns `cutoff`（摘要覆盖到该下标）与待摘要消息；无需压缩时返回 null。
 */
export function planCompaction(input: {
  messages: BaseMessage[];
  summary?: string;
  summaryCount: number;
  contextWindow: number;
  ratio?: number;
}): { cutoff: number; messagesToSummarize: BaseMessage[] } | null {
  const { messages, summary, contextWindow } = input;
  const summaryCount = clampCount(input.summaryCount, messages.length);
  const ratio = input.ratio ?? DEFAULT_COMPACT_RATIO;
  if (contextWindow <= 0) return null;
  if (effectiveTokens(messages, summary, summaryCount) <= contextWindow * ratio) return null;

  const keepBudget = Math.max(200, Math.floor(contextWindow * 0.35));
  let cutoff = messages.length;
  let kept = 0;
  let keptTokens = 0;
  while (cutoff > summaryCount && kept < MAX_KEEP_MESSAGES) {
    const next = messageTokens(messages[cutoff - 1]!);
    if (kept >= MIN_KEEP_MESSAGES && keptTokens + next > keepBudget) break;
    keptTokens += next;
    cutoff--;
    kept++;
  }

  // 保留段从用户消息开始，避免 ToolMessage 失去对应的 tool_call。
  while (cutoff < messages.length && !(messages[cutoff] instanceof HumanMessage)) cutoff++;
  if (cutoff >= messages.length || cutoff <= summaryCount) return null;

  const messagesToSummarize = messages.slice(summaryCount, cutoff);
  return messagesToSummarize.length ? { cutoff, messagesToSummarize } : null;
}

/**
 * 强制压缩（用户输入 `/compact`）：不受阈值限制，保留最近 `keep` 条消息。
 *
 * @param messages 完整消息流。
 * @param summaryCount 已被摘要覆盖的消息条数。
 * @param keep 保留的最近消息条数。
 * @returns 摘要边界与待摘要消息；没有可压缩内容时返回 null。
 */
export function planForcedCompaction(
  messages: BaseMessage[],
  summaryCount: number,
  keep = 8,
): { cutoff: number; messagesToSummarize: BaseMessage[] } | null {
  const count = clampCount(summaryCount, messages.length);
  let cutoff = Math.max(count, messages.length - Math.max(2, keep));
  // 保留段从用户消息开始，避免拆散工具调用与结果。
  while (cutoff < messages.length && !(messages[cutoff] instanceof HumanMessage)) cutoff++;
  if (cutoff >= messages.length || cutoff <= count) return null;
  const messagesToSummarize = messages.slice(count, cutoff);
  return messagesToSummarize.length ? { cutoff, messagesToSummarize } : null;
}

/**
 * 构造发给模型的消息视图：摘要（System）+ summaryCount 之后的最近消息。
 *
 * @param messages 完整消息流。
 * @param summary 已有摘要。
 * @param summaryCount 已被摘要覆盖的消息条数。
 * @returns 模型输入消息。
 */
export function buildModelView(
  messages: BaseMessage[],
  summary: string | undefined,
  summaryCount: number,
): BaseMessage[] {
  const recent = messages.slice(clampCount(summaryCount, messages.length));
  if (!summary) return recent;
  return [
    new SystemMessage({
      content: `以下是之前对话的摘要，请结合它继续回答；摘要之后是最近的原始消息。\n\n${summary}`,
    }),
    ...recent,
  ];
}

/**
 * 调用模型把旧消息压缩成摘要；输入过大时分块续写。
 *
 * @param model 未绑定工具的 chat model（避免摘要请求触发工具调用）。
 * @param previous 已有摘要。
 * @param messages 本次要并入摘要的旧消息。
 * @param maxInputTokens 单次请求的消息输入上限。
 * @returns 合并后的摘要。
 * @throws 模型调用失败时抛错，由调用方回退到未压缩视图。
 */
export async function summarizeMessages(
  model: BaseChatModel,
  previous: string | undefined,
  messages: BaseMessage[],
  maxInputTokens = DEFAULT_SUMMARY_BUDGET,
): Promise<string> {
  const budget = Math.max(1_000, maxInputTokens);
  let summary = previous?.trim() || "";

  for (const chunk of chunkMessages(messages, budget)) {
    const prompt = [
      "你是对话压缩器。请把已有摘要与新增历史合并成一段简洁中文摘要。",
      "保留：用户目标与约束、已确认的事实与决定、已完成和未完成的操作及其结果。",
      "不要编造，不要输出寒暄，直接输出摘要正文。",
      summary ? `\n已有摘要：\n${summary}` : "",
      `\n新增历史：\n${chunk}`,
    ].join("\n");
    const result = await model.invoke([new HumanMessage(prompt)]);
    const text = messageContent(result);
    if (text.trim()) summary = truncateToTokens(text.trim(), Math.min(4_000, budget));
  }
  return summary;
}

/** 摘要单次请求的消息输入预算（按窗口比例，设置上限）。 */
export function summaryBudgetFor(contextWindow: number): number {
  return Math.min(DEFAULT_SUMMARY_BUDGET, Math.max(1_000, Math.floor(contextWindow * 0.25)));
}

/** 把消息按 token 预算切成若干文本块；单条过长时截断。 */
function chunkMessages(messages: BaseMessage[], budget: number): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const m of messages) {
    const text = truncateToTokens(flatMessage(m), budget);
    const size = countTokens(text) + 4;
    if (current.length > 0 && tokens + size > budget) {
      chunks.push(current.join("\n"));
      current = [];
      tokens = 0;
    }
    current.push(text);
    tokens += size;
  }
  if (current.length > 0) chunks.push(current.join("\n"));
  return chunks;
}

/** 按 token 预算截断文本（二分字符长度，近似即可）。 */
function truncateToTokens(text: string, maxTokens: number): string {
  if (countTokens(text) <= maxTokens) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (countTokens(text.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

/** 取出模型回复的文本内容。 */
function messageContent(message: unknown): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join("");
  }
  return "";
}

/** 把下标限制在 [0, length]。 */
function clampCount(value: number, length: number): number {
  return Math.max(0, Math.min(Math.floor(value) || 0, length));
}
