import { randomUUID } from "node:crypto";
import { AIMessage, HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type {
  ApprovalDecision,
  ChatItem,
  PendingAction,
  ServerEvent,
  SessionMeta,
} from "@agent-platform/shared";

import { buildGraph } from "../agent/graph";
import { createChatModel } from "../providers/factory";
import type { AppConfig } from "../config";
import { listToolInfo } from "../tools/registry";

/** 图 stream 产出的 __interrupt__ 载荷（值格式由 langgraph 序列化）。 */
interface InterruptPayload {
  value: unknown;
  resumption?: unknown;
}

interface Session {
  meta: SessionMeta;
  abort?: AbortController;
}

/** 一次图运行的出口：事件发射器。 */
export type Emit = (ev: ServerEvent) => void;

/** 把 langchain BaseMessage 序列化为对外 ChatItem。 */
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
  return item;
}

/**
 * 运行时：会话生命周期 + 图的运行入口，产出统一事件流。
 * 不依赖任何传输层（WS/stdio/未来 CLI 直接复用）。
 */
export class AgentRuntime {
  private model: BaseChatModel;
  private graph: ReturnType<typeof buildGraph>;
  private sessions = new Map<string, Session>();

  constructor(cfg: AppConfig) {
    this.model = createChatModel(cfg);
    this.graph = buildGraph(this.model);
  }

  /* ---------------- 会话 ---------------- */

  createSession(workspace?: string): SessionMeta {
    const now = new Date().toISOString();
    const meta: SessionMeta = {
      id: randomUUID(),
      title: "新会话",
      createdAt: now,
      lastActiveAt: now,
      workspace,
      contextCount: 0,
    };
    this.sessions.set(meta.id, { meta });
    return meta;
  }

  listSessions(): SessionMeta[] {
    return [...this.sessions.values()]
      .map((s) => s.meta)
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  }

  private mustGetSession(sessionId: string): Session {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`会话不存在: ${sessionId}`);
    return s;
  }

  /** 最近挂起的审批（跑失败/未挂起时为 undefined）。 */
  async pendingAction(sessionId: string): Promise<PendingAction | undefined> {
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    return gs.values.pendingAction as PendingAction | undefined;
  }

  async messages(sessionId: string): Promise<ChatItem[]> {
    const gs = await this.graph.getState({ configurable: { thread_id: sessionId } });
    const meta = this.mustGetSession(sessionId).meta;
    meta.contextCount = gs.values.messages.length;
    return (gs.values.messages as BaseMessage[]).map(serializeMessage);
  }

  meta(sessionId: string): SessionMeta {
    return this.mustGetSession(sessionId).meta;
  }

  async sessionState(sessionId: string): Promise<{ meta: SessionMeta; messages: ChatItem[] }> {
    return { meta: this.meta(sessionId), messages: await this.messages(sessionId) };
  }

  /* ---------------- 运行 ---------------- */

  /**
   * 处理一次图 stream：识别 __interrupt__ 挂起，把节点级事件转给 emit。
   * 约定：每遇到一次挂起 yield 一次，调用方据此区分「完成」与「等待审批」。
   */
  private async *runGraph(
    sessionId: string,
    input:
      | { messages: BaseMessage[]; context: { workspace?: string } }
      | Command,
    emit: Emit,
  ): AsyncGenerator<void> {
    const session = this.mustGetSession(sessionId);
    session.abort = new AbortController();
    try {
      // langgraph 1.x 的 Command 泛型携带节点名方案，stream 输入需要与之对齐；
      // 这里 resume 内容已由上层按协议校验，直接按图输入处理。
      const stream = await this.graph.stream(input as never, {
        configurable: { thread_id: sessionId },
        signal: session.abort.signal,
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
      session.abort = undefined;
    }
  }

  /** 发起一轮：插入用户消息并跑图直到结束或挂起。 */
  async invoke(sessionId: string, content: string, emit: Emit): Promise<{ finished: boolean }> {
    const s = this.mustGetSession(sessionId);
    s.meta.lastActiveAt = new Date().toISOString();
    const workspace = s.meta.workspace;
    const input = {
      messages: [new HumanMessage(content)],
      context: { workspace },
    };
    // 预算略过第一轮 done 占位
    let interrupted = false;
    for await (const _ of this.runGraph(sessionId, input, emit)) {
      interrupted = true;
    }
    if (!interrupted) emit({ kind: "done", sessionId });
    return { finished: !interrupted };
  }

  /** 恢复：把用户决策传回挂起的 approve 节点继续。 */
  async resume(
    sessionId: string,
    decision: ApprovalDecision,
    emit: Emit,
  ): Promise<{ finished: boolean }> {
    let interrupted = false;
    for await (const _ of this.runGraph(sessionId, new Command({ resume: decision }), emit)) {
      interrupted = true;
    }
    if (!interrupted) emit({ kind: "done", sessionId });
    return { finished: !interrupted };
  }

  /** 中止当前运行（通过 AbortController）。 */
  cancel(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    s?.abort?.abort();
  }

  toolsInfo() {
    return listToolInfo();
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}