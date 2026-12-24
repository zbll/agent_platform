import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTool } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

const hasGit = Bun.which("git") !== null;
const gitInit = async (ws: string) => {
  const run = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd: ws, stdout: "pipe", stderr: "pipe" });
  run(["init"]);
  run(["config", "user.email", "test@example.com"]);
  run(["config", "user.name", "Test"]);
};

describe.skipIf(!hasGit)("git 封装工具", () => {
  it("git_status 报非仓库错误", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-git-"));
    try {
      await expect(getTool("git_status")!.run({}, { workspace: ws })).rejects.toThrow(/不是 git 仓库/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("status / commit / log / diff 闭环", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-git-"));
    try {
      await gitInit(ws);
      await writeFile(join(ws, "a.txt"), "hello\n");

      const status = (await getTool("git_status")!.run({}, { workspace: ws })) as string;
      expect(status).toContain("a.txt");

      const commit = (await getTool("git_commit")!.run(
        { message: "init commit", files: ["a.txt"] },
        { workspace: ws },
      )) as string;
      expect(commit.startsWith("已提交")).toBe(true);

      const log = (await getTool("git_log")!.run({ limit: 5 }, { workspace: ws })) as string;
      expect(log).toContain("init commit");

      await writeFile(join(ws, "a.txt"), "hello\nworld\n");
      const diff = (await getTool("git_diff")!.run({}, { workspace: ws })) as string;
      expect(diff).toContain("+world");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("git_branch 创建/切换/列表与非法分支名", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-git-"));
    try {
      await gitInit(ws);
      await writeFile(join(ws, "a.txt"), "x\n");
      await getTool("git_commit")!.run({ message: "first", files: ["a.txt"] }, { workspace: ws });

      const created = (await getTool("git_branch")!.run(
        { action: "create", name: "feat/x" },
        { workspace: ws },
      )) as string;
      expect(created).toContain("feat/x");

      const list = (await getTool("git_branch")!.run({ action: "list" }, { workspace: ws })) as string;
      expect(list).toContain("feat/x");

      await expect(
        getTool("git_branch")!.run({ action: "switch", name: "bad..name" }, { workspace: ws }),
      ).rejects.toThrow(/非法分支名/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
