import { AIMessage, AIMessageChunk, type BaseMessage, HumanMessage, ToolMessage, type ToolCall } from "@langchain/core/messages";
import { BaseChatModel, type BaseChatModelParams, type BindToolsInput } from "@langchain/core/language_models/chat_models";
import { ChatGenerationChunk, type ChatResult } from "@langchain/core/outputs";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import type { AppConfig } from "../config";

// 开发用假模型：无需任何 key / 网络，专为离线测试与本地演示。
//
// 规则（设计成能测到完整闭环）：
//  - 最后一条用户消息包含「询问|clarify」→ 产生一次 `ask_user` 澄清调用；
//  - 最后一条用户消息包含「执行命令|shell」→ 产生一次 `shell_run` 调用；
//  - 最后一条用户消息包含「编辑文件」→ 产生一次 `file_edit` 调用；
//  - 最后一条用户消息包含「备忘|记录」→ 产生一次 `write_memo` 工具调用；
//  - 最后一条消息是工具结果 → 回答一句（不再调用工具，模拟模型拿到结果后收尾）；
//  - 否则回显收到的消息（前缀 `[mock]`）。
//
// 推理规则刻意做成确定性的（正则 + 分支），让 token 流、审批、持久化
// 这类机制级测试不依赖真实 LLM 的随机性。实现真实 provider 后保留本文件作为
// 离线测试替身（`AGENT_MODEL_PROVIDER=mock`）。

let toolCallSeq = 0;

/**
 * 从消息尾部推断是否要发工具调用（mock 规则：含「备忘|记录」→ write_memo）。
 * 内部逻辑：只有最后一条是 `HumanMessage` 才满足下次调用的语义。
 */
function inferToolCalls(messages: BaseMessage[]): ToolCall[] {
  const last = messages[messages.length - 1];
  if (!(last instanceof HumanMessage)) return [];
  const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  if (/询问|clarify/.test(text)) {
    toolCallSeq += 1;
    return [
      {
        id: `mock-toolcall-${toolCallSeq}`,
        name: "ask_user",
        args: { question: "请补充要处理的具体内容？", options: ["周报", "备忘录"] },
      },
    ];
  }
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
  if (/执行命令|shell/i.test(text)) {
    toolCallSeq += 1;
    return [
      {
        id: `mock-toolcall-${toolCallSeq}`,
        name: "shell_run",
        args: { command: "echo hello-from-shell" },
      },
    ];
  }
  if (/编辑文件/.test(text)) {
    toolCallSeq += 1;
    return [
      {
        id: `mock-toolcall-${toolCallSeq}`,
        name: "file_edit",
        args: { path: "note.md", old_string: "foo", new_string: "bar" },
      },
    ];
  }
  if (/git 状态|git status/i.test(text)) {
    toolCallSeq += 1;
    return [{ id: `mock-toolcall-${toolCallSeq}`, name: "git_status", args: {} }];
  }
  return [];
}

/**
 * 生成一轮的纯文本答复（mock 规则）：
 *  - 上一条是 ToolMessage：按是否被拒绝给出对应收尾语；
 *  - 上一条是 HumanMessage：回显；
 *  - 其余：固定「完成」。
 */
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

/**
 * mock chat model 实现。不参与真实推理，但完整实现 LangChain
 * `BaseChatModel` 的流式契约（`_streamResponseChunks`），因此能驱动
 * 图里的流式 token 事件（见 graph.ts 的 agent 节点）。
 */
export class MockChatModel extends BaseChatModel {
  constructor(fields?: MockModelParams) {
    super(fields as BaseChatModelParams);
    this.modelName = fields?.modelName ?? "mock-default";
  }

  modelName: string;

  /**
   * 记录绑定工具集但**不做 schema 校验**（mock 不在意参数形状）。
   * 保持与真实模型一致的调用形态，让 `buildGraph` 的绑定逻辑走同一路径。
   */
  override bindTools(_tools: BindToolsInput[]): this {
    return this;
  }

  /**
   * 非流式入口（`invoke` 的底层）：按规则直接产出回复或工具调用消息。
   */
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

  /**
   * 流式入口：文本按 4 个字符一片吐出（模拟真实模型的增量），
   * 工具调用则整条一次吐出（内容为空 + tool_calls）。
   * 图里的 agent 节点即用该输出逐片发 `token` 事件。
   */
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

  /**
   * LangChain 要求的类型名（展示/日志用）。
   *
   * @returns 固定为 `mock`。
   */
  _llmType(): string {
    return "mock";
  }

  /**
   * 便于测试直接拿推理结果的辅助入口（绕过图，单测 LLM 规则用）。
   *
   * @param messages 历史消息
   * @returns 生成内容文本（若有）与工具调用列表（若有）
   */
  runForTest(messages: BaseMessage[]): Promise<{ content?: string; toolCalls?: ToolCall[] }> {
    return super.invoke(messages).then((m) => {
      const ai = m as AIMessage;
      return { content: typeof ai.content === "string" ? ai.content : undefined, toolCalls: ai.tool_calls };
    });
  }
}

/**
 * 按配置创建 mock 模型（`AGENT_MODEL_NAME` 透传为 modelName）。
 */
export function createMockChatModel(cfg: AppConfig): MockChatModel {
  return new MockChatModel({ modelName: cfg.model });
}