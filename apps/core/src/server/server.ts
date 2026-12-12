import type { ServerWebSocket } from "bun";
import { zRequest, type RPCRequest, type RPCResponse, type ServerEvent } from "@agent-platform/shared";

import type { AppConfig } from "../config";
import { AgentRuntime } from "./runtime";

/** 建连时的连接级元数据（`Bun.serve` 的 data 载荷）。 */
export interface WsPeer {
  /** 本连接当前打开的会话 id（骨架未使用，M3 用于单连接多会话关联）。 */
  sessionId?: string;
}

/**
 * 启动 WebSocket JSON-RPC 服务（协议定义见 packages/shared/src/protocol.ts）。
 *
 * 职责：接收连接 → 按 `zRequest` 校验请求 → 分发到 runtime → 回 JSON-RPC 响应；
 * 同时把 runtime 的 emit 事件逐条序列化推送回客户端（事件消息不带 `id`）。
 *
 * 安全边界（骨架）：只绑回环地址、无鉴权，适合本地开发；生产鉴权
 * （Rust 注入随机 token 握手）在 M3 壳层做——设计见 architecture.md §3。
 *
 * @param cfg 运行配置（host/port）。
 * @param runtime 会话/图运行的入口（事件经参数注入，runtime 不依赖本传输层）。
 * @returns 已启动的 Bun server 句柄（`server.stop()` 可关闭）。
 *
 * @example
 * ```ts
 * startServer(loadConfig(), new AgentRuntime(loadConfig()));
 * // 之后 ws 客户端即可连 ws://127.0.0.1:8765 走 JSON-RPC
 * ```
 */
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

/**
 * 处理一条入站消息：解析 JSON → `zRequest` 校验 → 按 method 分发。
 * 非法 JSON / 未通过 schema 校验的消息统一回 `{ ok: false, error }`（id 用 null），
 * 不让坏消息穿透到 runtime。未知 method 由 zod 判别式联合直接拒绝。
 */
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

    case "session.update": {
      try {
        const meta = runtime.updateSession(req.params.sessionId, {
          title: req.params.title,
          pinned: req.params.pinned,
        });
        respond(ws, { id: req.id, ok: true, result: meta });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "session.delete": {
      try {
        runtime.deleteSession(req.params.sessionId);
        respond(ws, { id: req.id, ok: true, result: null });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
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

    case "mcp.list":
      respond(ws, { id: req.id, ok: true, result: runtime.mcpList() });
      break;

    case "mcp.set": {
      try {
        const statuses = await runtime.applyMcpConfig(req.params.servers);
        respond(ws, { id: req.id, ok: true, result: statuses });
      } catch (err) {
        respond(ws, {
          id: req.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }

    case "config.get":
      respond(ws, { id: req.id, ok: true, result: runtime.configInfo() });
      break;

    case "models.list": {
      const result = await runtime.listModels(req.params);
      respond(ws, { id: req.id, ok: true, result });
      break;
    }

    case "config.check":
      respond(ws, { id: req.id, ok: true, result: runtime.configCheck() });
      break;

    case "config.set": {
      // 应用可能失败（如任务运行中/非法 provider），带原 id 回业务错误，
      // 避免外层兜底的 id:null（客户端无法关联）。
      try {
        const info = runtime.applyProviderConfig(req.params);
        respond(ws, { id: req.id, ok: true, result: info });
      } catch (err) {
        respond(ws, {
          id: req.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      break;
    }

    case "config.activate": {
      try {
        const info = runtime.activateProfile(req.params.name);
        respond(ws, { id: req.id, ok: true, result: info });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "config.saveProfiles": {
      try {
        const info = runtime.applyProfiles(req.params);
        respond(ws, { id: req.id, ok: true, result: info });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    default: {
      const never: never = req;
      void never;
    }
  }
}

/** 发一条 JSON-RPC 响应（带原 id；校验失败时为 null）。 */
function respond(ws: ServerWebSocket<WsPeer>, payload: RPCResponse) {
  ws.send(JSON.stringify(payload));
}