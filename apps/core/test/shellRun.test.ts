import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTool } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

const shellTool = () => getTool("shell_run")!;

describe("shell_run 命令执行", () => {
  it("echo 返回退出码与 stdout", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    try {
      const res = (await shellTool().run({ command: "echo hello-shell" }, { workspace: ws })) as string;
      expect(res).toContain("exitCode=0");
      expect(res).toContain("hello-shell");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("非 0 退出码结果以「执行失败」开头并带 stderr", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    try {
      const res = (await shellTool().run(
        { command: "echo oops >&2; exit 3" },
        { workspace: ws },
      )) as string;
      expect(res.startsWith("执行失败: 命令退出码 3")).toBe(true);
      expect(res).toContain("oops");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("超时终止并以「执行失败」开头", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    try {
      const res = (await shellTool().run(
        { command: "sleep 5", timeoutMs: 1000 },
        { workspace: ws },
      )) as string;
      expect(res.startsWith("执行失败: 命令超时")).toBe(true);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("cwd 逃逸工作区被拒绝", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    try {
      await expect(
        shellTool().run({ command: "pwd", cwd: "../" }, { workspace: ws }),
      ).rejects.toThrow(/超出工作区边界/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("超大输出截断并标记", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    try {
      const res = (await shellTool().run(
        { command: "python3 -c 'print(\"x\"*100000)' || yes x | head -c 100000" },
        { workspace: ws },
      )) as string;
      expect(res).toContain("stdout 已截断");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("子进程环境剔除疑似密钥变量", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    process.env.TEST_FAKE_API_KEY = "secret-value-123";
    try {
      const res = (await shellTool().run(
        { command: "env | grep TEST_FAKE_API_KEY || echo not-found" },
        { workspace: ws },
      )) as string;
      expect(res).toContain("not-found");
      expect(res).not.toContain("secret-value-123");
    } finally {
      delete process.env.TEST_FAKE_API_KEY;
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("cwd 生效", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-shell-"));
    try {
      await writeFile(join(ws, "marker.txt"), "m");
      const res = (await shellTool().run({ command: "cat marker.txt" }, { workspace: ws })) as string;
      expect(res).toContain("m");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
