import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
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

/** 会话在侧栏上的活动状态：运行中 / 等待用户审批或回答。 */
export type SessionActivity = "running" | "waiting";

/**
 * 单个会话的运行态。
 *
 * 与"当前激活会话"解耦：切换会话时各会话的流式文本、工具日志、审批挂起
 * 各自保留，事件只写回其所属会话，避免文本串到另一个会话。
 */
interface SessionRunState {
  /** 尚未固化成消息的流式文本。 */
  liveText: string;
  /** 本轮已固化、等 `done` 后被权威消息替换的 assistant 文本。 */
  liveMessages: UiMessage[];
  /** 当前图节点（agent/approve/ask/execute_tools）。 */
  phase: string | null;
  pendingAction: PendingAction | null;
  tools: ToolLogEntry[];
  running: boolean;
  error: string | null;
}

interface AgentState {
  conn: ConnectionState;
  sessions: SessionMeta[];
  activeId: string | null;
  /** 当前激活会话的权威消息（来自 core 的 checkpoint）。 */
  messages: UiMessage[];
  /** 各会话的运行态（按 sessionId 隔离）。 */
  runs: Record<string, SessionRunState>;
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
  | { type: "active"; activeId: string | null; messages: UiMessage[] }
  | { type: "messages"; messages: UiMessage[] }
  | { type: "user"; message: UiMessage }
  | { type: "context"; context: ContextStats | null }
  | { type: "token"; sessionId: string; text: string }
  | { type: "phase"; sessionId: string; phase: string | null }
  | { type: "flush"; sessionId: string }
  | { type: "done"; sessionId: string; active: boolean }
  | { type: "interrupt"; sessionId: string; action: PendingAction }
  | { type: "clearpending"; sessionId: string }
  | { type: "tool"; sessionId: string; entry: ToolLogEntry }
  | { type: "running"; sessionId: string; running: boolean }
  | { type: "error"; sessionId?: string; error: string | null }
  | { type: "dropRun"; sessionId: string }
  | { type: "config"; profiles: ProviderProfile[]; activeProfile: string | null; activeModel: string | null };

const uid = () => (crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));

function emptyRun(): SessionRunState {
  return {
    liveText: "",
    liveMessages: [],
    phase: null,
    pendingAction: null,
    tools: [],
    running: false,
    error: null,
  };
}

/** 对指定会话的运行态做一次不可变更新。 */
function withRun(
  s: AgentState,
  sessionId: string,
  fn: (run: SessionRunState) => SessionRunState,
): AgentState {
  return {
    ...s,
    runs: { ...s.runs, [sessionId]: fn(s.runs[sessionId] ?? emptyRun()) },
  };
}

/** 移除某会话的运行态（会话删除 / 运行彻底结束）。 */
function dropRun(s: AgentState, sessionId: string): AgentState {
  if (!s.runs[sessionId]) return s;
  const runs = { ...s.runs };
  delete runs[sessionId];
  return { ...s, runs };
}

/** 把流式文本固化成一条临时 assistant 消息，让工具卡片出现在文本之后。 */
function flushLiveText(run: SessionRunState): SessionRunState {
  if (!run.liveText) return run;
  return {
    ...run,
    liveText: "",
    liveMessages: [
      ...run.liveMessages,
      { role: "assistant", content: run.liveText, id: uid(), ts: new Date().toISOString() },
    ],
  };
}

function reducer(s: AgentState, a: Action): AgentState {
  switch (a.type) {
    case "conn":
      return { ...s, conn: a.conn };
    case "sessions":
      return { ...s, sessions: a.sessions };
    case "active": {
      // 切换会话：只换权威消息；目标会话的流式/审批状态原样保留。
      // 已进入权威消息的工具调用不再重复显示实时日志，避免切换回来出现两份。
      let runs = s.runs;
      if (a.activeId) {
        const run = s.runs[a.activeId];
        if (run) {
          // 已有工具结果的调用会由会话时间线内联展示；只保留仍在执行/未落盘的工具，
          // 避免切回会话时出现两份，也不会漏掉正在运行的那个。
          const completed = new Set<string>();
          for (const m of a.messages) {
            if (m.role === "tool" && m.toolCallId) completed.add(m.toolCallId);
          }
          // 若最后一条权威 assistant 消息已包含当前流式文本，说明 agent 节点已落盘，
          // 保留 liveText 会在切回时重复显示一份。
          const last = a.messages[a.messages.length - 1];
          const live = run.liveText.trim();
          const duplicated = Boolean(
            live && last?.role === "assistant" && last.content.trim().startsWith(live),
          );
          runs = {
            ...runs,
            [a.activeId]: {
              ...run,
              liveText: duplicated ? "" : run.liveText,
              liveMessages: [],
              tools: run.tools.filter((e) => !completed.has(e.id)),
            },
          };
        }
      }
      return { ...s, activeId: a.activeId, messages: a.messages, runs, error: null, context: null };
    }
    case "messages": {
      // core 的权威消息到达：清掉本轮的临时文本与工具日志。
      let next: AgentState = { ...s, messages: a.messages, error: null };
      if (s.activeId && s.runs[s.activeId]) {
        next = withRun(next, s.activeId, (r) => ({
          ...r,
          liveText: "",
          liveMessages: [],
          tools: [],
        }));
      }
      return next;
    }
    case "user":
      return { ...s, messages: [...s.messages, a.message] };
    case "context":
      return { ...s, context: a.context };
    case "token":
      return withRun(s, a.sessionId, (r) => ({
        ...r,
        liveText: r.liveText + a.text,
        phase: "agent",
        error: null,
      }));
    case "phase":
      return withRun(s, a.sessionId, (r) => ({ ...r, phase: a.phase }));
    case "flush":
      return withRun(s, a.sessionId, flushLiveText);
    case "done": {
      // 非激活会话不需要保留临时展示，权威消息已落 checkpoint，切回时再拉取。
      if (!a.active) return dropRun(s, a.sessionId);
      return withRun(s, a.sessionId, (r) => {
        const flushed = flushLiveText(r);
        return { ...flushed, running: false, phase: null, pendingAction: null };
      });
    }
    case "interrupt":
      return withRun(s, a.sessionId, (r) => ({
        ...flushLiveText(r),
        pendingAction: a.action,
        running: false,
        phase: null,
      }));
    case "clearpending":
      return withRun(s, a.sessionId, (r) => ({ ...r, pendingAction: null }));
    case "tool":
      return withRun(s, a.sessionId, (r) => ({ ...r, tools: [...r.tools, a.entry] }));
    case "running":
      return withRun(s, a.sessionId, (r) => ({ ...r, running: a.running }));
    case "error":
      if (!a.sessionId) return { ...s, error: a.error };
      return withRun(s, a.sessionId, (r) => ({
        ...r,
        error: a.error,
        running: false,
        phase: null,
      }));
    case "dropRun":
      return dropRun(s, a.sessionId);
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
  runs: {},
  error: null,
  profiles: [],
  activeProfile: null,
  activeModel: null,
  configRevision: 0,
  context: null,
};

/**
 * 前端 agent 运行时：连接 core WS，管理会话与各会话的运行态。
 *
 * 运行态按会话隔离（`runs[sessionId]`）：切换会话不会串流式文本，后台会话
 * 仍在推进，侧栏据 `sessionStatus` 展示"运行中/等待审批"。
 *
 * 消费方 API：
 * - `send(content)` 发一轮消息；`decide(allows)` 响应审批；`cancelRun()` 中止；
 * - `createSession()` / `switchSession(id)` 会话管理；
 * - token 流式追加、interrupt、tool 日志等事件副作用自动落到对应会话。
 */
export function useAgent() {
  const [state, dispatch] = useReducer(reducer, initial);
  // client 组件级复用；StrictMode 双挂载时以 close/重连保证只有一条连接。
  const clientRef = useRef<AgentClient | null>(null);
  // activeId 走 ref：事件回调在首次 effect 里创建（空依赖），必须读最新值。
  const activeIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeIdRef.current = state.activeId;
  }, [state.activeId]);

  useEffect(() => {
    if (!clientRef.current) clientRef.current = new AgentClient();
    const client = clientRef.current;
    client.onEvent = (ev: ServerEvent) => {
      // 所有会话的事件都写回该会话的运行态；只有"拉权威消息"依赖当前激活会话。
      switch (ev.kind) {
        case "token":
          dispatch({ type: "token", sessionId: ev.sessionId, text: ev.text });
          break;
        case "state":
          dispatch({ type: "phase", sessionId: ev.sessionId, phase: ev.node ?? null });
          break;
        case "tool":
          // 工具开始前把已流出的文本固化，让工具行出现在文本之后。
          if (ev.payload.kind === "start") {
            dispatch({ type: "flush", sessionId: ev.sessionId });
            dispatch({ type: "phase", sessionId: ev.sessionId, phase: "execute_tools" });
          }
          dispatch({
            type: "tool",
            sessionId: ev.sessionId,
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
          dispatch({ type: "interrupt", sessionId: ev.sessionId, action: ev.action });
          break;
        case "done": {
          const active = activeIdRef.current === ev.sessionId;
          dispatch({ type: "done", sessionId: ev.sessionId, active });
          // liveText 固化在 reducer 内完成（保证 token 先于 done 入队），
          // 之后从 core 拉取权威消息列表与上下文占用整体同步。
          if (active) {
            void Promise.all([
              client.getSession(ev.sessionId),
              client.getContext(ev.sessionId).catch(() => null),
            ])
              .then(([msgs, ctx]) => {
                if (cancelled || activeIdRef.current !== ev.sessionId) return;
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
          break;
        }
        case "error":
          // 主动取消不算错误，只结束运行阶段。
          if (ev.error === "已中止") {
            dispatch({ type: "running", sessionId: ev.sessionId, running: false });
            dispatch({ type: "phase", sessionId: ev.sessionId, phase: null });
          } else {
            dispatch({ type: "error", sessionId: ev.sessionId, error: ev.error });
          }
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
          if (!cancelled) {
            dispatch({
              type: "config",
              profiles: c.profiles ?? [],
              activeProfile: c.activeName ?? null,
              activeModel: c.model,
            });
          }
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
      const id = state.activeId;
      if (!client || !id) return;
      dispatch({ type: "user", message: { role: "user", content, id: uid(), ts: new Date().toISOString() } });
      dispatch({ type: "running", sessionId: id, running: true });
      dispatch({ type: "phase", sessionId: id, phase: null });
      dispatch({ type: "error", sessionId: id, error: null });
      dispatch({ type: "error", error: null });
      try {
        await client.invoke(id, content);
        // 首条消息可能已更新会话标题，拉一次侧栏列表
        const sessions = await client.listSessions();
        dispatch({ type: "sessions", sessions });
      } catch (err) {
        dispatch({
          type: "error",
          sessionId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [state.activeId],
  );

  /** 响应审批（core 语义：放行集合之外的调用一律拒绝；`always` 为本会话免审批工具名）。 */
  const decide = useCallback(
    async (allows: string[], always?: string[]) => {
      const client = clientRef.current;
      const id = state.activeId;
      if (!client || !id) return;
      dispatch({ type: "clearpending", sessionId: id });
      dispatch({ type: "running", sessionId: id, running: true });
      dispatch({ type: "phase", sessionId: id, phase: null });
      try {
        await client.resume(id, { kind: "tool_approval", allows, always });
      } catch (err) {
        dispatch({
          type: "error",
          sessionId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [state.activeId],
  );

  /** 回答一次澄清（ask_user 挂起）。 */
  const answer = useCallback(
    async (text: string) => {
      const client = clientRef.current;
      const id = state.activeId;
      if (!client || !id) return;
      dispatch({ type: "clearpending", sessionId: id });
      dispatch({ type: "running", sessionId: id, running: true });
      dispatch({ type: "phase", sessionId: id, phase: null });
      try {
        await client.resume(id, { kind: "ask_user", answer: text });
      } catch (err) {
        dispatch({
          type: "error",
          sessionId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [state.activeId],
  );

  const cancelRun = useCallback(async () => {
    const client = clientRef.current;
    const id = state.activeId;
    if (client && id) {
      await client.cancel(id);
      dispatch({ type: "running", sessionId: id, running: false });
      dispatch({ type: "phase", sessionId: id, phase: null });
    }
  }, [state.activeId]);

  const createSession = useCallback(
    async (workspace?: string) => {
      const client = clientRef.current;
      if (!client) return null;
      const meta = await client.createSession(workspace);
      activeIdRef.current = meta.id;
      dispatch({ type: "sessions", sessions: [meta, ...state.sessions] });
      dispatch({ type: "active", activeId: meta.id, messages: [] });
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
        // 先同步 ref，避免随后到达的 done 事件按旧会话拉取消息。
        activeIdRef.current = id;
        dispatch({
          type: "active",
          activeId: id,
          messages: (messages as ChatItem[]).map((m) => ({ ...m, id: uid(), ts: m.ts ?? "" })),
        });
        dispatch({ type: "context", context: ctx });
      } catch (err) {
        dispatch({ type: "error", error: err instanceof Error ? err.message : String(err) });
      }
    },
    [state.activeId],
  );

  /** 重新拉取当前会话的上下文占用（打开占用面板 / 配置变化时用）。 */
  const refreshContext = useCallback(async () => {
    const client = clientRef.current;
    const id = state.activeId;
    if (!client || !id) return;
    try {
      dispatch({ type: "context", context: await client.getContext(id) });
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
        dispatch({ type: "dropRun", sessionId: id });
        if (state.activeId === id) {
          activeIdRef.current = null;
          dispatch({ type: "active", activeId: null, messages: [] });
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

  // 侧栏活动状态：运行中优先于等待审批。
  const sessionStatus = useMemo(() => {
    const out: Record<string, SessionActivity> = {};
    for (const [id, run] of Object.entries(state.runs)) {
      if (run.running) out[id] = "running";
      else if (run.pendingAction) out[id] = "waiting";
    }
    return out;
  }, [state.runs]);

  // 当前激活会话的运行态；展示字段全部从它派生，后台会话的状态不会串过来。
  const activeRun = state.activeId ? state.runs[state.activeId] : undefined;
  const messages =
    activeRun && activeRun.liveMessages.length > 0
      ? [...state.messages, ...activeRun.liveMessages]
      : state.messages;

  return {
    ...state,
    messages,
    liveText: activeRun?.liveText ?? "",
    phase: activeRun?.phase ?? null,
    pendingAction: activeRun?.pendingAction ?? null,
    tools: activeRun?.tools ?? [],
    running: activeRun?.running ?? false,
    error: activeRun?.error ?? state.error,
    sessionStatus,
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
