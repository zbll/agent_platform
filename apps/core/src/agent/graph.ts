import {
  AIMessage,
  ToolMessage,
  type AIMessageChunk,
  type BaseMessage,
  type ToolCall,
} from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { Runnable, RunnableConfig } from "@langchain/core/runnables";
import { END, interrupt, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import type { AgentMeta, ApprovalDecision, PendingAction } from "@agent-platform/shared";

import { AgentState, type AgentStateType } from "./state";
import { evaluateToolCall, getTool, listTools } from "../tools/registry";
import type { ToolContext } from "../tools/registry";
// 副作用导入：确保 buildGraph 前所有内置工具已注册。
import "../tools/registerBuiltins";

/**
 * ReAct 图（设计文档 §4.3）：
 *
 *   START → agent → (有 tool_calls?) → approve → (批准?) → execute_tools → agent…
 *                       │无                     │拒绝
 *                       └→ END                  └→ agent（被告知拒绝）
 *
 * approve 节点用 interrupt() 挂起，由外部（server 层）带着用户决策 resume。
 */

/**
 * 模型流式输出的 token 增量经 langgraph config 逐 run 传给 agent 节点，
 * 保证多会话/多连接的 token 各自归位、互不串扰。对应包内协议 token 事件。
 * 不放进 state：token 是传输层体验，不属于图状态快照。
 */
export const TOKEN_SINK_KEY = "agentPlatformTokenSink";
type TokenSink = (text: string) => void;

function tokenSinkOf(config: RunnableConfig): TokenSink | undefined {
  return config.configurable?.[TOKEN_SINK_KEY] as TokenSink | undefined;
}

/** agent 节点：让模型基于历史消息生成回复或工具调用。 */
function makeAgentNode(boundLl: Runnable<BaseMessage[], AIMessage>) {
  return async (s: AgentStateType, config: RunnableConfig) => {
    // 走流式接口：增量文本经 config 里的 token sink 逐段发出（对应协议 token 事件，前端"流式打字"），
    // chunk 聚合为完整回复，与最终存入消息的内容保持一致。
    const sink = tokenSinkOf(config);
    const chunks: unknown[] = [];
    const stream = await boundLl.stream([...s.messages]);
    for await (const raw of stream) {
      chunks.push(raw);
      const content = (raw as AIMessageChunk).content;
      const text = typeof content === "string" ? content : "";
      if (text) sink?.(text);
    }
    // AIMessageChunk.concat 即 langchain 的 chunk 归并（与 concatenate 同源），
    // 同时聚合文本与 tool_calls/toolCallChunks。
    const response = chunks.length
      ? ((chunks as AIMessageChunk[]).reduce((acc, c) => acc.concat(c)) as unknown as AIMessage)
      : ((await boundLl.invoke([...s.messages])) as AIMessage);
    const toolCalls: ToolCall[] = response.tool_calls ?? [];
    return {
      messages: [response],
      pendingCalls: toolCalls.length ? toolCalls : undefined,
    };
  };
}

/**
 * 审批节点：把待审批的工具调用挂起，等待用户决策。
 * resume 的内容即 ApprovalDecision，批准列表之外的调用一律视为拒绝。
 */
async function approvalNode(s: AgentStateType): Promise<Partial<AgentStateType>> {
  const calls = s.pendingCalls ?? [];
  const toolCtx: ToolContext = { workspace: s.context?.workspace };

  const pendingAction: PendingAction = {
    kind: "tool_approval",
    calls: calls.map((c, i) => {
      const tool = getTool(c.name);
      const { risk, reason } = tool
        ? evaluateToolCall(tool, c.args, toolCtx)
        : { risk: "high" as const, reason: "未知工具" };
      return {
        id: c.id ?? `call-${i}`,
        name: c.name,
        args: c.args as Record<string, unknown>,
        risk,
        reason,
      };
    }),
  };

  // 挂起。图运行到此处产出 __interrupt__ 事件，外部 resume 后继续。
  // interrupt 的返回类型不做静态推导，resume 内容约定为 ApprovalDecision。
  const decision = interrupt(pendingAction) as ApprovalDecision;

  const allowed = new Set(decision.allows);
  const approved = calls.filter((c) => c.id && allowed.has(c.id));
  const denied = calls.filter((c) => !c.id || !allowed.has(c.id));

  const deniedMessages: BaseMessage[] = denied.map(
    (c) =>
      new ToolMessage({
        content: `用户拒绝了工具「${c.name}」的调用。`,
        tool_call_id: c.id ?? "",
      }),
  );

  const meta: AgentMeta[] = calls.map((c) => ({
    ts: new Date().toISOString(),
    type: "annotate",
    text: c.id && allowed.has(c.id) ? `授权工具 ${c.name}` : `拒绝工具 ${c.name}`,
  }));

  return {
    approved: approved.length ? approved : undefined,
    pendingCalls: undefined, // 已消费
    messages: deniedMessages,
    meta,
  };
}

/** 执行一个工具调用，结果转成 ToolMessage 回填对话流。 */
async function runTool(call: ToolCall, ctx: ToolContext): Promise<ToolMessage> {
  const tool = getTool(call.name);
  const callId = call.id ?? "";
  if (!tool) {
    return new ToolMessage({
      content: `工具不存在: ${call.name}`,
      tool_call_id: callId,
    });
  }
  try {
    const result = await tool.run(call.args, ctx);
    return new ToolMessage({
      content: typeof result === "string" ? result : JSON.stringify(result),
      tool_call_id: callId,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new ToolMessage({ content: `执行失败: ${msg}`, tool_call_id: callId });
  }
}

/** 执行已批准的工具调用。 */
async function executeToolsNode(s: AgentStateType): Promise<Partial<AgentStateType>> {
  const calls = s.approved ?? [];
  const ctx: ToolContext = { workspace: s.context?.workspace };
  const toolMessages: BaseMessage[] = [];
  const meta: AgentMeta[] = [];

  for (const call of calls) {
    const callId = call.id ?? "";
    meta.push({
      ts: new Date().toISOString(),
      type: "tool",
      tool: {
        kind: "start",
        callId,
        name: call.name,
        summary: JSON.stringify(call.args).slice(0, 250),
      },
    });
    const result = await runTool(call, ctx);
    toolMessages.push(result);
    meta.push({
      ts: new Date().toISOString(),
      type: "tool",
      tool: {
        kind: "end",
        callId,
        name: call.name,
        ok: !/^(执行失败|工具不存在)/.test(result.content as string),
        summary: (result.content as string).slice(0, 250),
      },
    });
  }

  return { messages: toolMessages, meta, approved: undefined };
}

/** 构建并编译图。checkpointer 缺省时用内存版（测试/临时场景）。 */
export function buildGraph(model: BaseChatModel, checkpointer?: BaseCheckpointSaver) {
  // 把注册表里所有工具的 schema 绑给模型。mock 不校验；真实模型据此声明工具。
  // bindTools 在部分模型上可能未实现，未实现时回退到不带工具的原始模型。
  const tools = listTools().map((t) => ({
    name: t.name,
    description: t.description,
    // zod schema 直接可用，langchain 会转成 JSON Schema。
    schema: t.schema,
  }));
  const boundLl = (
    model.bindTools ? model.bindTools(tools) : model
  ) as Runnable<BaseMessage[], AIMessage>;

  const graph = new StateGraph(AgentState)
    .addNode("agent", makeAgentNode(boundLl))
    .addNode("approve", approvalNode)
    .addNode("execute_tools", executeToolsNode)
    .addEdge(START, "agent")
    // agent 之后：本轮有 tool_calls 就进审批，否则结束。
    .addConditionalEdges("agent", (s) => {
      const last = s.messages[s.messages.length - 1];
      return last instanceof AIMessage && (last.tool_calls?.length ?? 0) > 0 ? "approve" : END;
    })
    // 审批之后：有批准的执行，否则回到 agent（让它看到拒绝信息）。
    .addConditionalEdges("approve", (s) =>
      s.approved && s.approved.length > 0 ? "execute_tools" : "agent",
    )
    .addEdge("execute_tools", "agent")
    .compile({ checkpointer: checkpointer ?? new MemorySaver() });

  return graph;
}