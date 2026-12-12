import { randomUUID } from "node:crypto";
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type {
  ApprovalDecision,
  ChatItem,
  ContextStats,
  ModelListResult,
  PendingAction,
  ProviderConfig,
  ProviderProfile,
  ResumeDecision,
  ServerEvent,
  SessionMeta,
  ToolEventPayload,
} from "@agent-platform/shared";

import { buildGraph, EXEMPT_TOOLS_KEY, TOKEN_SINK_KEY, TOOL_SINK_KEY } from "../agent/graph";
import { computeContextStats } from "../context";
import { createChatModel, hasProviderCredentials } from "../providers/factory";
import { listAvailableModels } from "../providers/models";
import { loadConfig, writeConfigFile, DEFAULT_CONFIG_PATH, type AppConfig, type PersistedMcp, type PersistedMcpServer, type StoredProfile } from "../config";
import { decryptSecret, encryptSecret } from "../security/crypto";
import { McpManager, type McpServerStatus } from "../mcp/manager";
import { listToolInfo } from "../tools/registry";
import { BunSqliteCheckpointer } from "../store/checkpointer";
import { openDatabase } from "../store/db";
import { SessionStore } from "../store/sessions";
import type { Database } from "bun:sqlite";

/** 图 stream 产出的 __interrupt__ 载荷（值格式由 langgraph 序列化）。 */
interface InterruptPayload {
  value: unknown;
  resumption?: unknown;
}

/**
 * 一次图运行的出口：事件发射器。
 * 由传输层（WS server / 测试/CLI 客户端）提供，运行时只负责往上推事件，
 * 不关心事件最终发到哪里。事件顺序：`token* → state* → interrupt? → done|error`。
 */
export type Emit = (ev: ServerEvent) => void;

export interface AgentRuntimeOptions {
  /** 覆盖 cfg.dbPath。测试传 ":memory:" 隔离。 */
  dbPath?: string;
  /** 启动时使用的配置文件路径；设置页保存默认写回这里（默认 ~/.agent-platform/config.toml）。 */
  configPath?: string;
  /** MCP server 配置（`config.toml` 的 `[mcp]` 段），异步连接并注册远端工具。 */
  mcp?: PersistedMcp;
  /** 已保存的配置档（`config.toml` 的 `[providers]` + `[model].active`，含加密 key）。 */
  profiles?: { profiles: StoredProfile[]; active?: string };
}

/**
 * 把 langchain BaseMessage 序列化为对外 ChatItem。
 *
 * - `Human`→user、`AI`→assistant、其余→tool（system 预留）；
 * - 非字符串 content 会 JSON 序列化（多模态/结构化内容兜底）；
 * - AI 消息携带的 tool_calls 转成 `toolCalls` 数组（id/name/argsText）。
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
    // 前端用 toolCallId 把工具结果与 assistant 消息里的 tool_calls 配对成一张卡片。
    item.toolCallId = m.tool_call_id;
  }
  const ts = m.additional_kwargs?.ts;
  if (typeof ts === "string") item.ts = ts;
  return item;
}

/** 会话默认标题（首条消息后会被替换为真实内容）。 */
const DEFAULT_SESSION_TITLE = "新会话";

/**
 * 运行时：会话生命周期 + 图的运行入口，产出统一事件流。
 *
 * 职责 & 边界：
 * - 会话/检查点持久化到 bun:sqlite（本实例内部共享一个库连接）；
 * - **不依赖任何传输层**——WS 服务、冒烟脚本、未来 CLI 都通过
 *   `invoke`/`resume` + 事件回调使用它；换传输只需换调用方。
 * - 运行中会话用 `AbortController` 跟踪，`cancel` 中止对应运行。
 *
 * @example
 * ```ts
 * const runtime = new AgentRuntime(loadConfig(), { dbPath: ":memory:" });
 * const session = runtime.createSession("/tmp/ws");
 * await runtime.invoke(session.id, "你好", (ev) => ws.send(JSON.stringify(ev)));
 * ```
 */
export class AgentRuntime {
  private readonly sessions: SessionStore;
  /** 由 rebuildGraph() 在构造函数及配置热切换时初始化。 */
  private graph!: ReturnType<typeof buildGraph>;
  private readonly db: Database;
  /** 运行中的会话 → 中止控制器（供 cancel 使用）。 */
  private readonly running = new Map<string, AbortController>();
  /** 会话级免审批：sessionId → 已放行的工具名集合（进程内内存，重启即失效）。 */
  private readonly exemptions = new Map<string, Set<string>>();
  /** MCP 客户端管理器（v1：stdio 拉平远端工具进注册表）。 */
  private readonly mcp = new McpManager();
  /** 当前生效的 MCP server 配置（持久化 / 设置页回填用）。 */
  private mcpCfg: PersistedMcp = {};
  /** 已保存的 provider 配置档与当前激活档名。 */
  private profiles: StoredProfile[] = [];
  /** 启动时的配置文件路径；设置页保存写回同一文件。 */
  private readonly configPath: string;
  /** 各配置档解密后的 key（仅内存）。 */
  private profileKeys = new Map<string, string>();
  /** provider 在 `/models` 里返回的上下文窗口缓存（provider|baseUrl|model → token 数）。 */
  private readonly modelContexts = new Map<string, number>();
  private activeName?: string;

  constructor(
    private cfg: AppConfig,
    opts?: AgentRuntimeOptions,
  ) {
    this.configPath = opts?.configPath ?? DEFAULT_CONFIG_PATH;
    this.db = openDatabase(opts?.dbPath ?? cfg.dbPath);
    this.sessions = new SessionStore(this.db);
    this.mcpCfg = opts?.mcp ?? {};
    // 初始化配置档：来自 config.toml 的 [providers]；否则用当前 cfg 兜一个 default 档。
    const init = opts?.profiles;
    if (init?.profiles?.length) {
      this.profiles = init.profiles;
      this.activeName = init.active ?? init.profiles[0]!.name;
    } else {
      this.profiles = [profileFromCfg(this.cfg)];
      this.activeName = this.profiles[0]!.name;
    }
    // 解密各档 key 到内存，并把当前激活档的 key 注入 cfg。
    for (const p of this.profiles) {
      if (p.encKey) {
        try {
          this.profileKeys.set(p.name, decryptSecret(p.encKey));
        } catch {
          // 主密钥不匹配/损坏：该档视为未配置 key
        }
      }
    }
    this.cfg = { ...this.cfg, apiKey: this.profileKeys.get(this.activeName ?? "") };
    this.rebuildGraph();
    // MCP 工具注册后需要重建图才会绑定给模型；失败不影响服务启动。
    const servers = opts?.mcp?.servers;
    if (servers && Object.keys(servers).length > 0) {
      void this.mcp
        .connectAll(servers)
        .then(() => {
          if (this.mcp.registeredToolNames().length > 0) this.rebuildGraph();
        })
        .catch(() => undefined);
    }
  }

  /** 用当前 cfg 重建模型与编译图（checkpointer 不变，会话保留）。 */
  private rebuildGraph(): void {
    const model = createChatModel(this.cfg);
    this.graph = buildGraph(model, new BunSqliteCheckpointer(this.db));
  }

  /** 关闭数据库连接（测试/退出时调用）。 */
  close(): void {
    this.db.close();
  }

  /* ---------------- 会话 ---------------- */

  /**
   * 新建一个会话（写入会话索引并返回元数据）。与会话绑定的对话状态按需惰性创建
   * ——checkpoint 由第一次 invoke 时的 `graph.stream(configurable.thread_id)` 落库。
   * @param workspace 会话工作区目录（决定工具沙箱边界）。
   * @returns 新会话元数据（`id` 为 UUID，后续 API 的句柄）。
   */
  createSession(workspace?: string): SessionMeta {
    const now = new Date().toISOString();
    const meta: SessionMeta = {
      id: randomUUID(),
      title: DEFAULT_SESSION_TITLE,
      createdAt: now,
      lastActiveAt: now,
      workspace,
      contextCount: 0,
    };
    this.sessions.upsert(meta);
    return meta;
  }

  /** 列出全部会话元数据（置顶优先，再按最近活跃倒序，喂给左侧列表）。 */
  listSessions(): SessionMeta[] {
    return this.sessions.list();
  }

  /**
   * 更新会话元数据（重命名 / 置顶），返回更新后的元数据。
   * @throws 会话不存在时抛错（由上层转为错误响应）。
   */
  updateSession(sessionId: string, patch: { title?: string; pinned?: boolean }): SessionMeta {
    this.mustGet(sessionId);
    const meta = this.sessions.update(sessionId, patch);
    if (!meta) throw new Error(`会话不存在: ${sessionId}`);
    return meta;
  }

  /**
   * 删除会话：中止其运行、清理免审批记录、删除 checkpoint 与会话索引。
   * @throws 会话不存在时抛错（由上层转为错误响应）。
   */
  deleteSession(sessionId: string): void {
    this.mustGet(sessionId);
    this.running.get(sessionId)?.abort();
    this.running.delete(sessionId);
    this.exemptions.delete(sessionId);
    this.db.query(`DELETE FROM checkpoints WHERE thread_id = ?`).run(sessionId);
    this.db.query(`DELETE FROM checkpoint_writes WHERE thread_id = ?`).run(sessionId);
    this.sessions.delete(sessionId);
  }

  /** 会话不存在时抛出，由上层转为错误响应。 */
  private mustGet(sessionId: string): SessionMeta {
    const meta = this.sessions.get(sessionId);
    if (!meta) throw new Error(`会话不存在: ${sessionId}`);
    return meta;
  }

  /**
   * 取会话全量回放：元数据 + 已序列化消息列表（`session.get` 的数据源）。
   * @throws 会话不存在时抛错（由上层转错误响应）。
   */
  async sessionState(sessionId: string): Promise<{ meta: SessionMeta; messages: ChatItem[] }> {
    return { meta: this.mustGet(sessionId), messages: await this.messages(sessionId) };
  }

  /** 会话消息列表（便捷方法，等价于 `sessionState` 的 messages 部分）。空会话返回 []。 */
  async messages(sessionId: string): Promise<ChatItem[]> {
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    // 空会话没有任何 checkpoint，values.messages 通道未初始化，须默认成空数组。
    return ((gs.values.messages ?? []) as BaseMessage[]).map(serializeMessage);
  }

  /**
   * 当前会话的上下文占用估算（`context.get` 的数据源）。
   * 统计消息、绑定给模型的工具定义与系统提示（当前为空）的 token 占比。
   */
  async contextStats(sessionId: string): Promise<ContextStats> {
    this.mustGet(sessionId);
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    const messages = (gs.values.messages ?? []) as BaseMessage[];
    // 模型列表若返回过 context_window 就直接用，否则按模型名推断。
    const contextWindow = this.modelContexts.get(
      this.modelKey(this.cfg.provider, this.cfg.baseUrl, this.cfg.model),
    );
    return computeContextStats({
      sessionId,
      model: this.cfg.model,
      messages: messages.map(messageText),
      tools: listToolInfo().map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
      contextWindow,
    });
  }

  /* ---------------- 运行 ---------------- */

  /**
   * 处理一次图 stream：识别 `__interrupt__` 挂起，把节点级事件转给 emit。
   *
   * 本质是一个按"挂起"分段的生成器——每遇到一次 interrupt **yield 一次**，
   * 调用方据此区分「完成」与「等待审批」：yield 过 = 挂起待续，未 yield = 本轮结束。
   * `cancel` 通过 `AbortController` 中止本次迭代。
   */
  private async *runGraph(
    sessionId: string,
    input: { messages: BaseMessage[]; context: { workspace?: string } } | Command,
    emit: Emit,
  ): AsyncGenerator<void> {
    const controller = new AbortController();
    this.running.set(sessionId, controller);
    try {
      // langgraph 1.x 的 Command 泛型携带节点名方案，stream 输入需要与之对齐；
      // 这里 resume 内容已由上层按协议校验，直接按图输入处理。
      // token sink 随 emit 一起逐 run 传入 config：agent 节点流式输出转成 token 事件。
      const sink = (text: string) => emit({ kind: "token", sessionId, text });
      // tool sink：execute_tools 节点把工具 start/end 转成 tool 事件（工具卡片）。
      const emitTool = (payload: ToolEventPayload) => emit({ kind: "tool", sessionId, payload });
      const stream = await this.graph.stream(input as never, {
        configurable: {
          thread_id: sessionId,
          [TOKEN_SINK_KEY]: sink,
          [TOOL_SINK_KEY]: emitTool,
          // 会话级免审批集合：审批节点据此直接放行已豁免的工具。
          [EXEMPT_TOOLS_KEY]: this.exemptions.get(sessionId),
        },
        signal: controller.signal,
      });
      for await (const step of stream) {
        const key = Object.keys(step)[0];
        if (key === "__interrupt__") {
          const payload = (step as Record<string, InterruptPayload[]>).__interrupt__ ?? [];
          const value = payload[0]?.value as PendingAction | undefined;
          if (value) emit({ kind: "interrupt", sessionId, action: value });
          yield;
        } else {
          // updates 模式：key 为节点名，value 为该节点的通道写入
          emit({ kind: "state", sessionId, node: key });
        }
      }
    } catch (err) {
      if (isAbortError(err)) {
        emit({ kind: "error", sessionId, error: "已中止" });
      } else {
        emit({ kind: "error", sessionId, error: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      this.running.delete(sessionId);
    }
  }

  /**
   * 发起一轮运行：插入一条用户消息并跑图直到结束或挂起等待审批。
   *
   * @param sessionId 目标会话（须已 create）。
   * @param content   本轮用户输入文本。
   * @param emit      事件出口（token/state/interrupt/done/error 都经此推送）。
   * @returns `finished=true` 本轮跑完；`false` 表示挂起在审批点（等 resume）。
   *
   * @example
   * ```ts
   * const out = await rt.invoke("session-1", "帮我记录一下", pushEvent);
   * if (!out.finished) {
   *   // 挂起在审批点：前端渲染审批卡片，之后调 rt.resume 带决策继续
   * }
   * ```
   */
  async invoke(sessionId: string, content: string, emit: Emit): Promise<{ finished: boolean }> {
    const meta = this.mustGet(sessionId);
    meta.lastActiveAt = new Date().toISOString();
    // 首条消息自动成为会话标题（会话列表一眼可辨；仅占位标题时替换）。
    if (meta.title === DEFAULT_SESSION_TITLE) {
      meta.title = content.trim().slice(0, 32) || DEFAULT_SESSION_TITLE;
      this.sessions.upsert(meta);
    } else {
      this.sessions.touch(sessionId);
    }
    const input = {
      messages: [
        new HumanMessage({
          content,
          additional_kwargs: { ts: new Date().toISOString() },
        }),
      ],
      context: { workspace: meta.workspace },
    };
    let interrupted = false;
    for await (const _ of this.runGraph(sessionId, input, emit)) {
      interrupted = true;
    }
    if (!interrupted) emit({ kind: "done", sessionId });
    return { finished: !interrupted };
  }

  /**
   * 恢复：把用户的决策/回答传回挂起的节点，图从卡住处继续跑。
   *
   * - `tool_approval`：放行 `allows` 内的调用（其余视为拒绝）；若带 `always`，
   *   把这些工具名加入**会话级免审批**集合，之后同会话内不再询问；
   * - `ask_user`：把回答文本回填给挂起的 `ask` 节点。
   *
   * @returns 语义与 {invoke} 相同：`true` 本轮跑完，`false` 又挂到下一个挂起点。
   */
  async resume(
    sessionId: string,
    decision: ResumeDecision,
    emit: Emit,
  ): Promise<{ finished: boolean }> {
    let resumeValue: ApprovalDecision | string;
    if (decision.kind === "tool_approval") {
      if (decision.always?.length) this.addExempt(sessionId, decision.always);
      resumeValue = { allows: decision.allows, edited: decision.edited };
    } else {
      resumeValue = decision.answer;
    }
    let interrupted = false;
    for await (const _ of this.runGraph(
      sessionId,
      new Command({ resume: resumeValue }) as never,
      emit,
    )) {
      interrupted = true;
    }
    if (!interrupted) emit({ kind: "done", sessionId });
    return { finished: !interrupted };
  }

  /** 把若干工具名加入会话级免审批集合（幂等）。 */
  private addExempt(sessionId: string, tools: string[]): void {
    let set = this.exemptions.get(sessionId);
    if (!set) {
      set = new Set();
      this.exemptions.set(sessionId, set);
    }
    for (const t of tools) set.add(t);
  }

  /** 中止指定会话的当前运行（AbortController.abort；无副作用恢复幂等）。 */
  cancel(sessionId: string): void {
    this.running.get(sessionId)?.abort();
  }

  /** 当前运行配置（冒烟脚本/自检用）。 */
  cfgOf(): AppConfig {
    return this.cfg;
  }

  /** 设置页展示用：当前 provider 配置（不含 key 值）+ 全部配置档。 */
  configInfo(): ProviderConfig {
    return {
      provider: this.cfg.provider,
      model: this.cfg.model,
      baseUrl: this.cfg.baseUrl,
      keySet: Boolean(this.cfg.apiKey),
      activeName: this.activeName,
      profiles: this.profiles.map((p) => ({
        name: p.name,
        provider: p.provider,
        model: p.model,
        baseUrl: p.baseUrl,
        hasKey: Boolean(this.profileKeys.get(p.name)),
      })),
    };
  }

  /** 检查当前 provider 凭据是否就绪（mock/ollama 恒可用）。 */
  configCheck(): { ok: boolean; message: string } {
    if (hasProviderCredentials(this.cfg)) return { ok: true, message: "凭据已就绪" };
    return { ok: false, message: "缺少 API Key（请在该配置档填入）" };
  }

  /** 从 provider 的 Base URL 拉取可用模型列表（优先用显式传入的 key，否则用该档已保存的 key）。 */
  async listModels(params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }): Promise<ModelListResult> {
    const apiKey =
      params.apiKey ?? (params.profileName ? this.profileKeys.get(params.profileName) : undefined);
    const result = await listAvailableModels({
      provider: params.provider,
      baseUrl: params.baseUrl,
      apiKey,
    });
    // 缓存 provider 返回的上下文窗口，供 context.get 使用。
    for (const [id, window] of Object.entries(result.contextWindows ?? {})) {
      this.modelContexts.set(this.modelKey(params.provider, params.baseUrl, id), window);
    }
    return result;
  }

  /** 上下文窗口缓存的键：provider + baseUrl + model。 */
  private modelKey(provider: string, baseUrl: string | undefined, model: string): string {
    return `${provider}|${(baseUrl ?? "").replace(/\/+$/, "")}|${model}`;
  }

  /**
   * 保存整套配置档并把 `active` 设为当前激活档（即时生效）。
   * key 以密文落盘、解密后注入内存与 cfg；有任务运行中 / 配置档非法时抛错。
   */
  applyProfiles(
    input: { profiles: ProviderProfile[]; active: string; keys?: Record<string, string> },
    opts?: { configPath?: string },
  ): ProviderConfig {
    if (this.running.size > 0) {
      throw new Error("有任务正在运行，请完成或取消后再切换模型");
    }
    if (input.profiles.length === 0) throw new Error("至少需要一个配置档");
    const active = input.profiles.find((p) => p.name === input.active);
    if (!active) throw new Error(`配置档不存在: ${input.active}`);

    // 合并 key：本次传入的 keys 覆盖；未传的沿用内存里已有的 key。
    const nextKeys = new Map<string, string>();
    const stored: StoredProfile[] = input.profiles.map((p) => {
      const incoming = input.keys?.[p.name];
      const key = incoming !== undefined && incoming !== "" ? incoming : this.profileKeys.get(p.name);
      if (key) nextKeys.set(p.name, key);
      return {
        name: p.name,
        provider: p.provider,
        model: p.model,
        baseUrl: p.baseUrl,
        encKey: key ? encryptSecret(key) : undefined,
      };
    });
    this.profileKeys = nextKeys;
    this.profiles = stored;

    const cfg: AppConfig = {
      ...this.cfg,
      provider: active.provider,
      model: active.model,
      baseUrl: active.baseUrl,
      apiKey: this.profileKeys.get(active.name),
    };
    createChatModel(cfg); // 非法 provider 在此抛错，不会落盘
    this.cfg = cfg;
    this.activeName = active.name;
    this.rebuildGraph();
    writeConfigFile(cfg, opts?.configPath ?? this.configPath, this.mcpCfg, this.profiles, this.activeName);
    return this.configInfo();
  }

  /** 切换到某个已保存的配置档（即时生效）。 */
  activateProfile(name: string, opts?: { configPath?: string }): ProviderConfig {
    if (!this.profiles.some((p) => p.name === name)) {
      throw new Error(`配置档不存在: ${name}`);
    }
    const profiles: ProviderProfile[] = this.profiles.map((p) => ({
      name: p.name,
      provider: p.provider,
      model: p.model,
      baseUrl: p.baseUrl,
      hasKey: Boolean(this.profileKeys.get(p.name)),
    }));
    return this.applyProfiles({ profiles, active: name }, opts);
  }

  /**
   * 应用新的 MCP server 配置：断开旧连接 → 连接新 server → 注册工具并重建图 →
   * 持久化到 config.toml 的 `[mcp]` 段。有任务运行中时拒绝。
   */
  async applyMcpConfig(
    servers: Record<string, PersistedMcpServer>,
    opts?: { configPath?: string },
  ): Promise<McpServerStatus[]> {
    if (this.running.size > 0) {
      throw new Error("有任务正在运行，请完成或取消后再调整 MCP 服务");
    }
    this.mcpCfg = { servers };
    this.mcp.close();
    const statuses = await this.mcp.connectAll(servers);
    this.rebuildGraph(); // 工具无论增减都重建，保证绑定与注册表一致
    // 保存 MCP 时一并写回配置档与激活档，避免把 [providers]/active 从磁盘抹掉。
    writeConfigFile(this.cfg, opts?.configPath ?? this.configPath, this.mcpCfg, this.profiles, this.activeName);
    return statuses;
  }

  /** 已注册工具的对外元信息（`tools.list` 的数据源）。 */
  toolsInfo() {
    return listToolInfo();
  }

  /** MCP server 连接状态（`mcp.list` 的数据源）。 */
  mcpList(): McpServerStatus[] {
    return this.mcp.statuses();
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** 把一条消息压成用于 token 估算的文本（角色 + 内容 + 工具调用/结果 id）。 */
function messageText(m: BaseMessage): string {
  const role = m instanceof HumanMessage ? "user" : m instanceof AIMessage ? "assistant" : "tool";
  const content = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  const calls =
    m instanceof AIMessage && m.tool_calls?.length
      ? ` tool_calls=${JSON.stringify(m.tool_calls)}`
      : "";
  const toolId = m instanceof ToolMessage ? ` tool_call_id=${m.tool_call_id}` : "";
  return `${role}: ${content}${calls}${toolId}`;
}

/** 用当前 cfg 兜一个名为 `default` 的配置档（无持久化配置档时）。 */
function profileFromCfg(cfg: AppConfig): StoredProfile {
  return {
    name: "default",
    provider: cfg.provider,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
  };
}

export { loadConfig };