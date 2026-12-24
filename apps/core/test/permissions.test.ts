import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deriveRule,
  matchPermissionRule,
  normalizeCommand,
  readWorkspacePermissions,
  writeAllowRule,
} from "../src/tools/permissions";

describe("权限规则语法（Claude Code 风格）", () => {
  it("整工具规则匹配该工具任意参数", () => {
    expect(matchPermissionRule("shell_run", "shell_run", { command: "ls" })).toBe(true);
    expect(matchPermissionRule("Bash", "shell_run", { command: "ls" })).toBe(true);
    expect(matchPermissionRule("shell_run", "file_read", { path: "a.txt" })).toBe(false);
  });

  it("Bash 别名与前缀匹配", () => {
    expect(matchPermissionRule("Bash(git status:*)", "shell_run", { command: "git status" })).toBe(true);
    expect(matchPermissionRule("Bash(git status:*)", "shell_run", { command: "git status -s" })).toBe(true);
    expect(matchPermissionRule("Bash(git status:*)", "shell_run", { command: "git statusx" })).toBe(false);
    expect(matchPermissionRule("Bash(git:*)", "shell_run", { command: "git log -1" })).toBe(true);
    expect(matchPermissionRule("Bash(git:*)", "shell_run", { command: "gitlab" })).toBe(false);
    // 不做 shell 解析：字符层面前缀命中即可（Claude Code 语义的已知边界）
    expect(matchPermissionRule("Bash(git:*)", "shell_run", { command: "git status && echo hi" })).toBe(true);
  });

  it("精确匹配与空白归一化", () => {
    expect(matchPermissionRule("Bash(git status)", "shell_run", { command: "git status" })).toBe(true);
    expect(matchPermissionRule("Bash(git status)", "shell_run", { command: "git status -s" })).toBe(false);
    expect(matchPermissionRule("Bash(git status)", "shell_run", { command: "  git   status  " })).toBe(true);
    expect(normalizeCommand("  git   status  -s ")).toBe("git status -s");
  });

  it("其他工具按主参数匹配", () => {
    expect(matchPermissionRule("Edit(src/a.ts)", "file_edit", { path: "src/a.ts" })).toBe(true);
    expect(matchPermissionRule("file_edit(src/a.ts)", "file_edit", { path: "src/a.ts" })).toBe(true);
    expect(matchPermissionRule("file_edit(src/b.ts)", "file_edit", { path: "src/a.ts" })).toBe(false);
    expect(matchPermissionRule("file_edit", "file_edit", { path: "src/a.ts" })).toBe(true);
  });

  it("非法规则不命中", () => {
    expect(matchPermissionRule("", "shell_run", { command: "ls" })).toBe(false);
    expect(matchPermissionRule("(ls)", "shell_run", { command: "ls" })).toBe(false);
    expect(matchPermissionRule("Bash(ls", "shell_run", { command: "ls" })).toBe(false);
  });
});

describe("deriveRule 生成始终允许规则", () => {
  it("shell 取前两个 token 作前缀", () => {
    expect(deriveRule("shell_run", { command: "git status -s" })).toBe("Bash(git status:*)");
    expect(deriveRule("shell_run", { command: "ls -la" })).toBe("Bash(ls -la:*)");
    expect(deriveRule("shell_run", { command: "pwd" })).toBe("Bash(pwd:*)");
    expect(deriveRule("shell_run", { command: "  git   log  " })).toBe("Bash(git log:*)");
    expect(deriveRule("shell_run", { command: "  " })).toBeUndefined();
  });

  it("非 shell 工具写整工具规则", () => {
    expect(deriveRule("file_edit", { path: "a.ts" })).toBe("file_edit");
    expect(deriveRule("git_commit", { message: "m" })).toBe("git_commit");
  });

  it("生成的规则能被自身匹配命中", () => {
    const rule = deriveRule("shell_run", { command: "git status -s" })!;
    expect(matchPermissionRule(rule, "shell_run", { command: "git status" })).toBe(true);
    expect(matchPermissionRule(rule, "shell_run", { command: "git status --short" })).toBe(true);
  });
});

describe("工作区权限文件读写", () => {
  it("文件不存在时返回空规则且不创建文件", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-perms-"));
    try {
      expect(await readWorkspacePermissions(ws)).toEqual({ allow: [] });
      const res = await readFile(join(ws, ".agent", "settings.local.json"), "utf8").catch(() => null);
      expect(res).toBeNull();
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("writeAllowRule 创建 .agent 目录、保留其他字段、去重", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-perms-"));
    try {
      await mkdir(join(ws, ".agent"), { recursive: true });
      await writeFile(
        join(ws, ".agent", "settings.local.json"),
        JSON.stringify({ theme: "dark", permissions: { deny: ["Bash(rm:*)"], allow: [] } }),
      );

      const first = await writeAllowRule(ws, "Bash(git status:*)");
      expect(first).toEqual({ added: true, rules: ["Bash(git status:*)"] });

      const second = await writeAllowRule(ws, "Bash(git:*)");
      expect(second).toEqual({ added: true, rules: ["Bash(git status:*)", "Bash(git:*)"] });

      const dup = await writeAllowRule(ws, "Bash(git:*)");
      expect(dup).toEqual({ added: false, rules: ["Bash(git status:*)", "Bash(git:*)"] });

      const doc = JSON.parse(await readFile(join(ws, ".agent", "settings.local.json"), "utf8"));
      expect(doc.theme).toBe("dark");
      expect(doc.permissions.deny).toEqual(["Bash(rm:*)"]);
      expect(doc.permissions.allow).toEqual(["Bash(git status:*)", "Bash(git:*)"]);

      expect((await readWorkspacePermissions(ws)).allow).toEqual(["Bash(git status:*)", "Bash(git:*)"]);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("文件不存在时 writeAllowRule 会自动创建新文件", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-perms-"));
    try {
      const res = await writeAllowRule(ws, "Bash(echo:*)");
      expect(res.added).toBe(true);
      const raw = await readFile(join(ws, ".agent", "settings.local.json"), "utf8");
      expect(JSON.parse(raw).permissions.allow).toEqual(["Bash(echo:*)"]);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("非法 JSON 视作无规则并标记 malformed，写入时重置为空文档", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-perms-"));
    try {
      await mkdir(join(ws, ".agent"), { recursive: true });
      await writeFile(join(ws, ".agent", "settings.local.json"), "{ not json");
      expect(await readWorkspacePermissions(ws)).toEqual({ allow: [], malformed: true });
      const res = await writeAllowRule(ws, "Bash(ls:*)");
      expect(res).toEqual({ added: true, rules: ["Bash(ls:*)"] });
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
