/**
 * 前后端 WebSocket 协议（JSON-RPC 风格）。
 * 前端 ⇄ core(sidecar) 之间唯一的通信契约，稳定后换客户端壳不动核心。
 */
import { z } from "zod";
import type { AgentMeta, ApprovalDecision, PendingAction, ToolEventPayload } from "./types";

/* ==================== 请求 ==================== */

const zId = z.union([z.number(), z.string()]);

export const zRequest = z.discriminatedUnion("method", [
  z.object({
    id: zId,
    method: z.literal("session.create"),
    params: z.object({ workspace: z.string().optional() }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.list"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("session.get"),
    params: z.object({ sessionId: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("tools.list"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("run.invoke"),
    params: z.object({ sessionId: z.string(), content: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("run.resume"),
    params: z.object({
      sessionId: z.string(),
      action: z.literal("approve"),
      decision: z.object({
        allows: z.array(z.string()),
        edited: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
      }),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("run.cancel"),
    params: z.object({ sessionId: z.string() }),
  }),
]);

export type RPCRequest = z.infer<typeof zRequest>;

/** 审批决策既可以从协议 zRequest 派生，也可直接作为 PendingAction 的一个载体。 */
export type { ApprovalDecision };

/* ==================== 响应 ==================== */

export type RPCResponse =
  | { id: number | string | null; ok: true; result: unknown }
  | { id: number | string | null; ok: false; error: string };

/* ==================== 服务端事件流 ==================== */

/** 后端 → 前端的事件流。会话消息、工具状态、审批挂起等全部走这里。 */
export type ServerEvent =
  | { kind: "token"; sessionId: string; text: string }
  | { kind: "state"; sessionId: string; node?: string; item?: import("./types").ChatItem }
  | { kind: "tool"; sessionId: string; payload: ToolEventPayload }
  | { kind: "interrupt"; sessionId: string; action: PendingAction }
  | { kind: "done"; sessionId: string }
  | { kind: "error"; sessionId: string; error: string };

// re-export 常用类型，方便 core / desktop 一处 import。
export type { AgentMeta, ApprovalDecision as ApprovalVerdict, PendingAction, ServerEvent as EventEnvelope };
export type { ChatItem, SessionMeta, ToolCallDto } from "./types";