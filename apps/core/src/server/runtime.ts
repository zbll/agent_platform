import { randomUUID } from "node:crypto";
import { HumanMessage, RemoveMessage, type BaseMessage } from "@langchain/core/messages";
import { Command, REMOVE_ALL_MESSAGES, type StateSnapshot } from "@langchain/langgraph";
import type {
  ApprovalDecision,
  ChatItem,
  CompactResult,
  ContextStats,
  ModelListResult,
  PendingAction,
  ProviderConfig,
  ProviderProfile,
  ResumeDecision,
  SearchConfig,
  ServerEvent,
  SessionMeta,
  ToolEventPayload,
} from "@agent-platform/shared";

import { buildGraph, CREATE_SKILL_KEY, EXEMPT_TOOLS_KEY, TOKEN_SINK_KEY, TOOL_SINK_KEY } from "../agent/graph";
import type { CompactionRecord } from "../agent/state";
import {
  planForcedCompaction,
  summarizeMessages,
  summaryBudgetFor,
} from "../agent/compaction";
import { computeContextStats, contextWindowFor } from "../context";
import { createChatModel } from "../providers/factory";
import {
  loadConfig,
  mergeMcpServers,
  type AppConfig,
  type PersistedMcp,
  type PersistedMcpServer,
  type PersistedSearch,
  type StoredProfile,
} from "../config";
import { listToolInfo } from "../tools/registry";
import { writeAllowRule } from "../tools/permissions";
import type { McpServerStatus } from "../mcp/manager";
import { BunSqliteCheckpointer } from "../store/checkpointer";
import { openDatabase } from "../store/db";
import { SessionStore } from "../store/sessions";
import { ConfigService } from "./configService";
import { McpService } from "./mcpService";
import { SkillManager } from "../skills/manager";
import type { SkillInfo } from "@agent-platform/shared";
import { messageText, serializeMessage } from "./serialize";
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
  /** 项目级 `.mcp.json` 服务；与 mcp 合并，同名时以 mcp 为准。 */
  projectMcp?: Record<string, PersistedMcpServer>;
  /** 已保存的配置档（`config.toml` 的 `[providers]` + `[model].active`，含加密 key）。 */
  profiles?: { profiles: StoredProfile[]; active?: string };
  /** 搜索配置（`config.toml` 的 `[search]` 段，含加密 key）。 */
  search?: PersistedSearch;
  /** skills 根目录（覆盖默认 `~/.agent-platform/skills`）；测试传临时目录隔离。 */
  skillsDir?: string;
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
 * - 配置档 / MCP / 模型窗口缓存拆在 `profileStore` / `mcpService` /
 *   `modelContextCache`，本类保留会话与运行门面。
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
  /** 运行配置（配置档 / Key / 模型 / 上下文窗口缓存）。 */
  private readonly config: ConfigService;
  /** MCP 连接与配置。 */
  private readonly mcp: McpService;
  /** 技能（SKILL.md 操作手册）管理：扫描目录并注册为轻量工具。 */
  private readonly skills: SkillManager;

  constructor(
    cfg: AppConfig,
    opts?: AgentRuntimeOptions,
  ) {
    this.db = openDatabase(opts?.dbPath ?? cfg.dbPath);
    this.sessions = new SessionStore(this.db);
    this.config = new ConfigService(cfg, opts?.profiles, {
      configPath: opts?.configPath,
      getMcp: () => ({ servers: this.mcp.persistedServers() }),
      initSearch: opts?.search,
      onChanged: () => this.rebuildGraph(),
    });
    this.mcp = new McpService(() => this.rebuildGraph(), opts?.projectMcp);
    // 技能在重建图之前扫描注册，保证首次 buildGraph 就能 bindTools 到 skill_ 工具。
    this.skills = new SkillManager(opts?.skillsDir, () => this.rebuildGraph());
    this.skills.scan();
    this.rebuildGraph();
    // MCP 工具注册后需要重建图才会绑定给模型；失败不影响服务启动。
    void this.mcp.connectIfNeeded(mergeMcpServers(opts?.projectMcp, opts?.mcp?.servers));
  }

  /** 当前运行配置（由 ConfigService 持有）。 */
  private get cfg(): AppConfig {
    return this.config.current;
  }

  // 用当前 cfg 重建模型与编译图（checkpointer 不变，会话保留）。
  private rebuildGraph(): void {
    const model = createChatModel(this.config.current);
    this.graph = buildGraph(model, new BunSqliteCheckpointer(this.db), {
      // 模型列表返回过真实窗口就用缓存，否则按模型名推断；每次运行读取最新值。
      getContextWindow: () => this.config.contextWindow() ?? contextWindowFor(this.cfg.model),
    });
  }

  // 关闭数据库连接（测试/退出时调用）。
  close(): void {
    this.db.close();
  }

  /* ---------------- 会话 ---------------- */

  /**
   * 新建一个会话（写入会话索引并返回元数据）。
   *
   * 与会话绑定的对话状态按需惰性创建——checkpoint 由第一次 invoke 时的
   * `graph.stream(configurable.thread_id)` 落库。
   *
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

  /**
   * 列出全部会话元数据。
   *
   * @returns 置顶优先，再按最近活跃倒序（喂给左侧列表）。
   */
  listSessions(): SessionMeta[] {
    return this.sessions.list();
  }

  /**
   * 更新会话元数据（重命名 / 置顶）。
   *
   * @param sessionId 会话 id。
   * @param patch 要修改的字段（标题 / 置顶）。
   * @returns 更新后的元数据。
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
   *
   * @param sessionId 会话 id。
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

  /**
   * 从某条消息处派生一个新会话（保留前 `keep` 条消息），源会话保持不变。
   *
   * 新会话复制源会话的消息前缀与工作区，作为独立分支继续对话；
   * 源会话的 checkpoint 不删除、不修改。
   *
   * @param sessionId 源会话 id。
   * @param keep 保留的消息条数（从 0 开始计，按序列化后的顺序）。
   * @returns 新会话元数据。
   * @throws 源会话不存在或仍在运行时抛错。
   */
  async forkSession(sessionId: string, keep: number): Promise<SessionMeta> {
    const source = this.mustGet(sessionId);
    if (this.running.has(sessionId)) throw new Error("会话正在运行，请先停止后再新建分支");
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    const all = (gs.values.messages ?? []) as BaseMessage[];
    const kept = all.slice(0, Math.max(0, Math.min(keep, all.length)));
    const now = new Date().toISOString();
    const meta: SessionMeta = {
      id: randomUUID(),
      title: source.title === DEFAULT_SESSION_TITLE ? DEFAULT_SESSION_TITLE : `${source.title}（分支）`,
      createdAt: now,
      lastActiveAt: now,
      workspace: source.workspace,
      contextCount: 0,
    };
    this.sessions.upsert(meta);
    await this.graph.updateState(
      { configurable: { thread_id: meta.id } },
      {
        messages: kept,
        context: { workspace: source.workspace },
        summary: undefined,
        summaryCount: 0,
      },
    );
    return meta;
  }

  /**
   * 截断会话上下文：只保留前 `keep` 条消息，之后的消息全部移除。
   *
   * 用于「回放 / 编辑」：从前端指定用户消息的位置清空后续对话，
   * 再由下一次 invoke 重新生成。使用 REMOVE_ALL 哨兵整体重写消息通道，
   * 不依赖旧消息是否已有 id。
   *
   * @param sessionId 会话 id。
   * @param keep 保留的消息条数。
   * @throws 会话不存在或仍在运行时抛错。
   */
  async truncateSession(sessionId: string, keep: number): Promise<void> {
    this.mustGet(sessionId);
    if (this.running.has(sessionId)) throw new Error("会话正在运行，请先停止后再回放");
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    const all = (gs.values.messages ?? []) as BaseMessage[];
    const from = Math.max(0, Math.min(keep, all.length));
    // 先清空再写回保留的消息（哨兵之后的条目即最终列表）。
    await this.graph.updateState(
      { configurable: { thread_id: sessionId } },
      {
        messages: [new RemoveMessage({ id: REMOVE_ALL_MESSAGES }), ...all.slice(0, from)],
        pendingCalls: undefined,
        approved: undefined,
        summary: undefined,
        summaryCount: 0,
        compactions: [],
      },
    );
  }

  /**
   * 取会话元数据。
   *
   * @param sessionId 会话 id。
   * @returns 会话元数据。
   * @throws 会话不存在时抛错，由上层转为错误响应。
   */
  private mustGet(sessionId: string): SessionMeta {
    const meta = this.sessions.get(sessionId);
    if (!meta) throw new Error(`会话不存在: ${sessionId}`);
    return meta;
  }

  /**
   * 取会话全量回放：元数据 + 已序列化消息列表（`session.get` 的数据源）。
   *
   * @param sessionId 会话 id。
   * @returns 会话元数据与消息列表。
   * @throws 会话不存在时抛错（由上层转错误响应）。
   */
  async sessionState(sessionId: string): Promise<{ meta: SessionMeta; messages: ChatItem[] }> {
    return { meta: this.mustGet(sessionId), messages: await this.messages(sessionId) };
  }

  /**
   * 会话消息列表（`sessionState` 的 messages 部分）。
   *
   * @param sessionId 会话 id。
   * @returns 序列化后的消息；空会话返回 `[]`。
   */
  async messages(sessionId: string): Promise<ChatItem[]> {
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    // 空会话没有任何 checkpoint，values.messages 通道未初始化，须默认成空数组。
    const items = ((gs.values.messages ?? []) as BaseMessage[]).map(serializeMessage);
    // 压缩记录按事件时间插入消息流：压缩后位于末尾，之后的新消息自然排在其后。
    const records = ((gs.values.compactions ?? []) as CompactionRecord[])
      .slice()
      .sort((a, b) => a.ts.localeCompare(b.ts));
    if (records.length > 0) {
      for (const record of records) {
        const item: ChatItem = {
          role: "system",
          content: `上下文已压缩：${record.summarized} 条历史消息并入摘要，保留最近 ${record.remaining} 条`,
          ts: record.ts,
        };
        const eventTime = Date.parse(record.ts);
        const index = items.findIndex((m) => {
          const messageTime = m.ts ? Date.parse(m.ts) : Number.NaN;
          return Number.isFinite(messageTime) && Number.isFinite(eventTime) && messageTime > eventTime;
        });
        items.splice(index === -1 ? items.length : index, 0, item);
      }
      return items;
    }

    // 兼容启用压缩事件记录之前的旧会话：从 checkpoint 历史还原压缩发生的位置。
    const summary = gs.values.summary as string | undefined;
    const summaryCount = Math.min(Number(gs.values.summaryCount ?? 0), items.length);
    if (summaryCount > 0 && summary?.trim()) {
      const legacy = await this.legacyCompactions(sessionId, items.length, summaryCount);
      let shift = 0;
      for (const { position, item } of legacy.sort((a, b) => a.position - b.position)) {
        items.splice(position + shift, 0, item);
        shift += 1;
      }
    }
    return items;
  }

  /**
   * 从 checkpoint 历史还原旧会话的压缩事件位置（事件记录上线前的数据）。
   *
   * 相邻快照中 `summaryCount` 增大即发生了一次压缩；压缩发生在较旧快照之后、
   * 较新快照的节点之前，因此位置取较旧快照的消息条数。
   *
   * @param sessionId 会话 id。
   * @param messageCount 当前消息总数。
   * @param summaryCount 当前已被摘要覆盖的条数。
   * @returns 按位置排序的压缩记录。
   */
  private async legacyCompactions(
    sessionId: string,
    messageCount: number,
    summaryCount: number,
  ): Promise<Array<{ position: number; item: ChatItem }>> {
    const fallback = () => [
      this.legacyCompactionItem(
        Math.min(summaryCount, messageCount),
        summaryCount,
        Math.max(0, messageCount - summaryCount),
      ),
    ];
    const states: StateSnapshot[] = [];
    try {
      for await (const state of this.graph.getStateHistory({ configurable: { thread_id: sessionId } })) {
        states.push(state);
        // 更早的快照尚未发生压缩，不必继续回溯。
        if (Number(state.values.summaryCount ?? 0) === 0) break;
      }
    } catch {
      return fallback();
    }

    const events: Array<{ position: number; item: ChatItem }> = [];
    for (let i = 0; i + 1 < states.length; i += 1) {
      const newer = states[i]!;
      const older = states[i + 1]!;
      const next = Number(newer.values.summaryCount ?? 0);
      const prev = Number(older.values.summaryCount ?? 0);
      if (next <= prev) continue;
      const olderMessages = (older.values.messages ?? []) as BaseMessage[];
      const newerMessages = (newer.values.messages ?? []) as BaseMessage[];
      events.push(
        this.legacyCompactionItem(
          Math.min(olderMessages.length, messageCount),
          next - prev,
          Math.max(0, newerMessages.length - next),
        ),
      );
    }
    return events.length > 0 ? events : fallback();
  }

  private legacyCompactionItem(
    position: number,
    summarized: number,
    remaining: number,
  ): { position: number; item: ChatItem } {
    return {
      position,
      item: {
        role: "system",
        content: `上下文已压缩：${summarized} 条历史消息并入摘要，保留最近 ${remaining} 条`,
      },
    };
  }

  /**
   * 查询会话当前挂起的审批/澄清。
   *
   * interrupt 的载荷不写入 state，但会以 pending task 的形式留在 checkpoint；
   * 应用重启或切换会话后据此恢复审批面板（`session.pending` 的数据源）。
   *
   * @param sessionId 会话 id。
   * @returns 挂起的 {@link PendingAction}；没有挂起时返回 `null`。
   * @throws 会话不存在时抛错。
   */
  async pendingAction(sessionId: string): Promise<PendingAction | null> {
    this.mustGet(sessionId);
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    for (const task of gs.tasks) {
      const value = task.interrupts?.[0]?.value;
      if (value) return value as PendingAction;
    }
    return null;
  }

  /**
   * 列出全部会话，并标注哪些会话有挂起的审批/澄清。
   *
   * 每次调用会逐个读取会话 checkpoint（本地库，成本可接受）；
   * 侧栏据此在应用重启后仍显示「等待审批」状态。
   *
   * @returns 置顶优先、最近活跃倒序的会话列表（`pending` 为 true 表示有挂起）。
   */
  async listSessionsWithPending(): Promise<SessionMeta[]> {
    return Promise.all(
      this.sessions.list().map(async (meta) => {
        const action = await this.pendingAction(meta.id).catch(() => null);
        return action ? { ...meta, pending: true } : meta;
      }),
    );
  }

  /**
   * 手动压缩会话上下文（`/compact`）：不受自动阈值限制，保留最近若干条消息。
   *
   * @param sessionId 会话 id。
   * @returns 本次摘要条数、保留条数与摘要文本。
   * @throws 会话运行中、等待审批/回答，或摘要生成失败时抛错。
   */
  async compactContext(sessionId: string): Promise<CompactResult> {
    this.mustGet(sessionId);
    if (this.running.has(sessionId)) throw new Error("会话正在运行，请先停止后再压缩");
    if (await this.pendingAction(sessionId)) {
      throw new Error("会话正在等待审批/回答，请先处理后再压缩");
    }

    const config = { configurable: { thread_id: sessionId } };
    const gs = await this.graph.getState(config);
    const messages = (gs.values.messages ?? []) as BaseMessage[];
    const previous = gs.values.summary as string | undefined;
    const summaryCount = Number(gs.values.summaryCount ?? 0);
    const plan = planForcedCompaction(messages, summaryCount);
    if (!plan) {
      return {
        summarized: 0,
        remaining: Math.max(0, messages.length - summaryCount),
        summaryCount,
        summary: previous ?? "",
      };
    }

    const model = createChatModel(this.config.current);
    const window = this.config.contextWindow() ?? contextWindowFor(this.cfg.model);
    const summary = await summarizeMessages(
      model,
      previous,
      plan.messagesToSummarize,
      summaryBudgetFor(window),
    );
    if (!summary.trim()) throw new Error("摘要生成失败，请稍后重试");
    const summarized = plan.messagesToSummarize.length;
    const remaining = messages.length - plan.cutoff;
    const record: CompactionRecord = {
      ts: new Date().toISOString(),
      summarized,
      remaining,
      summaryCount: plan.cutoff,
    };
    await this.graph.updateState(config, {
      summary,
      summaryCount: plan.cutoff,
      compactions: [...(gs.values.compactions ?? []), record],
    });
    return {
      summarized,
      remaining,
      summaryCount: plan.cutoff,
      summary,
    };
  }

  /**
   * 当前会话的上下文占用估算（`context.get` 的数据源）。
   *
   * 统计消息、绑定给模型的工具定义与系统提示（当前为空）的 token 占比。
   *
   * @param sessionId 会话 id。
   * @returns 各分类 token/百分比与合计占用。
   */
  async contextStats(sessionId: string): Promise<ContextStats> {
    this.mustGet(sessionId);
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    const messages = (gs.values.messages ?? []) as BaseMessage[];
    const summary = gs.values.summary as string | undefined;
    const summaryCount = Number(gs.values.summaryCount ?? 0);
    // 压缩后模型只看「摘要 + 最近消息」，统计口径保持一致。
    const effective = messages.slice(Math.max(0, summaryCount));
    // 模型列表若返回过 context_window 就直接用，否则按模型名推断。
    const contextWindow = this.config.contextWindow();
    return computeContextStats({
      sessionId,
      model: this.cfg.model,
      messages: effective.map(messageText),
      tools: listToolInfo().map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
      systemPrompt: summary ? `对话摘要：${summary}` : "",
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
          // create_skill 工具据此把模型写好的技能落盘并注册（热加载重建图）。
          [CREATE_SKILL_KEY]: (name: string, content: string) => {
            const info = this.skills.create(name, content);
            return { name: info.name, description: info.description };
          },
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
    // 挂起中的会话必须先处理审批/回答；否则图会拒绝新的输入并给出晦涩错误。
    if (await this.pendingAction(sessionId)) {
      throw new Error("会话正在等待审批/回答，请先处理挂起的操作");
    }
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
   *   把这些工具名加入**会话级免审批**集合，之后同会话内不再询问；若带
   *   `alwaysRules`（「始终允许」），把规则写入工作区
   *   `.agent/settings.local.json` 的 `permissions.allow`，跨会话持久生效；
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
      const workspace = this.sessions.get(sessionId)?.workspace;
      if (decision.alwaysRules?.length && workspace) {
        for (const { rule } of decision.alwaysRules) {
          await writeAllowRule(workspace, rule);
        }
      }
      resumeValue = {
        allows: decision.allows,
        edited: decision.edited,
        alwaysRules: decision.alwaysRules,
      };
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

  // 把若干工具名加入会话级免审批集合（幂等）。
  private addExempt(sessionId: string, tools: string[]): void {
    let set = this.exemptions.get(sessionId);
    if (!set) {
      set = new Set();
      this.exemptions.set(sessionId, set);
    }
    for (const t of tools) set.add(t);
  }

  /**
   * 中止指定会话的当前运行。
   *
   * @param sessionId 会话 id；没有运行中的任务时无副作用。
   */
  cancel(sessionId: string): void {
    this.running.get(sessionId)?.abort();
  }

  // 当前运行配置（冒烟脚本/自检用）。
  cfgOf(): AppConfig {
    return this.config.current;
  }

  /**
   * 设置页展示用：当前 provider 配置（不含 key 值）+ 全部配置档。
   *
   * @returns 当前激活档信息与配置档列表。
   */
  configInfo(): ProviderConfig {
    return this.config.info();
  }

  /**
   * 检查当前 provider 凭据是否就绪（mock/ollama 恒可用）。
   *
   * @returns `ok` 与供界面展示的提示文案。
   */
  configCheck(): { ok: boolean; message: string } {
    return this.config.check();
  }

  /**
   * 从 provider 的 Base URL 拉取可用模型列表。
   *
   * @param params provider/baseUrl 与凭据来源（显式 key 优先于配置档已存 key）。
   * @returns 模型名列表与 provider 返回的上下文窗口；失败时带 `error`。
   */
  async listModels(params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }): Promise<ModelListResult> {
    return this.config.listModels(params);
  }

  /**
   * 保存整套配置档并把 `active` 设为当前激活档（即时生效）。
   *
   * key 以密文落盘、解密后注入内存与 cfg。
   *
   * @param input 配置档列表、激活档名与可选明文 key。
   * @param opts 可覆盖配置文件路径（测试用）。
   * @returns 保存后的配置信息。
   * @throws 有任务运行中或配置档非法时抛错。
   */
  applyProfiles(
    input: { profiles: ProviderProfile[]; active: string; keys?: Record<string, string> },
    opts?: { configPath?: string },
  ): ProviderConfig {
    if (this.running.size > 0) {
      throw new Error("有任务正在运行，请完成或取消后再切换模型");
    }
    return this.config.apply(input, opts?.configPath);
  }

  /**
   * 切换到某个已保存的配置档。
   *
   * @param name 配置档名。
   * @param opts 可覆盖配置文件路径（测试用）。
   * @returns 切换后的配置信息。
   * @throws 配置档不存在时抛错。
   */
  activateProfile(name: string, opts?: { configPath?: string }): ProviderConfig {
    return this.config.activate(name, opts?.configPath);
  }

  /**
   * 设置页展示用：搜索配置（不含 key 值）。
   *
   * @returns 搜索源与是否已保存 Tavily key。
   */
  searchInfo(): SearchConfig {
    return this.config.searchInfo();
  }

  /**
   * 保存搜索配置（Tavily key 加密落盘），立即更新 `web_search`。
   *
   * @param input provider 与可选明文 key；key 留空表示保留已保存的 key。
   * @param opts 可覆盖配置文件路径（测试用）。
   * @returns 保存后的搜索配置（不含 key）。
   * @throws provider 非法或 Tavily 缺 key 时抛错。
   */
  saveSearch(
    input: { provider: string; apiKey?: string },
    opts?: { configPath?: string },
  ): SearchConfig {
    return this.config.saveSearch(input, opts?.configPath);
  }

  /**
   * 应用新的 MCP server 配置：断开旧连接 → 连接新 server → 注册工具并重建图 →
   * 持久化到 config.toml 的 `[mcp]` 段。
   *
   * @param servers 服务名 → stdio 配置。
   * @param opts 可覆盖配置文件路径（测试用）。
   * @returns 各 server 的连接状态。
   * @throws 有任务运行中时拒绝。
   */
  async applyMcpConfig(
    servers: Record<string, PersistedMcpServer>,
    opts?: { configPath?: string },
  ): Promise<McpServerStatus[]> {
    const statuses = await this.mcp.apply(servers, this.running.size > 0);
    // 保存 MCP 时一并写回配置档与激活档，避免把 [providers]/active 从磁盘抹掉。
    this.config.persist(opts?.configPath);
    return statuses;
  }

  /**
   * 已注册工具的对外元信息。
   *
   * @returns `tools.list` 的数据源。
   */
  toolsInfo() {
    return listToolInfo();
  }

  /**
   * MCP server 连接状态。
   *
   * @returns `mcp.list` 的数据源。
   */
  mcpList(): McpServerStatus[] {
    return this.mcp.list();
  }

  /**
   * 列出全部 skill（不含正文）。
   *
   * @returns `skill.list` 的数据源。
   */
  skillList(): SkillInfo[] {
    return this.skills.list();
  }

  /**
   * 读取单个 skill 的完整信息（含 SKILL.md 正文）。
   *
   * @param name skill 名。
   * @returns `skill.get` 的数据源。
   * @throws 不存在或名称非法时抛错。
   */
  skillGet(name: string): SkillInfo {
    return this.skills.get(name);
  }

  /**
   * 创建（或覆盖）一个 skill：写 SKILL.md 并注册工具、重建图。
   *
   * @param name skill 名。
   * @param content SKILL.md 正文（可含 frontmatter）。
   * @returns 创建后的元信息。
   */
  createSkill(name: string, content: string): SkillInfo {
    return this.skills.create(name, content);
  }

  /**
   * 删除一个 skill：移除目录、反注册工具、重建图。
   *
   * @param name skill 名。
   * @throws 不存在或名称非法时抛错。
   */
  deleteSkill(name: string): void {
    this.skills.delete(name);
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export { loadConfig };
