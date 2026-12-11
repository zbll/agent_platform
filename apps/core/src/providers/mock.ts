import { AIMessage, AIMessageChunk, type BaseMessage, HumanMessage, ToolMessage, type ToolCall } from "@langchain/core/messages";
import { BaseChatModel, type BaseChatModelParams, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { ChatGenerationChunk, type ChatResult } from "@langchain/core/outputs";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import type { AppConfig } from "../config";

/**
 * 开发用假模型：无需任何 key / 网络。
 *
 * 规则（便于测试闭环）：
 *  - 若最后一条用户消息包含「备忘|记录」，则产生一次 write_memo 工具调用；
 *  - 若最后一条消息是工具结果，则回答一句（不再调用工具）;
 *  - 否则回显收到的消息。
 *
 * 实现真实 provider 后，本文件保留作为离线测试替身。
 */

let toolCallSeq = 0;

function inferToolCalls(messages: BaseMessage[]): ToolCall[] {
  const last = messages[messages.length - 1];
  if (!(last instanceof HumanMessage)) return [];
  const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  if (/备忘|记录/.test(text)) {
    toolCallSeq += 1;
    return [
      {
        id: `mock-toolcall-${toolCallSeq}`,
        name: "write_memo",
        args: { filename: "note.md", content: "今天推进了 agent platform 骨架。" },
      },
    ];
  }
  return [];
}

function respond(messages: BaseMessage[]): string {
  const last = messages[messages.length - 1];
  if (last instanceof ToolMessage) {
    return /拒绝/.test(last.content as string)
      ? "好的，已按你的要求取消对应的操作，不再执行。"
      : "已为你执行完成。";
  }
  if (last instanceof HumanMessage) {
    const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
    return `[mock] 收到：${text.slice(0, 80)}`;
  }
  return "[mock] 完成。";
}

interface MockModelParams extends BaseChatModelParams {
  modelName?: string;
}

export class MockChatModel extends BaseChatModel {
  constructor(fields?: MockModelParams) {
    super(fields as BaseChatModelParams);
    this.modelName = fields?.modelName ?? "mock-default";
  }

  modelName: string;
  private boundTools?: BindToolsInput[];

  /** mock 不参与工具 schema 校验，仅记录。真实 provider 各自处理 schema。 */
  override bindTools(tools: BindToolsInput[]): this {
    this.boundTools = tools;
    return this;
  }

  override async _generate(
    messages: BaseMessage[],
    _options: this["ParsedCallOptions"],
    _runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    const calls = inferToolCalls(messages);
    if (calls.length) {
      const message = new AIMessage({
        content: "让我来处理这个任务。",
        tool_calls: calls,
      });
      return { generations: [{ text: "让我来处理这个任务。", message }] };
    }
    const text = respond(messages);
    return { generations: [{ text, message: new AIMessage(text) }] };
  }

  /** 流式输出：按 4 个字符吐出文本，或一次吐出一条工具调用。 */
  override async *_streamResponseChunks(
    messages: BaseMessage[],
    _options: this["ParsedCallOptions"],
    _runManager?: CallbackManagerForLLMRun,
  ): AsyncGenerator<ChatGenerationChunk> {
    const calls = inferToolCalls(messages);
    if (calls.length) {
      yield new ChatGenerationChunk({
        text: "",
        message: new AIMessageChunk({
          content: "",
          tool_calls: calls,
        }),
      });
      return;
    }
    const text = respond(messages);
    for (const token of text.match(/.{1,4}/gs) ?? []) {
      yield new ChatGenerationChunk({
        text: token,
        message: new AIMessageChunk({ content: token }),
      });
    }
  }

  _llmType(): string {
    return "mock";
  }

  /** 便于测试直接拿推理的辅助入口。 */
  runForTest(messages: BaseMessage[]): Promise<{ content?: string; toolCalls?: ToolCall[] }> {
    return super.invoke(messages).then((m) => {
      const ai = m as AIMessage;
      return { content: typeof ai.content === "string" ? ai.content : undefined, toolCalls: ai.tool_calls };
    });
  }
}

export function createMockChatModel(cfg: AppConfig): MockChatModel {
  return new MockChatModel({ modelName: cfg.model });
}