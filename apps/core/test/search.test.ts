import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTool } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

describe("grep 搜索内容", () => {
  it("files_with_matches 返回命中文件", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-grep-"));
    try {
      await writeFile(join(ws, "a.txt"), "hello world\n");
      await mkdir(join(ws, "sub"));
      await writeFile(join(ws, "sub", "b.ts"), "const hello = 1;\n");
      await writeFile(join(ws, "c.md"), "nothing\n");

      const res = (await getTool("grep")!.run(
        { pattern: "hello", output_mode: "files_with_matches" },
        { workspace: ws },
      )) as { files: string[] };
      expect(res.files.sort()).toEqual(["a.txt", "sub/b.ts"]);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("content 模式返回 文件:行号:匹配行", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-grep-"));
    try {
      await writeFile(join(ws, "a.txt"), "one\nhello world\ntwo\n");
      const res = (await getTool("grep")!.run(
        { pattern: "hello", output_mode: "content" },
        { workspace: ws },
      )) as { content: string; count: number };
      expect(res.count).toBe(1);
      expect(res.content).toBe("a.txt:2:hello world");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("glob 过滤文件名与忽略目录", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-grep-"));
    try {
      await writeFile(join(ws, "a.ts"), "needle\n");
      await writeFile(join(ws, "b.md"), "needle\n");
      await mkdir(join(ws, "node_modules"));
      await writeFile(join(ws, "node_modules", "x.ts"), "needle\n");

      const res = (await getTool("grep")!.run(
        { pattern: "needle", glob: "*.ts" },
        { workspace: ws },
      )) as { files: string[] };
      expect(res.files).toEqual(["a.ts"]);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("case_insensitive 与非法正则", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-grep-"));
    try {
      await writeFile(join(ws, "a.txt"), "Hello\n");
      const res = (await getTool("grep")!.run(
        { pattern: "hello", case_insensitive: true },
        { workspace: ws },
      )) as { files: string[] };
      expect(res.files).toEqual(["a.txt"]);
      await expect(getTool("grep")!.run({ pattern: "(" }, { workspace: ws })).rejects.toThrow(
        /非法正则/,
      );
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("head_limit 截断", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-grep-"));
    try {
      await writeFile(join(ws, "a.txt"), "hit\nhit\nhit\nhit\nhit\n");
      const res = (await getTool("grep")!.run(
        { pattern: "hit", output_mode: "content", head_limit: 2 },
        { workspace: ws },
      )) as { count: number; truncated: boolean };
      expect(res.count).toBe(2);
      expect(res.truncated).toBe(true);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});

describe("glob 查找文件", () => {
  it("按模式匹配任意深度并返回相对路径", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-glob-"));
    try {
      await writeFile(join(ws, "a.ts"), "");
      await mkdir(join(ws, "sub", "deep"), { recursive: true });
      await writeFile(join(ws, "sub", "deep", "b.ts"), "");
      await writeFile(join(ws, "sub", "c.md"), "");

      const res = (await getTool("glob")!.run({ pattern: "*.ts" }, { workspace: ws })) as {
        files: string[];
      };
      expect(res.files).toEqual(["a.ts", "sub/deep/b.ts"]);

      const res2 = (await getTool("glob")!.run({ pattern: "sub/**/*.ts" }, { workspace: ws })) as {
        files: string[];
      };
      expect(res2.files).toEqual(["sub/deep/b.ts"]);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("忽略 node_modules 且路径逃逸被拒绝", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-glob-"));
    try {
      await mkdir(join(ws, "node_modules"));
      await writeFile(join(ws, "node_modules", "x.ts"), "");
      await writeFile(join(ws, "a.ts"), "");
      const res = (await getTool("glob")!.run({ pattern: "*.ts" }, { workspace: ws })) as {
        files: string[];
      };
      expect(res.files).toEqual(["a.ts"]);
      await expect(getTool("glob")!.run({ pattern: "*.ts", path: "../" }, { workspace: ws })).rejects.toThrow(
        /超出工作区边界/,
      );
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
