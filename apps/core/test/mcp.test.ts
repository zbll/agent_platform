import { describe, expect, it } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { McpManager } from "../src/mcp/manager";
import { McpService } from "../src/server/mcpService";
import { getTool, listTools } from "../src/tools/registry";
import { AgentRuntime } from "../src/server/runtime";
import { loadConfig, readConfigFile } from "../src/config";
// 副作用导入：注册内置工具（保证注册表基态一致）
import "../src/tools/registerBuiltins";

/** 本地 echo MCP server 脚本（相对本测试文件）。 */
const ECHO_SCRIPT = join(import.meta.dir, "fixtures/mcp-echo.mjs");

/** 注册一个 echo 工具（绕开 SDK 重载在 zod 3.25 下的过深类型展开）。 */
function createMcpServer() {
  const server = new McpServer({ name: "remote-test", version: "1.0.0" });
  const register = server.tool as unknown as (
    name: string,
    description: string,
    params: Record<string, z.ZodTypeAny>,
    cb: (args: { text: string }) => Promise<{ content: { type: string; text: string }[] }>,
  ) => unknown;
  register.call(server, "echo", "回显文本", { text: z.string() }, async ({ text }) => ({
    content: [{ type: "text", text: `remote echo: ${text}` }],
  }));
  return server;
}

/**
 * 启动本地 streamable HTTP MCP server（无状态：每个 POST 新建 server/transport）。
 *
 * @returns URL 与关闭函数。
 */
async function startHttpMcp(): Promise<{ url: string; close: () => Promise<void> }> {
  const http = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      void (async () => {
        const mcp = createMcpServer();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
        res.on("close", () => {
          void transport.close();
          void mcp.close();
        });
      })().catch((err: unknown) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("content-type", "application/json");
        }
        res.end(JSON.stringify({ error: String(err) }));
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        http.close(() => resolve());
      }),
  };
}

/**
 * 启动本地 SSE MCP server（GET /sse 建流，POST /messages 发消息）。
 *
 * @returns URL 与关闭函数。
 */
async function startSseMcp(): Promise<{ url: string; close: () => Promise<void> }> {
  const mcp = createMcpServer();
  let transport: SSEServerTransport | undefined;
  const http: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", `http://${req.headers.host}`).pathname;
    if (req.method === "GET" && path === "/sse") {
      transport = new SSEServerTransport("/messages", res);
      void mcp.connect(transport);
      return;
    }
    if (req.method === "POST" && path === "/messages" && transport) {
      void transport.handlePostMessage(req, res);
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/sse`,
    close: () =>
      new Promise<void>((resolve) => {
        http.close(() => resolve());
        void mcp.close();
      }),
  };
}

describe("MCP 集成（stdio）", () => {
  it("连接 echo server：工具注册、调用回显、断开后反注册", async () => {
    const m = new McpManager();
    try {
      const statuses = await m.connectAll({
        echo: { type: "stdio", command: "bun", args: [ECHO_SCRIPT] },
      });
      expect(statuses[0]).toMatchObject({ name: "echo", status: "connected" });

      const tool = getTool("echo_echo");
      expect(tool).toBeDefined();
      expect(listTools().some((t) => t.name === "echo_echo")).toBe(true);

      const res = (await tool!.run({ text: "hi" }, {})) as { ok: boolean; text: string };
      expect(res.ok).toBe(true);
      expect(res.text).toContain("echo: hi");

      const st = m.statuses();
      expect(st[0]).toMatchObject({ name: "echo", status: "connected", tools: 1 });
    } finally {
      m.close();
    }
    expect(getTool("echo_echo")).toBeUndefined();
  });

  it("连接失败的服务标记 error 且不注册工具", async () => {
    const m = new McpManager();
    try {
      const statuses = await m.connectAll({
        bad: { type: "stdio", command: "bun", args: ["no-such-script.mjs"] },
      });
      expect(statuses[0]!.status).toBe("error");
      expect(statuses[0]!.error).toBeDefined();
    } finally {
      m.close();
    }
  });

  it("停用的服务不连接、状态为 disabled", async () => {
    const m = new McpManager();
    try {
      const statuses = await m.connectAll({
        echo: { type: "stdio", command: "bun", args: [ECHO_SCRIPT], enabled: false },
      });
      expect(statuses[0]).toMatchObject({ name: "echo", status: "disabled" });
      expect(getTool("echo_echo")).toBeUndefined();
    } finally {
      m.close();
    }
  });

  it("runtime.applyMcpConfig 连接与移除 echo 并持久化配置", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-mcp-"));
    const cfgPath = join(dir, "config.toml");
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:", mcp: {} });
      try {
        const st = await rt.applyMcpConfig(
          { echo: { type: "stdio", command: "bun", args: [ECHO_SCRIPT] } },
          { configPath: cfgPath },
        );
        expect(st[0]).toMatchObject({ name: "echo", status: "connected" });
        expect(getTool("echo_echo")).toBeDefined();

        const saved = readConfigFile(cfgPath);
        expect(Object.keys(saved.mcp?.servers ?? {})).toEqual(["echo"]);
        expect(saved.mcp?.servers?.echo?.command).toBe("bun");
        expect(saved.mcp?.servers?.echo?.args).toEqual([ECHO_SCRIPT]);

        await rt.applyMcpConfig({}, { configPath: cfgPath });
        expect(getTool("echo_echo")).toBeUndefined();
        expect(rt.mcpList()).toEqual([]);
        expect(readConfigFile(cfgPath).mcp?.servers ?? {}).toEqual({});
      } finally {
        rt.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("MCP 集成（远端传输）", () => {
  it("streamable HTTP：连接、注册并调用 echo", async () => {
    const srv = await startHttpMcp();
    const m = new McpManager();
    try {
      const statuses = await m.connectAll({
        remote: { type: "http", url: srv.url, headers: { "X-Test": "1" } },
      });
      expect(statuses[0]).toMatchObject({ name: "remote", status: "connected" });
      expect(getTool("remote_echo")).toBeDefined();

      const res = (await getTool("remote_echo")!.run({ text: "hi" }, {})) as {
        ok: boolean;
        text: string;
      };
      expect(res.ok).toBe(true);
      expect(res.text).toContain("remote echo: hi");
    } finally {
      m.close();
      await srv.close();
    }
    expect(getTool("remote_echo")).toBeUndefined();
  });

  it("SSE：连接、注册并调用 echo", async () => {
    const srv = await startSseMcp();
    const m = new McpManager();
    try {
      const statuses = await m.connectAll({
        sse: { type: "sse", url: srv.url },
      });
      expect(statuses[0]).toMatchObject({ name: "sse", status: "connected" });
      expect(getTool("sse_echo")).toBeDefined();

      const res = (await getTool("sse_echo")!.run({ text: "hi" }, {})) as {
        ok: boolean;
        text: string;
      };
      expect(res.ok).toBe(true);
      expect(res.text).toContain("remote echo: hi");
    } finally {
      m.close();
      await srv.close();
    }
    expect(getTool("sse_echo")).toBeUndefined();
  });

  it("缺少 url 的远端配置标记 error", async () => {
    const m = new McpManager();
    try {
      const statuses = await m.connectAll({ bad: { type: "http" } });
      expect(statuses[0]!.status).toBe("error");
      expect(statuses[0]!.error).toMatch(/缺少 url/);
    } finally {
      m.close();
    }
  });

  it("项目级服务不复制进用户配置，修改后才落盘", async () => {
    const project = {
      proj: { type: "http" as const, url: "https://example.com/mcp", enabled: false },
    };
    const svc = new McpService(() => undefined, project);
    // 启动时原样加载：来源 project，不写入 config.toml。
    await svc.connectIfNeeded({ ...project });
    expect(svc.list()[0]).toMatchObject({ name: "proj", status: "disabled", source: "project" });
    expect(svc.persistedServers()).toEqual({});

    // 用户在设置页修改：写入用户配置并标记 config。
    await svc.apply(
      { proj: { type: "http", url: "https://changed.example/mcp", enabled: false } },
      false,
    );
    expect(svc.list()[0]).toMatchObject({ name: "proj", source: "config" });
    expect(svc.persistedServers().proj?.url).toBe("https://changed.example/mcp");
  });
});