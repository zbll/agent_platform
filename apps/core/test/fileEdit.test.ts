import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTool } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

const editTool = () => getTool("file_edit")!;

describe("file_edit 精准编辑", () => {
  it("唯一匹配替换并返回 diff 文本", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.txt"), "foo\nbar\nbaz\n");
      const res = (await editTool().run(
        { path: "a.txt", old_string: "bar", new_string: "BAR" },
        { workspace: ws },
      )) as string;
      expect(res.startsWith("已修改 a.txt")).toBe(true);
      expect(res).toContain("--- a/a.txt");
      expect(res).toContain("-bar");
      expect(res).toContain("+BAR");
      expect(await readFile(join(ws, "a.txt"), "utf8")).toBe("foo\nBAR\nbaz\n");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("多匹配且未开 replace_all 时报错且不修改文件", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.txt"), "x x x");
      await expect(
        editTool().run({ path: "a.txt", old_string: "x", new_string: "y" }, { workspace: ws }),
      ).rejects.toThrow(/出现 3 次/);
      expect(await readFile(join(ws, "a.txt"), "utf8")).toBe("x x x");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("replace_all=true 替换全部", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.txt"), "x x x");
      const res = (await editTool().run(
        { path: "a.txt", old_string: "x", new_string: "y", replace_all: true },
        { workspace: ws },
      )) as string;
      expect(res).toContain("3 处");
      expect(await readFile(join(ws, "a.txt"), "utf8")).toBe("y y y");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("找不到 old_string 时报错", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.txt"), "abc");
      await expect(
        editTool().run({ path: "a.txt", old_string: "zzz", new_string: "y" }, { workspace: ws }),
      ).rejects.toThrow(/未找到/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("保留 CRLF 原换行风格", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.txt"), "line1\r\nline2\r\n");
      await editTool().run(
        { path: "a.txt", old_string: "line1\nline2", new_string: "line1\nline2\nline3" },
        { workspace: ws },
      );
      expect(await readFile(join(ws, "a.txt"), "utf8")).toBe("line1\r\nline2\r\nline3\r\n");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("拒绝编辑二进制文件", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.bin"), Buffer.from([0x00, 0x01, 0x02]));
      await expect(
        editTool().run({ path: "a.bin", old_string: "x", new_string: "y" }, { workspace: ws }),
      ).rejects.toThrow(/二进制/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("路径逃逸被沙箱拒绝", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await expect(
        editTool().run({ path: "../outside.txt", old_string: "a", new_string: "b" }, { workspace: ws }),
      ).rejects.toThrow(/超出工作区边界/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("preview 钩子返回 unified diff（不写文件）", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      await writeFile(join(ws, "a.txt"), "foo\nbar\n");
      const preview = await editTool().preview!(
        { path: "a.txt", old_string: "bar", new_string: "BAR" },
        { workspace: ws },
      );
      expect(preview?.diff).toContain("--- a/a.txt");
      expect(preview?.diff).toContain("+BAR");
      expect(await readFile(join(ws, "a.txt"), "utf8")).toBe("foo\nbar\n");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("preview 失败时返回 undefined", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-edit-"));
    try {
      const preview = await editTool().preview!(
        { path: "missing.txt", old_string: "a", new_string: "b" },
        { workspace: ws },
      );
      expect(preview).toBeUndefined();
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
