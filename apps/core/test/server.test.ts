import { describe, expect, it } from "bun:test";
import { loadConfig } from "../src/config";
import { AgentRuntime } from "../src/server/runtime";
import { startServer } from "../src/server/server";

/**
 * WS 握手 token 鉴权（AGENT_WS_TOKEN）：
 * - 未带 token 的升级请求被拒绝；
 * - 带正确 token（查询参数）可建连并正常收发协议消息；
 * - healthz 保持公开，供壳在注入 token 前探测就绪。
 */

const TOKEN = "test-token-123";

function setup(): { rt: AgentRuntime; server: ReturnType<typeof startServer>; httpBase: string; wsBase: string } {
  const rt = new AgentRuntime({ ...loadConfig({}), provider: "mock" }, { dbPath: ":memory:" });
  const cfg = { ...loadConfig({}), host: "127.0.0.1", port: 0, wsToken: TOKEN };
  const server = startServer(cfg, rt);
  return {
    rt,
    server,
    httpBase: `http://127.0.0.1:${server.port}`,
    wsBase: `ws://127.0.0.1:${server.port}`,
  };
}

// 建连；被拒绝时以 error 事件 reject。
function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => reject(new Error("连接超时")), 3_000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("握手被拒绝"));
    };
  });
}

// 发一条 JSON-RPC 请求并等对应响应。
function call(ws: WebSocket, id: number, method: string, params?: object): Promise<unknown> {
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`请求超时: ${method}`)), 3_000);
    const onMsg = (e: MessageEvent) => {
      const msg = JSON.parse(e.data as string);
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener("message", onMsg);
      msg.ok ? resolve(msg.result) : reject(new Error(msg.error));
    };
    ws.addEventListener("message", onMsg);
  });
}

describe("WS 握手 token", () => {
  it("无 token 被拒绝，带 token 可建连并调用协议方法", async () => {
    const { rt, server, wsBase } = setup();
    try {
      await expect(connect(wsBase)).rejects.toThrow(/握手被拒绝/);

      const ws = await connect(`${wsBase}?token=${TOKEN}`);
      try {
        const tools = (await call(ws, 1, "tools.list", {})) as { name: string }[];
        expect(tools.some((t) => t.name === "web_fetch")).toBe(true);
        expect(tools.some((t) => t.name === "web_search")).toBe(true);
        const session = (await call(ws, 2, "session.create", {})) as { id: string };
        expect(session.id).toBeTruthy();
      } finally {
        ws.close();
      }
    } finally {
      server.stop(true);
      rt.close();
    }
  });

  it("healthz 不需要 token（供壳探测就绪）", async () => {
    const { rt, server, httpBase } = setup();
    try {
      const res = await fetch(`${httpBase}/healthz`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    } finally {
      server.stop(true);
      rt.close();
    }
  });

  it("未知 method 返回原请求 id 的错误，而不是让客户端超时", async () => {
    const { rt, server, wsBase } = setup();
    try {
      const ws = await connect(`${wsBase}?token=${TOKEN}`);
      try {
        await expect(call(ws, 7, "no.such.method", {})).rejects.toThrow(/协议校验失败/);
      } finally {
        ws.close();
      }
    } finally {
      server.stop(true);
      rt.close();
    }
  });
});
