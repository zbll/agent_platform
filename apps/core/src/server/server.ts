import { timingSafeEqual } from "node:crypto";
import type { ServerWebSocket } from "bun";
import { zRequest, type RPCRequest, type RPCResponse, type ServerEvent } from "@agent-platform/shared";

import type { AppConfig } from "../config";
import type { AgentRuntime } from "./runtime";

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
 * 安全边界：只绑回环地址；设置 `AGENT_WS_TOKEN` 后要求握手携带同一 token
 * （`?token=` 查询参数或 `x-agent-token` 头），否则拒绝升级。token 由壳经环境变量
 * 注入（见 architecture.md §3），未设置时不校验——仅限本机开发。
 *
 * @param cfg 运行配置（host/port/wsToken）。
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
      const url = new URL(req.url);
      // healthz 保持公开：壳在拿到 token 前也要能探测 sidecar 是否就绪，且不泄露业务信息。
      if (url.pathname === "/healthz") {
        return Response.json({ ok: true });
      }
      if (cfg.wsToken && !isAuthorized(req, url, cfg.wsToken)) {
        return new Response("unauthorized", { status: 401 });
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

  // port 可能为 0（由系统分配），日志里报实际端口，壳据此解析 WS URL。
  console.log(`[core] ws://${cfg.host}:${server.port}  (provider=${cfg.provider})`);
  return server;
}

/**
 * 把 ServerEvent 序列化发给某个连接。
 *
 * @param ws 目标连接。
 * @param ev 要推送的事件（事件消息不含 id，客户端凭 kind 识别）。
 */
function sendEvent(ws: ServerWebSocket<WsPeer>, ev: ServerEvent) {
  ws.send(JSON.stringify(ev));
}

/**
 * 处理一条入站消息：解析 JSON → `zRequest` 校验 → 按 method 分发。
 *
 * 非法 JSON / 未通过 schema 校验的消息统一回 `{ ok: false, error }`（id 用 null），
 * 不让坏消息穿透到 runtime。未知 method 由 zod 判别式联合直接拒绝。
 *
 * @param ws 请求来源连接。
 * @param raw 原始消息帧。
 * @param runtime 会话/图运行入口。
 */
async function handleMessage(
  ws: ServerWebSocket<WsPeer>,
  raw: Buffer | ArrayBuffer | string,
  runtime: AgentRuntime,
) {
  const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array);
  let parsed: ReturnType<typeof zRequest.safeParse>;
  let value: unknown;
  try {
    value = JSON.parse(text);
    parsed = zRequest.safeParse(value);
  } catch {
    respond(ws, { id: null, ok: false, error: "非法的 JSON" });
    return;
  }

  if (!parsed.success) {
    // 尽量带回请求 id，否则客户端只能等到超时（旧 core + 新前端时尤其常见）。
    const rawId = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : undefined;
    const id = typeof rawId === "number" || typeof rawId === "string" ? rawId : null;
    respond(ws, {
      id,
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
      respond(ws, { id: req.id, ok: true, result: await runtime.listSessionsWithPending() });
      break;

    case "session.get": {
      const { messages } = await runtime.sessionState(req.params.sessionId);
      respond(ws, { id: req.id, ok: true, result: messages });
      break;
    }

    case "session.pending": {
      try {
        const action = await runtime.pendingAction(req.params.sessionId);
        respond(ws, { id: req.id, ok: true, result: action });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "context.get": {
      const stats = await runtime.contextStats(req.params.sessionId);
      respond(ws, { id: req.id, ok: true, result: stats });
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

    case "session.fork": {
      try {
        const meta = await runtime.forkSession(req.params.sessionId, req.params.keep);
        respond(ws, { id: req.id, ok: true, result: meta });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "session.truncate": {
      try {
        await runtime.truncateSession(req.params.sessionId, req.params.keep);
        respond(ws, { id: req.id, ok: true, result: null });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "session.compact": {
      try {
        const result = await runtime.compactContext(req.params.sessionId);
        respond(ws, { id: req.id, ok: true, result });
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

    case "skill.list":
      respond(ws, { id: req.id, ok: true, result: runtime.skillList() });
      break;

    case "skill.get": {
      try {
        respond(ws, { id: req.id, ok: true, result: runtime.skillGet(req.params.name) });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "skill.create": {
      try {
        respond(ws, {
          id: req.id,
          ok: true,
          result: runtime.createSkill(req.params.name, req.params.content),
        });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

    case "skill.delete": {
      try {
        runtime.deleteSkill(req.params.name);
        respond(ws, { id: req.id, ok: true, result: null });
      } catch (err) {
        respond(ws, { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      break;
    }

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

    case "config.getSearch":
      respond(ws, { id: req.id, ok: true, result: runtime.searchInfo() });
      break;

    case "config.saveSearch": {
      try {
        const info = runtime.saveSearch(req.params);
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

/**
 * 发一条 JSON-RPC 响应。
 *
 * @param ws 目标连接。
 * @param payload 响应体（带原 id；校验失败时 id 为 null）。
 */
function respond(ws: ServerWebSocket<WsPeer>, payload: RPCResponse) {
  ws.send(JSON.stringify(payload));
}

/**
 * 校验握手携带的 token。
 *
 * 优先 `x-agent-token` 头，其次 `?token=` 查询参数（浏览器 WebSocket 无法自定义头，
 * 壳注入给 WebView 的 token 走查询参数）。用常量时间比较，避免时序泄露。
 *
 * @param req 升级请求。
 * @param url 解析后的请求 URL。
 * @param expected 期望 token。
 * @returns 携带的 token 是否匹配。
 */
function isAuthorized(req: Request, url: URL, expected: string): boolean {
  const presented = req.headers.get("x-agent-token") ?? url.searchParams.get("token") ?? "";
  return safeEqual(presented, expected);
}

// 常量时间字符串比较（长度不同直接返回 false）。
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}
