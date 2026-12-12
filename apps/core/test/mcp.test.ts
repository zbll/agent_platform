import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { McpManager } from "../src/mcp/manager";
import { getTool, listTools } from "../src/tools/registry";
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
});