import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import mammoth from "mammoth";
import { getTool } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

async function readParts(path: string) {
  const buf = await readFile(path);
  const zip = await JSZip.loadAsync(buf);
  const documentXml = await zip.file("word/document.xml")!.async("string");
  const stylesXml = await zip.file("word/styles.xml")!.async("string");
  return { buf, zip, documentXml, stylesXml };
}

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

  it("结构化 docx：标题/署名/正文/注脚使用中文办公排版", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      const res = (await run(
        {
          filename: "report.docx",
          title: "这是标题",
          byline: "人民日报　2026-12-13",
          blocks: [
            { type: "paragraph", text: "这是正文" },
            { type: "heading", level: 2, text: "小节" },
            { type: "bullets", items: ["第一点", "第二点"] },
            { type: "note", text: "策划：测试" },
          ],
        },
        ws,
      )) as { ok: boolean; format: string; bytes: number };

      expect(res.ok).toBe(true);
      expect(res.format).toBe("docx");
      const { buf, documentXml, stylesXml } = await readParts(join(ws, "report.docx"));
      expect(buf.subarray(0, 2).toString()).toBe("PK");

      // 标题：Heading1、黑体 22pt、居中
      expect(documentXml).toContain('w:pStyle w:val="Heading1"');
      expect(documentXml).toContain('w:eastAsia="黑体"');
      expect(documentXml).toContain('w:sz w:val="44"');
      expect(documentXml).toContain('w:jc w:val="center"');

      // 正文：宋体 12pt、两端对齐、1.5 倍行距、首行缩进 2 字符
      expect(documentXml).toContain('w:eastAsia="宋体"');
      expect(documentXml).toContain('w:sz w:val="24"');
      expect(documentXml).toContain('w:jc w:val="both"');
      expect(documentXml).toContain('w:line="360"');
      expect(documentXml).toContain('w:firstLine="480"');

      // 署名/注脚：楷体 10.5pt
      expect(documentXml).toContain('w:eastAsia="楷体"');
      expect(documentXml).toContain('w:sz w:val="21"');

      // 样式表与标题大纲级别
      expect(stylesXml).toContain('w:styleId="Heading1"');
      expect(stylesXml).toContain('w:outlineLvl w:val="0"');

      const text = (await mammoth.extractRawText({ buffer: buf })).value;
      expect(text).toContain("这是标题");
      expect(text).toContain("这是正文");
      expect(text).toContain("策划：测试");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("content 模式：首个 H1 提升为文档标题", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      const res = (await run(
        { filename: "simple.docx", content: "# 这是标题\n\n这是正文" },
        ws,
      )) as { ok: boolean; format: string };

      expect(res.ok).toBe(true);
      expect(res.format).toBe("docx");
      const { buf, documentXml } = await readParts(join(ws, "simple.docx"));
      expect(documentXml).toContain('w:pStyle w:val="Heading1"');
      expect(documentXml).toContain('w:sz w:val="44"');
      const text = (await mammoth.extractRawText({ buffer: buf })).value;
      expect(text).toContain("这是标题");
      expect(text).toContain("这是正文");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("结构化内容可写成 Markdown", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      const res = (await run(
        {
          filename: "summary.md",
          title: "标题",
          byline: "署名",
          blocks: [
            { type: "paragraph", text: "正文" },
            { type: "bullets", items: ["一", "二"] },
          ],
        },
        ws,
      )) as { ok: boolean; format: string };

      expect(res.ok).toBe(true);
      expect(res.format).toBe("markdown");
      const text = await readFile(join(ws, "summary.md"), "utf8");
      expect(text).toContain("# 标题");
      expect(text).toContain("正文");
      expect(text).toContain("- 一");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("拒绝工作区逃逸、不支持的格式与空内容", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-doc-"));
    try {
      await expect(run({ filename: "../escape.md", content: "x" }, ws)).rejects.toThrow(
        /超出工作区边界/,
      );
      await expect(run({ filename: "report.pdf", content: "x" }, ws)).rejects.toThrow(
        /暂不支持生成/,
      );
      await expect(run({ filename: "empty.docx" }, ws)).rejects.toThrow(
        /content 或 blocks 至少提供一个/,
      );
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
