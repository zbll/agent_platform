import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import mammoth from "mammoth";
import { getTool } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

describe("doc_transform", () => {
  const run = (args: unknown, workspace: string) =>
    getTool("doc_transform")!.run(args, { workspace });

  it("写入 Markdown/文本并自动创建父目录", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      const res = (await run(
        {
          filename: "out/summary.md",
          content: "# 摘要\n\n- 第一点\n- 第二点",
        },
        ws,
      )) as { ok: boolean; path: string; format: string; bytes: number };

      expect(res.ok).toBe(true);
      expect(res.format).toBe("markdown");
      expect(res.bytes).toBeGreaterThan(0);
      expect(await readFile(join(ws, "out/summary.md"), "utf8")).toContain("第一点");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("生成 docx，并能用 mammoth 读回正文与列表", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      const res = (await run(
        {
          filename: "report.docx",
          content: "# 周报\n\n完成搜索功能\n\n- 设置页\n- 测试",
        },
        ws,
      )) as { ok: boolean; format: string; bytes: number };

      expect(res.ok).toBe(true);
      expect(res.format).toBe("docx");
      const buf = await readFile(join(ws, "report.docx"));
      expect(buf.subarray(0, 2).toString()).toBe("PK");

      const zip = await JSZip.loadAsync(buf);
      const documentXml = await zip.file("word/document.xml")!.async("string");
      expect(documentXml).toContain('w:pStyle w:val="Heading1"');
      const stylesXml = await zip.file("word/styles.xml")!.async("string");
      expect(stylesXml).toContain('w:styleId="Heading1"');
      expect(zip.file("word/_rels/document.xml.rels")).toBeTruthy();

      const text = (await mammoth.extractRawText({ buffer: buf })).value;
      expect(text).toContain("周报");
      expect(text).toContain("设置页");
      expect(text).toContain("测试");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("拒绝工作区逃逸与不支持的输出格式", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      await expect(run({ filename: "../escape.md", content: "x" }, ws)).rejects.toThrow(
        /超出工作区边界/,
      );
      await expect(run({ filename: "report.pdf", content: "x" }, ws)).rejects.toThrow(
        /暂不支持生成/,
      );
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
