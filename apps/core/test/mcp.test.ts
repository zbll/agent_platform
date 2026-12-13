import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpManager } from "../src/mcp/manager";
import { getTool, listTools } from "../src/tools/registry";
import { AgentRuntime } from "../src/server/runtime";
import { loadConfig, readConfigFile } from "../src/config";
// 副作用导入：注册内置工具（保证注册表基态一致）
import "../src/tools/registerBuiltins";

/** 本地 echo MCP server 脚本（相对本测试文件）。 */
const ECHO_SCRIPT = join(import.meta.dir, "../script/mcp-echo.mjs");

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