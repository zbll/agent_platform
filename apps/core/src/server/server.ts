import type { ServerWebSocket } from "bun";
import { zRequest, type RPCRequest, type RPCResponse, type ServerEvent } from "@agent-platform/shared";

import type { AppConfig } from "../config";
import { AgentRuntime } from "./runtime";

/**
 * WebSocket JSON-RPC 服务（协议定义见 packages/shared/src/protocol.ts）。
 * 骨架只绑定回环地址，无鉴权（本地调试）；生产鉴权（Rust 注入 token）在 M3 壳层做。
 */
export interface WsPeer {
  sessionId?: string;
}

export function startServer(cfg: AppConfig, runtime: AgentRuntime) {
  const server = Bun.serve<WsPeer>({
    hostname: cfg.host,
    port: cfg.port,
    fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (pathname === "/healthz") {
        return Response.json({ ok: true });
      }
      const upgraded = srv.upgrade(req, { data: {} as WsPeer });
      if (upgraded) return undefined;
      return new Response("expected websocket", { status: 426 });
    },
    websocket: {
      open(ws) {
        ws.data.sessionId = undefined;
      },
      message(ws, raw) {
        handleMessage(ws, raw, runtime).catch((err) => {
          const error = err instanceof Error ? err.message : String(err);
          respond(ws, { id: null, ok: false, error });
        });
      },
    },
  });

  console.log(`[core] ws://${cfg.host}:${cfg.port}  (provider=${cfg.provider})`);
  return server;
}

/** 把 ServerEvent 序列化发给某个连接。事件消息不包含 id，客户端凭 kind 识别。 */
function sendEvent(ws: ServerWebSocket<WsPeer>, ev: ServerEvent) {
  ws.send(JSON.stringify(ev));
}

async function handleMessage(
  ws: ServerWebSocket<WsPeer>,
  raw: Buffer | ArrayBuffer | string,
  runtime: AgentRuntime,
) {
  const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array);
  let parsed: ReturnType<typeof zRequest.safeParse>;
  try {
    parsed = zRequest.safeParse(JSON.parse(text));
  } catch {
    respond(ws, { id: null, ok: false, error: "非法的 JSON" });
    return;
  }

  if (!parsed.success) {
    respond(ws, {
      id: null,
      ok: false,
      error: `协议校验失败: ${parsed.error.issues[0]?.message ?? "?"}`,
    });
    return;
  }
  const req = parsed.data as RPCRequest;

  switch (req.method) {
    case "session.create":
      respond(ws, {
        id: req.id,
        ok: true,
        result: runtime.createSession(req.params?.workspace ?? undefined),
      });
      break;

    case "session.list":
      respond(ws, { id: req.id, ok: true, result: runtime.listSessions() });
      break;

    case "session.get": {
      const { messages } = await runtime.sessionState(req.params.sessionId);
      respond(ws, { id: req.id, ok: true, result: messages });
      break;
    }

    case "tools.list":
      respond(ws, { id: req.id, ok: true, result: runtime.toolsInfo() });
      break;

    case "run.invoke": {
      const { sessionId, content } = req.params;
      const emit = (ev: ServerEvent) => sendEvent(ws, ev);
      const outcome = await runtime.invoke(sessionId, content, emit);
      respond(ws, { id: req.id, ok: true, result: { interrupted: outcome.finished ? null : "pending" } });
      break;
    }

    case "run.resume": {
      const { sessionId, decision } = req.params;
      const emit = (ev: ServerEvent) => sendEvent(ws, ev);
      const outcome = await runtime.resume(sessionId, decision, emit);
      respond(ws, { id: req.id, ok: true, result: { interrupted: outcome.finished ? null : "pending" } });
      break;
    }

    case "run.cancel":
      runtime.cancel(req.params.sessionId);
      respond(ws, { id: req.id, ok: true, result: null });
      break;

    default: {
      const never: never = req;
      void never;
    }
  }
}

function respond(ws: ServerWebSocket<WsPeer>, payload: RPCResponse) {
  ws.send(JSON.stringify(payload));
}