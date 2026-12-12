import { useCallback, useEffect, useReducer, useRef } from "react";
import type {
  ChatItem,
  ContextStats,
  McpServerConfig,
  McpServerInfo,
  ModelListResult,
  PendingAction,
  ProviderConfig,
  ProviderProfile,
  ServerEvent,
  SessionMeta,
} from "@agent-platform/shared";
import { AgentClient } from "@/lib/client";

/** 前端展示用消息（在 ChatItem 基础上补 id / 时间戳）。 */
export interface UiMessage extends ChatItem {
  id: string;
  ts: string;
}

/** 工具生命周期日志（tool 事件渲染用）。 */
export interface ToolLogEntry {
  id: string;
  kind: "start" | "end";
  name: string;
  summary: string;
  ok?: boolean;
}

export type ConnectionState = "connecting" | "connected" | "disconnected";

interface AgentState {
  conn: ConnectionState;
  sessions: SessionMeta[];
  activeId: string | null;
  messages: UiMessage[];
  liveText: string;
  /** 当前图节点（agent/approve/ask/execute_tools），用于显示运行阶段。 */
  phase: string | null;
  pendingAction: PendingAction | null;
  tools: ToolLogEntry[];
  running: boolean;
  error: string | null;
  /** 已保存的 provider 配置档与当前激活档（聊天输入框的模型切换用）。 */
  profiles: ProviderProfile[];
  activeProfile: string | null;
  activeModel: string | null;
  /** 配置档每次保存/切换后自增；聊天区据此重拉模型列表（Key 变了但档名/地址没变时也能刷新）。 */
  configRevision: number;
  /** 当前会话的上下文占用估算（模型下拉框右侧展示）。 */
  context: ContextStats | null;
}

type Action =
  | { type: "conn"; conn: ConnectionState }
  | { type: "sessions"; sessions: SessionMeta[] }
  | { type: "active"; activeId: string | null; messages: UiMessage[]; tools: [] }
  | { type: "messages"; messages: UiMessage[] }
  | { type: "user"; message: UiMessage }
  | { type: "context"; context: ContextStats | null }
  | { type: "token"; text: string }
  | { type: "phase"; phase: string | null }
  | { type: "flush" }
  | { type: "done" }
  | { type: "interrupt"; action: PendingAction }
  | { type: "clearpending" }
  | { type: "tool"; entry: ToolLogEntry }
  | { type: "running"; running: boolean }
  | { type: "error"; error: string | null }
  | { type: "config"; profiles: ProviderProfile[]; activeProfile: string | null; activeModel: string | null };

const uid = () => (crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));

function reducer(s: AgentState, a: Action): AgentState {
  switch (a.type) {
    case "conn":
      return { ...s, conn: a.conn };
    case "sessions":
      return { ...s, sessions: a.sessions };
    case "active":
      return {
        ...s,
        activeId: a.activeId,
        messages: a.messages,
        tools: a.tools,
        liveText: "",
        phase: null,
        context: null,
        error: null,
      };
    case "messages":
      // 用服务端权威列表整体替换（含工具结果等图内注入的 tool 消息）。
      return { ...s, messages: a.messages, liveText: "", tools: [], phase: null };
    case "user":
      return { ...s, messages: [...s.messages, a.message] };
    case "context":
      return { ...s, context: a.context };
    case "token":
      return { ...s, liveText: s.liveText + a.text, phase: "agent" };
    case "phase":
      return { ...s, phase: a.phase };
    case "flush": {
      // 工具开始/挂起前，把已流出的文本固化成一条 assistant 消息，
      // 让工具卡片出现在这段文本之后，而不是永远堆在会话最底部。
      const text = s.liveText;
      if (!text) return s;
      return {
        ...s,
        liveText: "",
        messages: [...s.messages, { role: "assistant", content: text, id: uid(), ts: new Date().toISOString() }],
      };
    }
    case "done": {
      // 流式结束：缓冲区（此前 token 已逐段入队）固化成一个 assistant 消息。
      // 没有产出文本（如仅工具调用步骤）则忽略。工具日志由 done 后的权威消息接管。
      const text = s.liveText;
      return text
        ? {
            ...s,
            running: false,
            phase: null,
            tools: [],
            liveText: "",
            messages: [...s.messages, { role: "assistant", content: text, id: uid(), ts: new Date().toISOString() }],
          }
        : { ...s, running: false, phase: null, tools: [] };
    }
    case "interrupt":
      return { ...s, pendingAction: a.action, running: false, phase: null };
    case "clearpending":
      return { ...s, pendingAction: null };
    case "tool":
      return { ...s, tools: [...s.tools, a.entry] };
    case "running":
      return { ...s, running: a.running };
    case "error":
      return { ...s, error: a.error, phase: null };
    case "config":
      return {
        ...s,
        profiles: a.profiles,
        activeProfile: a.activeProfile,
        activeModel: a.activeModel,
        configRevision: s.configRevision + 1,
      };
  }
}

const initial: AgentState = {
  conn: "connecting",
  sessions: [],
  activeId: null,
  messages: [],
  liveText: "",
  phase: null,
  pendingAction: null,
  tools: [],
  running: false,
  error: null,
  profiles: [],
  activeProfile: null,
  activeModel: null,
  configRevision: 0,
  context: null,
};

/**
 * 前端 agent 运行时：连接 core WS，管理会话与当前会话的前端状态。
 *
 * 消费方 API：
 * - `send(content)` 发一轮消息；`decide(allows)` 响应审批；`cancelRun()` 中止；
 * - `createSession()` / `switchSession(id)` 会话管理；
 * - token 流式追加、interrupt、tool 日志等事件副作用自动落到状态里。
 */
export function useAgent() {
  const [state, dispatch] = useReducer(reducer, initial);
  // 把 core 返回的配置信息落到状态（配置档 + 当前激活）。
  const applyConfigInfo = (c: ProviderConfig) =>
    dispatch({
      type: "config",
      profiles: c.profiles ?? [],
      activeProfile: c.activeName ?? null,
      activeModel: c.model,
    });
  // client 组件级复用；StrictMode 双挂载时以 close/重连保证只有一条连接。
  const clientRef = useRef<AgentClient | null>(null);
  // activeId 走 ref：事件回调在首次 effect 里创建（空依赖），必须读最新值做会话过滤。
  const activeIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeIdRef.current = state.activeId;
  }, [state.activeId]);

  useEffect(() => {
    if (!clientRef.current) clientRef.current = new AgentClient();
    const client = clientRef.current;
    client.onEvent = (ev: ServerEvent) => {
      // 只处理当前激活会话的事件（会话级元数据事件除外）。
      const active = activeIdRef.current;
      if (active && ev.sessionId !== active) return;
      switch (ev.kind) {
        case "token":
          dispatch({ type: "token", text: ev.text });
          break;
        case "state":
          dispatch({ type: "phase", phase: ev.node ?? null });
          break;
        case "tool":
          // 工具开始前把已流出的文本固化，让工具行出现在文本之后。
          if (ev.payload.kind === "start") {
            dispatch({ type: "flush" });
            dispatch({ type: "phase", phase: "execute_tools" });
          }
          dispatch({
            type: "tool",
            entry: {
              id: ev.payload.callId,
              kind: ev.payload.kind,
              name: ev.payload.name,
              summary: ev.payload.summary,
              ok: ev.payload.kind === "end" ? ev.payload.ok : undefined,
            },
          });
          break;
        case "interrupt":
          // 挂起前同样固化当前文本，避免审批/澄清时的回答与后续输出粘在一起。
          dispatch({ type: "flush" });
          dispatch({ type: "interrupt", action: ev.action });
          break;
        case "done":
          // liveText 固化在 reducer 内完成（保证 token 先于 done 入队），
          // 之后从 core 拉取权威消息列表与上下文占用整体同步。
          dispatch({ type: "done" });
          {
            const active = activeIdRef.current;
            if (active) {
              void Promise.all([
                client.getSession(active),
                client.getContext(active).catch(() => null),
              ])
                .then(([msgs, ctx]) => {
                  if (cancelled) return;
                  dispatch({
                    type: "messages",
                    messages: (msgs as ChatItem[]).map((m) => ({
                      ...m,
                      id: uid(),
                      ts: m.ts ?? "",
                    })),
                  });
                  dispatch({ type: "context", context: ctx });
                })
                .catch(() => undefined);
            }
          }
          break;
        case "error":
          dispatch({ type: "error", error: ev.error });
          dispatch({ type: "running", running: false });
          break;
        default:
          break;
      }
    };

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // 拉取会话列表刷新侧栏（重连后标题/排序可能已更新）。
    const refreshSessions = async () => {
      try {
        const sessions = await client.listSessions();
        if (!cancelled) dispatch({ type: "sessions", sessions });
      } catch {
        // 断连抛错交给 connect 循环处理
      }
    };

    // 连接：失败或断开后 3s 自动重试，直至组件卸载。
    const connect = async () => {
      if (cancelled) return;
      dispatch({ type: "conn", conn: "connecting" });
      try {
        await client.connect();
        if (cancelled) return;
        dispatch({ type: "conn", conn: "connected" });
        await refreshSessions();
        try {
          const c = await client.configGet();
          if (!cancelled) applyConfigInfo(c);
        } catch {
          // 配置读取失败不影响连接
        }
      } catch {
        if (cancelled) return;
        dispatch({ type: "conn", conn: "disconnected" });
        timer = setTimeout(connect, 3000);
      }
    };

    client.onclose = () => {
      if (cancelled) return;
      dispatch({ type: "conn", conn: "disconnected" });
      timer = setTimeout(connect, 3000);
    };

    void connect();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      client.close();
      clientRef.current = null;
    };
  }, []);

  /** 发起一轮：乐观插入用户消息 → 调 core 运行（结果异步经事件回流）。 */
  const send = useCallback(
    async (content: string) => {
      const client = clientRef.current;
      if (!client || !state.activeId) return;
      dispatch({ type: "user", message: { role: "user", content, id: uid(), ts: new Date().toISOString() } });
      dispatch({ type: "running", running: true });
      dispatch({ type: "phase", phase: null });
      dispatch({ type: "error", error: null });
      try {
        await client.invoke(state.activeId, content);
        // 首条消息可能已更新会话标题，拉一次侧栏列表
        const sessions = await client.listSessions();
        dispatch({ type: "sessions", sessions });
      } catch (err) {
        dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
        dispatch({ type: "running", running: false });
      }
    },
    [state.activeId],
  );

  /** 响应审批（core 语义：放行集合之外的调用一律拒绝；`always` 为本会话免审批工具名）。 */
  const decide = useCallback(
    async (allows: string[], always?: string[]) => {
      const client = clientRef.current;
      if (!client || !state.activeId || !state.pendingAction) return;
      dispatch({ type: "clearpending" });
      dispatch({ type: "running", running: true });
      dispatch({ type: "phase", phase: null });
      await client.resume(state.activeId, { kind: "tool_approval", allows, always });
    },
    [state.activeId, state.pendingAction],
  );

  /** 回答一次澄清（ask_user 挂起）。 */
  const answer = useCallback(
    async (text: string) => {
      const client = clientRef.current;
      if (!client || !state.activeId || !state.pendingAction) return;
      dispatch({ type: "clearpending" });
      dispatch({ type: "running", running: true });
      dispatch({ type: "phase", phase: null });
      await client.resume(state.activeId, { kind: "ask_user", answer: text });
    },
    [state.activeId, state.pendingAction],
  );

  const cancelRun = useCallback(async () => {
    const client = clientRef.current;
    if (client && state.activeId) {
      await client.cancel(state.activeId);
      dispatch({ type: "running", running: false });
      dispatch({ type: "phase", phase: null });
    }
  }, [state.activeId]);

  const createSession = useCallback(
    async (workspace?: string) => {
      const client = clientRef.current;
      if (!client) return null;
      const meta = await client.createSession(workspace);
      dispatch({ type: "sessions", sessions: [meta, ...state.sessions] });
      dispatch({ type: "active", activeId: meta.id, messages: [], tools: [] });
      return meta;
    },
    [state.sessions],
  );

  const switchSession = useCallback(
    async (id: string) => {
      const client = clientRef.current;
      if (!client || id === state.activeId) return;
      try {
        const [messages, ctx] = await Promise.all([
          client.getSession(id),
          client.getContext(id).catch(() => null),
        ]);
        dispatch({
          type: "active",
          activeId: id,
          messages: (messages as ChatItem[]).map((m) => ({ ...m, id: uid(), ts: m.ts ?? "" })),
          tools: [],
        });
        dispatch({ type: "context", context: ctx });
        dispatch({ type: "running", running: false });
      } catch (err) {
        dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
      }
    },
    [state.activeId],
  );

  /** 重新拉取当前会话的上下文占用（打开占用面板 / 配置变化时用）。 */
  const refreshContext = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !state.activeId) return;
    try {
      dispatch({ type: "context", context: await client.getContext(state.activeId) });
    } catch {
      // 上下文统计失败不影响聊天
    }
  }, [state.activeId]);

  /** 重命名会话（标题去空白后非空才生效）。 */
  const renameSession = useCallback(async (id: string, title: string) => {
    const client = clientRef.current;
    const t = title.trim();
    if (!client || !t) return;
    try {
      await client.updateSession(id, { title: t });
      dispatch({ type: "sessions", sessions: await client.listSessions() });
    } catch (err) {
      dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  /** 置顶 / 取消置顶。 */
  const pinSession = useCallback(async (id: string, pinned: boolean) => {
    const client = clientRef.current;
    if (!client) return;
    try {
      await client.updateSession(id, { pinned });
      dispatch({ type: "sessions", sessions: await client.listSessions() });
    } catch (err) {
      dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  /** 删除会话；若删的是当前会话则清空聊天区。 */
  const deleteSession = useCallback(
    async (id: string) => {
      const client = clientRef.current;
      if (!client) return;
      try {
        await client.deleteSession(id);
        if (state.activeId === id) {
          dispatch({ type: "active", activeId: null, messages: [], tools: [] });
        }
        dispatch({ type: "sessions", sessions: await client.listSessions() });
      } catch (err) {
        dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
      }
    },
    [state.activeId],
  );

  /* ---------------- 配置（设置页用） ---------------- */

  const getProviderConfig = useCallback(async (): Promise<ProviderConfig> => {
    const client = clientRef.current;
    if (!client) throw new Error("未连接 core");
    return client.configGet();
  }, []);

  const checkProviderConfig = useCallback(async () => {
    const client = clientRef.current;
    if (!client) throw new Error("未连接 core");
    return client.configCheck();
  }, []);

  const listModels = useCallback(
    async (params: { provider: string; baseUrl?: string; profileName?: string; apiKey?: string }): Promise<ModelListResult> => {
      const client = clientRef.current;
      if (!client) throw new Error("未连接 core");
      return client.listModels(params);
    },
    [],
  );

  /** 切换当前激活的配置档（聊天输入框右下角的快速切换）。 */
  const switchProfile = useCallback(async (name: string) => {
    const client = clientRef.current;
    if (!client) return;
    try {
      const c = await client.activateProfile(name);
      dispatch({ type: "config", profiles: c.profiles ?? [], activeProfile: c.activeName ?? null, activeModel: c.model });
    } catch (err) {
      dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  /** 给当前生效的配置档设置模型名（聊天输入框右下角选择模型）。 */
  const selectModel = useCallback(
    async (model: string) => {
      const client = clientRef.current;
      if (!client || !state.activeProfile) return;
      const next = state.profiles.map((p) => (p.name === state.activeProfile ? { ...p, model } : p));
      try {
        const c = await client.saveProfiles({ profiles: next, active: state.activeProfile });
        dispatch({ type: "config", profiles: c.profiles ?? [], activeProfile: c.activeName ?? null, activeModel: c.model });
      } catch (err) {
        dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
      }
    },
    [state.profiles, state.activeProfile],
  );

  /** 保存整套配置档并激活指定档（设置页）。 */
  const saveProfiles = useCallback(
    async (input: { profiles: ProviderProfile[]; active: string; keys?: Record<string, string> }) => {
      const client = clientRef.current;
      if (!client) throw new Error("未连接 core");
      const c = await client.saveProfiles(input);
      dispatch({ type: "config", profiles: c.profiles ?? [], activeProfile: c.activeName ?? null, activeModel: c.model });
      return c;
    },
    [],
  );

  const getMcpServers = useCallback(async (): Promise<McpServerInfo[]> => {
    const client = clientRef.current;
    if (!client) throw new Error("未连接 core");
    return client.mcpList();
  }, []);

  const saveMcpServers = useCallback(
    async (servers: Record<string, McpServerConfig>): Promise<McpServerInfo[]> => {
      const client = clientRef.current;
      if (!client) throw new Error("未连接 core");
      return client.mcpSet(servers);
    },
    [],
  );

  return {
    ...state,
    send,
    decide,
    answer,
    cancelRun,
    createSession,
    switchSession,
    refreshContext,
    renameSession,
    pinSession,
    deleteSession,
    getProviderConfig,
    checkProviderConfig,
    listModels,
    switchProfile,
    selectModel,
    saveProfiles,
    getMcpServers,
    saveMcpServers,
  };
}