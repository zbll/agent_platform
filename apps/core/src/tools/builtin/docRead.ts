import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

/**
 * 内置工具 `doc_read`：从工作区内的常见文档提取纯文本。
 *
 * 支持格式：txt/md/csv/json/log（直接文本）、pdf、docx、xlsx、pptx。
 * 全部走**纯 JS 库本地解析**（unpdf / mammoth / read-excel-file / jszip），
 * 内容不上传。低风险只读，自动放行。
 *
 * pptx 没有现成成熟纯 JS 抽取库，这里用 jszip 解包后正则抓 `<a:t>` 文本，
 * 对以文本为主的幻灯片足够用。
 *
 * @throws 不支持的扩展名 / 文件不存在 / 解析失败时抛错（graph 会转成 ToolMessage）。
 */

const DEFAULT_MAX_CHARS = 100_000;

const DocReadSchema = z.object({
  path: z.string().min(1),
  maxChars: z.number().int().min(100).max(1_000_000).default(DEFAULT_MAX_CHARS),
});

/** 已支持的扩展名 → 格式名。 */
const FORMATS: Record<string, string> = {
  ".txt": "txt",
  ".md": "markdown",
  ".csv": "csv",
  ".json": "json",
  ".log": "log",
  ".pdf": "pdf",
  ".docx": "docx",
  ".xlsx": "xlsx",
  ".pptx": "pptx",
};

/** 解 XML 实体（pptx 文本断行提取用）。 */
function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * 按格式抽取纯文本。返回 `{ format, text }`。
 * 各解析库通过动态 import 加载（工具冷启动时一次），避免影响 core 主包体积与启动。
 */
async function extractText(path: string, buf: Buffer): Promise<{ format: string; text: string }> {
  const ext = extname(path).toLowerCase();
  const format = FORMATS[ext];
  if (!format) {
    throw new Error(
      `暂不支持解析 .${ext.slice(1)} 文件（支持: ${Object.keys(FORMATS).join(" / ")}）`,
    );
  }

  switch (format) {
    case "txt":
    case "markdown":
    case "csv":
    case "json":
    case "log":
      return { format, text: buf.toString("utf8") };

    case "pdf": {
      const { getDocumentProxy, extractText: extract } = await import("unpdf");
      const doc = await getDocumentProxy(new Uint8Array(buf));
      // unpdf 3.x：返回 { text, totalPages }；旧版返回字符串——两种都兼容。
      const result = (await extract(doc, { mergePages: true })) as
        | string
        | { text?: string; totalText?: string };
      const text = typeof result === "string" ? result : result.text ?? result.totalText ?? "";
      return { format, text };
    }

    case "docx": {
      const mammoth = (await import("mammoth")).default;
      const result = await mammoth.extractRawText({ buffer: buf });
      return { format, text: result.value };
    }

    case "xlsx": {
      // v9 没有根导出（exports 只暴露子路径），且默认导出已改为返回全部 sheet
      // （[{ sheet, data }]）；`readSheet` 直接返回首个 sheet 的行数组。
      // universal 构建接收 ArrayBuffer/ArrayBufferView，Buffer 即是 Uint8Array。
      const { readSheet } = await import("read-excel-file/universal");
      const rows = (await readSheet(new Uint8Array(buf))) as unknown[][];
      const text = rows
        .map((row) => row.map((cell) => (cell == null ? "" : String(cell))).join("\t"))
        .join("\n");
      return { format, text };
    }

    case "pptx": {
      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(buf);
      const slideNames = Object.keys(zip.files)
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort(
          (a, b) =>
            Number(a.match(/slide(\d+)/)?.[1] ?? 0) - Number(b.match(/slide(\d+)/)?.[1] ?? 0),
        );
      const parts = await Promise.all(
        slideNames.map(async (name) => {
          const xml = await zip.file(name)!.async("string");
          const texts = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) =>
            decodeXml(m[1]).trim(),
          );
          return texts.filter(Boolean).join("\n");
        }),
      );
      return { format, text: parts.filter(Boolean).join("\n") };
    }

    default:
      // 格式已在调用方（run）校验过，理论上走不到：仅供类型收口。
      throw new Error(`暂不支持解析 .${ext.slice(1)} 文件`);
  }
}

registerTool({
  name: "doc_read",
  description:
    "从工作区内的文档提取纯文本：支持 pdf / docx / xlsx / pptx 与 txt / md / csv / json / log。本地解析、内容不上传。",
  schema: DocReadSchema,
  risk: "low",
  run: async (rawArgs, ctx) => {
    const { path, maxChars } = DocReadSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, path);
    // 先校验格式再读文件：不支持的扩展名无需读盘（也避免把大文件白读一遍）。
    const ext = extname(path).toLowerCase();
    if (!FORMATS[ext]) {
      throw new Error(
        `暂不支持解析 .${ext.slice(1)} 文件（支持: ${Object.keys(FORMATS).join(" / ")}）`,
      );
    }
    const buf = await readFile(target);
    const { format, text } = await extractText(path, buf);
    const chars = text.length;
    return {
      ok: true,
      path: target,
      format,
      chars,
      truncated: chars > maxChars,
      text: text.slice(0, maxChars),
    };
  },
});