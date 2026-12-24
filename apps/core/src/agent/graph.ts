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
import type { AgentMeta, ApprovalDecision, PendingAction, ToolEventPayload } from "@agent-platform/shared";

import { AgentState, type AgentStateType, type CompactionRecord } from "./state";
import {
  buildModelView,
  planCompaction,
  summarizeMessages,
  summaryBudgetFor,
} from "./compaction";
import { evaluateToolCall, getTool, listTools } from "../tools/registry";
import type { ToolContext } from "../tools/registry";
import { matchPermissionRule, readWorkspacePermissions } from "../tools/permissions";
// 副作用导入：确保 buildGraph 前所有内置工具已注册。
import "../tools/registerBuiltins";

// ReAct 图（设计文档 §4.3）：
//
//   START → agent → (有 tool_calls?) → approve → (批准?) → execute_tools → agent…
//                       │无          │含 ask_user        │拒绝
//                       └→ END       └→ ask →…          └→ agent（被告知拒绝）
//
// approve / ask 两个节点用 interrupt() 挂起，由外部（server 层）带着用户决策/回答 resume。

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

/**
 * 工具生命周期事件（start/end）同样经 config 逐 run 传给 execute_tools 节点，
 * 转成协议 `tool` 事件供前端渲染工具卡片（展开/收起）。与 token sink 同一设计：
 * 走 config 保证多会话/多连接各自归位，不进 state。
 */
export const TOOL_SINK_KEY = "agentPlatformToolSink";
type ToolSink = (payload: ToolEventPayload) => void;

function toolSinkOf(config: RunnableConfig): ToolSink | undefined {
  return config.configurable?.[TOOL_SINK_KEY] as ToolSink | undefined;
}

/**
 * 会话级免审批工具集合（`Set<string>`，工具有效名），经 config 逐 run 传入。
 * 用户在某轮审批里标记「本会话免审批」后，运行时把工具名加进该集合，
 * 后续轮到同一工具时审批节点直接放行、不再挂起。
 */
export const EXEMPT_TOOLS_KEY = "agentPlatformExemptTools";
type ExemptTools = Set<string>;

function exemptToolsOf(config: RunnableConfig): ExemptTools | undefined {
  return config.configurable?.[EXEMPT_TOOLS_KEY] as ExemptTools | undefined;
}

/**
 * 创建 skill 的回调，经 config 逐 run 传入（供 `create_skill` 工具落盘新技能）。
 * 未注入时工具会报错（如测试场景）。
 */
export const CREATE_SKILL_KEY = "agentPlatformCreateSkill";
type CreateSkill = (name: string, content: string) => { name: string; description: string };

function createSkillOf(config: RunnableConfig): CreateSkill | undefined {
  return config.configurable?.[CREATE_SKILL_KEY] as CreateSkill | undefined;
}

/**
 * 构建 agent 节点：让模型基于历史消息生成回复或工具调用。
 *
 * 上下文占用超过窗口阈值时，先调用未绑定工具的模型把较早消息压缩成摘要，
 * 本轮只把「摘要 + 最近消息」发给模型；摘要与覆盖条数写回图状态，下一轮复用。
 *
 * @param boundLl 已绑定工具 schema 的 chat model。
 * @param rawModel 未绑定工具的模型（摘要请求用，避免误触发工具调用）。
 * @param getContextWindow 当前模型的上下文窗口；返回 0 表示不压缩。
 * @param compactRatio 触发压缩的比例。
 * @returns langgraph 节点函数（流式输出经 token sink 转发）。
 */
function makeAgentNode(
  boundLl: Runnable<BaseMessage[], AIMessage>,
  rawModel: BaseChatModel,
  getContextWindow: () => number,
  compactRatio?: number,
) {
  return async (s: AgentStateType, config: RunnableConfig) => {
    let summary = s.summary;
    let summaryCount = s.summaryCount ?? 0;
    let compacted = false;
    let compaction: CompactionRecord | undefined;

    const contextWindow = getContextWindow();
    if (contextWindow > 0) {
      const plan = planCompaction({
        messages: s.messages,
        summary,
        summaryCount,
        contextWindow,
        ratio: compactRatio,
      });
      if (plan) {
        try {
          const next = await summarizeMessages(
            rawModel,
            summary,
            plan.messagesToSummarize,
            summaryBudgetFor(contextWindow),
          );
          if (!next.trim()) throw new Error("摘要为空");
          summary = next;
          summaryCount = plan.cutoff;
          compacted = true;
          compaction = {
            ts: new Date().toISOString(),
            summarized: plan.messagesToSummarize.length,
            remaining: s.messages.length - plan.cutoff,
            summaryCount: plan.cutoff,
          };
        } catch {
          // 摘要失败不阻断本轮：回退到未压缩视图，下一轮再尝试。
          summary = s.summary;
          summaryCount = s.summaryCount ?? 0;
        }
      }
    }

    const modelMessages = buildModelView(s.messages, summary, summaryCount);
    // 走流式接口：增量文本经 config 里的 token sink 逐段发出（对应协议 token 事件，前端"流式打字"），
    // chunk 聚合为完整回复，与最终存入消息的内容保持一致。
    const sink = tokenSinkOf(config);
    const chunks: unknown[] = [];
    const stream = await boundLl.stream(modelMessages);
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
      : ((await boundLl.invoke(modelMessages)) as AIMessage);
    // 记录 agent 消息的完成时间；前端只给"没有工具调用的最终答复"展示时间。
    response.additional_kwargs = {
      ...(response.additional_kwargs ?? {}),
      ts: new Date().toISOString(),
    };
    const toolCalls: ToolCall[] = response.tool_calls ?? [];
    return {
      messages: [response],
      pendingCalls: toolCalls.length ? toolCalls : undefined,
      ...(compacted
        ? { summary, summaryCount, compactions: [...(s.compactions ?? []), compaction!] }
        : {}),
    };
  };
}

/**
 * 审批节点：把待审批的工具调用挂起，等待外部（server 层）resume 用户决策。
 *
 * 流程：把源自 `pendingCalls` 的每个调用与工具注册表比对，算出风险等级后组装
 * `PendingAction` → `interrupt(pendingAction)` 挂起（经 `__interrupt__` 事件
 * 发前端渲染审批卡片）→ 挂起期间节点不 return，写不进 checkpoint →
 * 外部以 `Command({ resume: decision })` 恢复，`decision` 即 {ApprovalDecision}。
 *
 * **会话级免审批**：经 config 传入的 `EXEMPT_TOOLS_KEY` 集合里的工具直接放行、
 * 不进入挂起；若整批调用都免审批则完全不 interrupt。
 *
 * **放行语义**：`decision.allows` 里的 callId 视为批准，其余一律拒绝——
 * "只放行 + 默认拒绝"让批量审批与"全拒"都走同一结构。被拒的工具回填一条
 * `ToolMessage` 供模型在下一轮看到"用户拒绝了 X"。
 *
 * 注意：{@link ApprovalDecision} 防止任意 resume 值（类型校验在 server/resume 层）。
 */
async function approvalNode(
  s: AgentStateType,
  config: RunnableConfig,
): Promise<Partial<AgentStateType>> {
  const calls = s.pendingCalls ?? [];
  const toolCtx: ToolContext = { workspace: s.context?.workspace, createSkill: createSkillOf(config) };
  const exempt = exemptToolsOf(config);
  // 工作区权限规则（`.agent/settings.local.json`）：每轮审批现读一次。
  const workspacePerms = await readWorkspacePermissions(toolCtx.workspace);

  // 拆成「已获免审批」与「需要询问」两组，前者直接放行、不挂起。
  // 免审批来源：先会话级（按工具名），再工作区权限规则（Claude Code 风格）。
  const autoApproved: ToolCall[] = [];
  const needApproval: ToolCall[] = [];
  const autoMeta: AgentMeta[] = [];
  const now = () => new Date().toISOString();
  for (const c of calls) {
    if (exempt?.has(c.name)) {
      autoApproved.push(c);
      autoMeta.push({ ts: now(), type: "annotate", text: `本会话免审批：${c.name}` });
      continue;
    }
    const args = (c.args ?? {}) as Record<string, unknown>;
    const rule = workspacePerms.allow.find((r) => matchPermissionRule(r, c.name, args));
    if (rule) {
      autoApproved.push(c);
      autoMeta.push({ ts: now(), type: "annotate", text: `工作区权限允许：${rule}` });
      continue;
    }
    needApproval.push(c);
  }

  const meta: AgentMeta[] = [...autoMeta];
  if (workspacePerms.malformed) {
    meta.push({ ts: now(), type: "annotate", text: "工作区权限文件 .agent/settings.local.json 格式非法，已按无规则处理" });
  }

  // 整批都免审批：不挂起，直接进入执行。
  if (needApproval.length === 0) {
    return {
      approved: autoApproved.length ? autoApproved : undefined,
      pendingCalls: undefined,
      meta,
    };
  }

  const pendingCalls = await Promise.all(
    needApproval.map(async (c, i) => {
      const tool = getTool(c.name);
      const { risk, reason } = tool
        ? evaluateToolCall(tool, c.args, toolCtx)
        : { risk: "high" as const, reason: "未知工具" };
      const preview = tool?.preview
        ? await Promise.resolve(tool.preview(c.args, toolCtx)).catch(() => undefined)
        : undefined;
      return {
        id: c.id ?? `call-${i}`,
        name: c.name,
        args: c.args as Record<string, unknown>,
        risk,
        reason,
        ...(preview?.diff ? { diff: preview.diff } : {}),
      };
    }),
  );
  const pendingAction: PendingAction = { kind: "tool_approval", calls: pendingCalls };

  // 挂起。图运行到此处产出 __interrupt__ 事件，外部 resume 后继续。
  // interrupt 的返回类型不做静态推导，resume 内容约定为 ApprovalDecision。
  const decision = interrupt(pendingAction) as ApprovalDecision;

  const allowed = new Set(decision.allows);
  const decidedApproved = needApproval.filter((c) => c.id && allowed.has(c.id));
  const denied = needApproval.filter((c) => !c.id || !allowed.has(c.id));

  const deniedMessages: BaseMessage[] = denied.map(
    (c) =>
      new ToolMessage({
        content: `用户拒绝了工具「${c.name}」的调用。`,
        tool_call_id: c.id ?? "",
      }),
  );

  for (const c of needApproval) {
    meta.push({
      ts: now(),
      type: "annotate",
      text: c.id && allowed.has(c.id) ? `授权工具 ${c.name}` : `拒绝工具 ${c.name}`,
    });
  }

  const approved = [...autoApproved, ...decidedApproved];
  return {
    approved: approved.length ? approved : undefined,
    pendingCalls: undefined, // 已消费
    messages: deniedMessages,
    meta,
  };
}

/**
 * 澄清节点：处理 agent 产出的 `ask_user` 调用，挂起等用户回答。
 *
 * 与审批节点同构，但 resume 值是用户的**回答文本**（而非 {ApprovalDecision}）。
 * 回答回填成该 `ask_user` 调用的 ToolMessage，模型据此继续；同轮其余工具调用
 * 原样留在 `pendingCalls`，由随后的审批节点接手（见 buildGraph 的 ask 出边）。
 */
async function askNode(s: AgentStateType): Promise<Partial<AgentStateType>> {
  const calls = s.pendingCalls ?? [];
  const asks = calls.filter((c) => c.name === "ask_user");
  const others = calls.filter((c) => c.name !== "ask_user");

  // v1：并列多个 ask 时合并为一个问题展示，答案回填给全部 ask 调用。
  const first = asks[0];
  const rawArgs = (first?.args ?? {}) as { question?: unknown; options?: unknown };
  const question =
    typeof rawArgs.question === "string" && rawArgs.question.trim()
      ? rawArgs.question.trim()
      : "请补充必要的信息。";
  const options = Array.isArray(rawArgs.options)
    ? rawArgs.options.filter((o): o is string => typeof o === "string")
    : undefined;

  const action: PendingAction = { kind: "ask_user", question, options };
  const answer = interrupt(action) as string;
  const answerText = typeof answer === "string" ? answer : String(answer ?? "");

  const messages: BaseMessage[] = asks.map(
    (c) => new ToolMessage({ content: answerText, tool_call_id: c.id ?? "" }),
  );
  const meta: AgentMeta[] = asks.map((c) => ({
    ts: new Date().toISOString(),
    type: "annotate",
    text: `澄清 ${c.name}`,
  }));

  return {
    messages,
    meta,
    pendingCalls: others.length ? others : undefined,
  };
}

/**
 * 执行一个工具调用，结果转成 `ToolMessage` 回填对话流。
 *
 * 无论成功与否都不抛异常——失败也作为一条 tool 消息让模型得知并继续，
 * 避免单个工具错误中断整轮图运行；错误文本带「执行失败」前缀供前端/模型区分。
 */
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

/**
 * 执行**已批准**的 tool_calls。
 *
 * 不直接用 langgraph 内置 `ToolNode` 的原因：`ToolNode` 会执行传入的全部调用，
 * 而我们只该运行审批放行的那批（`approved`），拒绝的已由 approvalNode
 * 转成 ToolMessage 走对话通道——所以这里自实现一个按 `approved` 过滤的执行节点。
 *
 * 每个调用的开始/结束都向 `meta` 追加一条结构化日志（tool 通道），前端据此
 * 展开/收起"工具卡片"。
 */
async function executeToolsNode(
  s: AgentStateType,
  config: RunnableConfig,
): Promise<Partial<AgentStateType>> {
  const calls = s.approved ?? [];
  const ctx: ToolContext = { workspace: s.context?.workspace, createSkill: createSkillOf(config) };
  const toolMessages: BaseMessage[] = [];
  const meta: AgentMeta[] = [];
  const emitTool = toolSinkOf(config);

  for (const call of calls) {
    const callId = call.id ?? "";
    const start: ToolEventPayload = {
      kind: "start",
      callId,
      name: call.name,
      summary: JSON.stringify(call.args).slice(0, 250),
    };
    meta.push({ ts: new Date().toISOString(), type: "tool", tool: start });
    emitTool?.(start);

    const result = await runTool(call, ctx);
    toolMessages.push(result);
    const ok = !/^(执行失败|工具不存在)/.test(result.content as string);
    const end: ToolEventPayload = {
      kind: "end",
      callId,
      name: call.name,
      ok,
      summary: (result.content as string).slice(0, 250),
    };
    meta.push({ ts: new Date().toISOString(), type: "tool", tool: end });
    emitTool?.(end);
  }

  return { messages: toolMessages, meta, approved: undefined };
}

/** 图构建选项（长会话压缩）。 */
export interface BuildGraphOptions {
  /** 当前模型的上下文窗口；返回 0 或缺省时不压缩。 */
  getContextWindow?: () => number;
  /** 触发压缩的比例，默认 0.75。 */
  compactRatio?: number;
}

/**
 * 构建并编译 ReAct 审批图。
 *
 * 拓扑：`START → agent → (有 tool_calls?) → approve → (有批准?) → execute_tools → agent…`
 * `approve` 是图里唯一的 interrupt 挂起点；`agent` 节点以流式方式调用模型
 * （增量经 token sink 发出），chunk 聚合后与消息流保持一致。
 *
 * 副作用：本函数要求内置工具已注册（graph.ts 顶部 `import "../tools/registerBuiltins"`），
 * 否则 `listTools()` 为空、模型拿不到工具 schema。
 *
 * @param model       任意 provider 的 chat model（mock/OpenAI 兼容/anthropic/ollama）。
 * @param checkpointer 持久化 checkpointer；缺省用内存版 {MemorySaver}（测试/临时场景）。
 * @param opts        上下文窗口等压缩选项。
 * @returns 编译完成的图：`graph.stream(input, config)` 驱动一轮，config 需带
 *          `configurable.thread_id` 定位会话。
 *
 * @example
 * ```ts
 * const graph = buildGraph(createChatModel(loadConfig()), new BunSqliteCheckpointer(db));
 * const stream = await graph.stream(
 *   { messages: [new HumanMessage("帮我记录一下")], context: { workspace: "/tmp/ws" } },
 *   { configurable: { thread_id: sessionId } },  // checkpoint 以 thread_id 为会话键
 * );
 * for await (const step of stream) {
 *   // step 的键为 "__interrupt__" 或节点名，据此分发事件
 * }
 * ```
 */
export function buildGraph(
  model: BaseChatModel,
  checkpointer?: BaseCheckpointSaver,
  opts?: BuildGraphOptions,
) {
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
    .addNode(
      "agent",
      makeAgentNode(
        boundLl,
        model,
        opts?.getContextWindow ?? (() => 0),
        opts?.compactRatio,
      ),
    )
    .addNode("ask", askNode)
    .addNode("approve", approvalNode)
    .addNode("execute_tools", executeToolsNode)
    .addEdge(START, "agent")
    // agent 之后：无工具调用 → 结束；含 ask_user → 澄清；否则 → 审批。
    .addConditionalEdges("agent", (s) => {
      const last = s.messages[s.messages.length - 1];
      if (!(last instanceof AIMessage) || (last.tool_calls?.length ?? 0) === 0) return END;
      return last.tool_calls!.some((c) => c.name === "ask_user") ? "ask" : "approve";
    })
    // 澄清后：同轮还有别的工具调用 → 走审批，否则回 agent 基于回答继续。
    .addConditionalEdges("ask", (s) =>
      s.pendingCalls && s.pendingCalls.length > 0 ? "approve" : "agent",
    )
    // 审批之后：有批准的执行，否则回到 agent（让它看到拒绝信息）。
    .addConditionalEdges("approve", (s) =>
      s.approved && s.approved.length > 0 ? "execute_tools" : "agent",
    )
    .addEdge("execute_tools", "agent")
    .compile({ checkpointer: checkpointer ?? new MemorySaver() });

  return graph;
}