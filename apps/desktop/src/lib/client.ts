import type {
  CompactResult,
  ContextStats,
  McpServerConfig,
  McpServerInfo,
  ModelListResult,
  PendingAction,
  ProviderConfig,
  ProviderProfile,
  ResumeDecision,
  SearchConfig,
  ServerEvent,
  SessionMeta,
  SkillInfo,
} from "@agent-platform/shared";

// WS 协议客户端：core 的 JSON-RPC 请求/响应 + 事件流，封装成 Promise API。
//
// 用法：
//   const client = new AgentClient({ url: "ws://127.0.0.1:8765", onEvent: (ev) => … });
//   await client.connect();
//   const session = await client.createSession();
//   await client.invoke(session.id, "你好");
//
// 约定与 core 一致：
// - 请求带自增 `id`，响应按 id 匹配 resolve/reject；
// - 事件消息不带 `id`，统一交给 `onEvent`（token/tool/interrupt/done/error…）。

/** 请求回包（响应消息与事件消息共用解析，靠 `id` 是否存在区分）。 */
interface WireMessage {
  id?: number | string;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

export interface AgentClientOptions {
  /** core WS 地址，默认 `ws://127.0.0.1:8765`。 */
  url?: string;
  /** 事件回调：收到任意 ServerEvent 时调用。 */
  onEvent?: (ev: ServerEvent) => void;
  /** 连接意外断开时回调（主动 close() 不触发），供上层实现重连。 */
  onclose?: () => void;
}

// WS 地址：桌面壳拉起 sidecar 后把实际地址注入 WebView（`__AGENT_WS_URL__`，
// sidecar 走临时端口以避免与本机其它 core 冲突）；浏览器开发期用 `VITE_AGENT_URL`。
function resolveUrl(): string {
  const injected = (globalThis as { __AGENT_WS_URL__?: unknown }).__AGENT_WS_URL__;
  if (typeof injected === "string" && injected.trim()) return injected.trim();
  return (import.meta.env?.VITE_AGENT_URL as string | undefined)?.trim() || "ws://127.0.0.1:8765";
}

// 握手 token：桌面壳启动 sidecar 后把随机 token 注入 WebView（`__AGENT_WS_TOKEN__`）；
// 浏览器开发期可用 `VITE_AGENT_TOKEN` 覆盖。core 未设置 token 时传了也无妨。
function resolveToken(): string | undefined {
  const injected = (globalThis as { __AGENT_WS_TOKEN__?: unknown }).__AGENT_WS_TOKEN__;
  if (typeof injected === "string" && injected.trim()) return injected.trim();
  return (import.meta.env?.VITE_AGENT_TOKEN as string | undefined)?.trim() || undefined;
}

// 浏览器 WebSocket 不能自定义请求头，token 只能挂查询参数（与 core 的握手校验对应）。
function withToken(url: string, token: string | undefined): string {
  if (!token) return url;
  const u = new URL(url);
  u.searchParams.set("token", token);
  return u.toString();
}

export class AgentClient {
  /** 单条请求的超时（毫秒）：旧版 core 未实现的方法不会回包，避免 UI 永久挂起。 */
  private static readonly REQUEST_TIMEOUT_MS = 10_000;
  /**
   * 运行类请求的超时：一次 run 只有跑完或挂起在审批点才回包，
   * 真实模型的长输出很容易超过普通请求的 10s，不能按短请求处理。
   */
  private static readonly RUN_TIMEOUT_MS = 10 * 60_000;
  private ws: WebSocket | null = null;
  private manuallyClosed = false;
  private seq = 0;
  private readonly url: string;
  onEvent?: (ev: ServerEvent) => void;
  onclose?: () => void;
  private readonly pending = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();

  constructor(opts: AgentClientOptions = {}) {
    this.url = withToken(opts.url ?? resolveUrl(), resolveToken());
    this.onEvent = opts.onEvent;
  }

  /**
   * 当前连接是否已打开。
   *
   * @returns WebSocket 处于 OPEN 状态时为 true。
   */
  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * 建立连接（已连接时为幂等 no-op）。
   * @throws 握手失败或连接被拒时 reject。
   */
  connect(): Promise<void> {
    if (this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.manuallyClosed = false;
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`连接失败: ${this.url}`));
      ws.onmessage = (e) => this.handleMessage(e.data as string);
      ws.onclose = () => {
        this.failAll(new Error("连接已断开"));
        this.ws = null;
        if (!this.manuallyClosed) this.onclose?.();
      };
    });
  }

  close(): void {
    this.manuallyClosed = true;
    this.ws?.close();
    this.ws = null;
  }

  /* ---------------- 协议方法 ---------------- */

  /**
   * 新建会话。
   *
   * @param workspace 会话工作区目录（可选）。
   * @returns 新会话元数据。
   */
  createSession(workspace?: string): Promise<SessionMeta> {
    return this.request("session.create", { workspace }) as Promise<SessionMeta>;
  }

  /**
   * 列出全部会话元数据。
   *
   * @returns 置顶优先、最近活跃倒序的会话列表。
   */
  listSessions(): Promise<SessionMeta[]> {
    return this.request("session.list") as Promise<SessionMeta[]>;
  }

  /**
   * 重命名 / 置顶会话。
   *
   * @param sessionId 会话 id。
   * @param patch 要修改的字段（标题 / 置顶）。
   * @returns 更新后的元数据。
   */
  updateSession(sessionId: string, patch: { title?: string; pinned?: boolean }): Promise<SessionMeta> {
    return this.request("session.update", { sessionId, ...patch }) as Promise<SessionMeta>;
  }

  /**
   * 删除会话（含其 checkpoint）。
   *
   * @param sessionId 会话 id。
   */
  deleteSession(sessionId: string): Promise<null> {
    return this.request("session.delete", { sessionId }) as Promise<null>;
  }

  /**
   * 从当前会话的某条消息处派生一个新会话（源会话不变）。
   *
   * @param sessionId 源会话 id。
   * @param keep 复制前多少条消息。
   * @returns 新会话元数据（当前会话保持不变）。
   */
  forkSession(sessionId: string, keep: number): Promise<SessionMeta> {
    return this.request("session.fork", { sessionId, keep }) as Promise<SessionMeta>;
  }

  /**
   * 截断会话上下文：只保留前 `keep` 条消息。
   *
   * @param sessionId 会话 id。
   * @param keep 保留的消息条数。
   */
  truncateSession(sessionId: string, keep: number): Promise<null> {
    return this.request("session.truncate", { sessionId, keep }) as Promise<null>;
  }

  /**
   * 手动压缩会话上下文（`/compact`）。
   *
   * @param sessionId 会话 id。
   * @returns 摘要条数、保留条数与摘要文本。
   */
  compactSession(sessionId: string): Promise<CompactResult> {
    // 压缩需要调用模型生成摘要，耗时与一次运行同类，不能用普通请求的 10 秒超时。
    return this.request("session.compact", { sessionId }, AgentClient.RUN_TIMEOUT_MS) as Promise<CompactResult>;
  }

  /**
   * 取会话消息回放。
   *
   * @param sessionId 会话 id。
   * @returns `ChatItem[]`（此处保持 unknown，调用方按协议类型收窄）。
   */
  getSession(sessionId: string): Promise<unknown> {
    return this.request("session.get", { sessionId });
  }

  /**
   * 查询会话当前挂起的审批/澄清（应用重启或切换会话后恢复面板）。
   *
   * @param sessionId 会话 id。
   * @returns 挂起的动作；没有挂起时为 `null`。
   */
  getPending(sessionId: string): Promise<PendingAction | null> {
    return this.request("session.pending", { sessionId }) as Promise<PendingAction | null>;
  }

  /**
   * 取当前会话的上下文占用估算。
   *
   * @param sessionId 会话 id。
   * @returns 各分类 token/百分比与合计占用。
   */
  getContext(sessionId: string): Promise<ContextStats> {
    return this.request("context.get", { sessionId }) as Promise<ContextStats>;
  }

  /**
   * 发起一轮运行。
   *
   * @param sessionId 会话 id。
   * @param content 用户输入。
   * @returns 运行结果；`interrupted === "pending"` 表示挂起在审批点。
   */
  invoke(sessionId: string, content: string): Promise<{ interrupted: unknown }> {
    return this.request(
      "run.invoke",
      { sessionId, content },
      AgentClient.RUN_TIMEOUT_MS,
    ) as Promise<{ interrupted: unknown }>;
  }

  /**
   * 恢复挂起的审批 / 澄清。
   *
   * @param sessionId 会话 id。
   * @param decision 带 `kind` 判别的决策。
   * @returns 与 `invoke` 相同。
   */
  resume(sessionId: string, decision: ResumeDecision): Promise<{ interrupted: unknown }> {
    return this.request(
      "run.resume",
      { sessionId, decision },
      AgentClient.RUN_TIMEOUT_MS,
    ) as Promise<{ interrupted: unknown }>;
  }

  /**
   * 中止当前运行。
   *
   * @param sessionId 会话 id。
   */
  cancel(sessionId: string): Promise<null> {
    return this.request("run.cancel", { sessionId }) as Promise<null>;
  }

  /* ---------------- 配置 ---------------- */

  /**
   * 读取当前 provider 配置（设置页预填；不含 key 值）。
   *
   * @returns 当前激活档信息与配置档列表。
   */
  configGet(): Promise<ProviderConfig> {
    return this.request("config.get") as Promise<ProviderConfig>;
  }

  /**
   * 检查当前 provider 凭据是否就绪。
   *
   * @returns `ok` 与界面提示文案。
   */
  configCheck(): Promise<{ ok: boolean; message: string }> {
    return this.request("config.check") as Promise<{ ok: boolean; message: string }>;
  }

  /**
   * 切换到某个已保存的配置档。
   *
   * @param name 配置档名。
   * @returns 切换后的配置信息。
   */
  activateProfile(name: string): Promise<ProviderConfig> {
    return this.request("config.activate", { name }) as Promise<ProviderConfig>;
  }

  /**
   * 保存整套配置档并激活指定档。
   *
   * @param input 配置档列表、激活档名与可选明文 key。
   * @returns 保存后的配置信息。
   */
  saveProfiles(input: {
    profiles: ProviderProfile[];
    active: string;
    keys?: Record<string, string>;
  }): Promise<ProviderConfig> {
    return this.request("config.saveProfiles", input) as Promise<ProviderConfig>;
  }

  /**
   * 读取联网搜索配置（不含 key 值）。
   *
   * @returns 搜索源与是否已保存 Tavily key。
   */
  getSearchConfig(): Promise<SearchConfig> {
    return this.request("config.getSearch") as Promise<SearchConfig>;
  }

  /**
   * 保存联网搜索配置（Tavily key 加密落盘）。
   *
   * @param provider 搜索源。
   * @param apiKey 明文 Tavily key；留空表示保留已保存的 key。
   * @returns 保存后的搜索配置（不含 key）。
   */
  saveSearchConfig(provider: "bing" | "tavily", apiKey?: string): Promise<SearchConfig> {
    return this.request("config.saveSearch", { provider, apiKey }) as Promise<SearchConfig>;
  }

  /**
   * 从 provider 的 Base URL 拉取模型名列表。
   *
   * @param params provider/baseUrl 与凭据来源（明文 key 优先于配置档已存 key）。
   * @returns 模型名、provider 返回的上下文窗口与失败原因。
   */
  listModels(params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }): Promise<ModelListResult> {
    return this.request("models.list", params) as Promise<ModelListResult>;
  }

  /**
   * 列出已配置的 MCP server 及连接状态。
   *
   * @returns 各 server 的状态与配置回填信息。
   */
  mcpList(): Promise<McpServerInfo[]> {
    return this.request("mcp.list") as Promise<McpServerInfo[]>;
  }

  /**
   * 应用新的 MCP server 配置（保存 `[mcp]` 段 + 断开重连）。
   *
   * @param servers 服务名 → stdio 配置。
   * @returns 各 server 的连接状态。
   */
  mcpSet(servers: Record<string, McpServerConfig>): Promise<McpServerInfo[]> {
    return this.request("mcp.set", { servers }) as Promise<McpServerInfo[]>;
  }

  /**
   * 列出全部 skill（不含正文）。
   *
   * @returns skill 元信息列表。
   */
  skillList(): Promise<SkillInfo[]> {
    return this.request("skill.list") as Promise<SkillInfo[]>;
  }

  /**
   * 读取单个 skill 的完整信息（含 SKILL.md 正文）。
   *
   * @param name skill 名。
   */
  skillGet(name: string): Promise<SkillInfo> {
    return this.request("skill.get", { name }) as Promise<SkillInfo>;
  }

  /**
   * 创建（或覆盖）一个 skill。
   *
   * @param name skill 名。
   * @param content SKILL.md 正文。
   */
  skillCreate(name: string, content: string): Promise<SkillInfo> {
    return this.request("skill.create", { name, content }) as Promise<SkillInfo>;
  }

  /**
   * 删除一个 skill。
   *
   * @param name skill 名。
   */
  skillDelete(name: string): Promise<null> {
    return this.request("skill.delete", { name }) as Promise<null>;
  }

  /* ---------------- 内部实现 ---------------- */

  /**
   * 发一条带 id 的请求，按 id 匹配响应。
   *
   * @param method 协议 method。
   * @param params 请求参数。
   * @param timeoutMs 超时毫秒数；运行类请求传更长的值。
   * @returns 服务端的 `result`。
   * @throws 服务端返回错误或超时。
   */
  private request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs: number = AgentClient.REQUEST_TIMEOUT_MS,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.connected) {
        reject(new Error("core 未连接"));
        return;
      }
      const id = ++this.seq;
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (this.pending.delete(id)) reject(new Error(`请求超时: ${method}`));
            }, timeoutMs)
          : undefined;
      this.pending.set(id, {
        resolve: (r) => {
          if (timer) clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        },
      });
      this.ws?.send(JSON.stringify({ id, method, params }));
    });
  }

  private handleMessage(raw: string): void {
    const msg = JSON.parse(raw) as WireMessage & ServerEvent;
    // 协议校验失败等全局错误没有 id：直接失败全部等待中的请求，避免各自超时。
    if (msg.id === null && msg.ok === false) {
      this.failAll(new Error(msg.error ?? "协议错误"));
      return;
    }
    if (msg.id !== undefined) {
      const id = Number(msg.id); // 我们发送的 id 恒为自增数字，服务端原样带回
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      msg.ok ? waiter.resolve(msg.result) : waiter.reject(new Error(msg.error ?? "未知错误"));
      return;
    }
    this.onEvent?.(msg as ServerEvent);
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}