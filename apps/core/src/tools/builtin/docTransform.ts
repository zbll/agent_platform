import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import JSZip from "jszip";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

// 内置工具 `doc_transform`：把改写/翻译/汇总后的文本写成工作区文档。
//
// - 模型先调用 `doc_read` 读取原文，完成改写后把结果作为 `content` 传入；
// - 扩展名决定输出格式：.md/.markdown/.txt/.csv/.json/.log 写 UTF-8 文本，
//   .docx 用 JSZip 生成最小 Word 包（支持 # 标题与 - 列表）；
// - medium 风险（写文件有副作用）→ 走审批；
// - 路径经 `resolveInWorkspace` 白名单校验，父目录自动创建。
//
// Word 包用 JSZip 直接生成：这里只需要纯段落，避免再引入一个写文档的依赖。

const MAX_CONTENT = 2_000_000;

const DocTransformSchema = z.object({
  /** 输出文件（相对工作区根），扩展名决定格式。 */
  filename: z.string().min(1).max(300),
  /** 改写/翻译/汇总后的正文。 */
  content: z.string().min(1).max(MAX_CONTENT),
});

type TextFormat = "markdown" | "text" | "csv" | "json" | "log";

const TEXT_FORMATS: Record<string, TextFormat> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".csv": "csv",
  ".json": "json",
  ".log": "log",
};

function stripInvalidXmlChars(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code === 0x9 ||
      code === 0xa ||
      code === 0xd ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000
    ) {
      out += ch;
    }
  }
  return out;
}

function escapeXml(text: string): string {
  return stripInvalidXmlChars(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * 一行文本 → Word 段落 XML。
 *
 * 支持 `#` / `##` / `###` 标题（加粗 + 字号）与 `-` / `*` 列表（项目符号 + 缩进）；
 * 其余按纯文本段落处理。
 *
 * @param line 正文中的一行。
 * @returns `<w:p>` 片段。
 */
function paragraphXml(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return "<w:p/>";

  const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
  if (heading) {
    const level = heading[1].length;
    return (
      `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/>` +
      `<w:spacing w:before="240" w:after="120"/></w:pPr>` +
      `<w:r><w:t xml:space="preserve">${escapeXml(heading[2])}</w:t></w:r></w:p>`
    );
  }

  const bullet = trimmed.match(/^[-*]\s+(.+)$/);
  if (bullet) {
    return (
      `<w:p><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>` +
      `<w:r><w:t xml:space="preserve">• ${escapeXml(bullet[1])}</w:t></w:r></w:p>`
    );
  }

  return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
}

/**
 * Heading 1–3 的 Word 样式定义（含 outlineLvl，便于导航窗格/TOC 识别）。
 *
 * @param level 标题级别 1–3。
 * @param size 字号（半磅）。
 * @param outline 大纲级别（0–2）。
 * @returns `<w:style>` 片段。
 */
function headingStyleXml(level: number, size: number, outline: number): string {
  return (
    `<w:style w:type="paragraph" w:styleId="Heading${level}">` +
    `<w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
    `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${outline}"/></w:pPr>` +
    `<w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>` +
    "</w:style>"
  );
}

/**
 * 生成最小可用的 .docx 包。
 *
 * @param content 模型给出的正文。
 * @returns docx 文件的 Buffer。
 */
async function buildDocx(content: string): Promise<Buffer> {
  const body = content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(paragraphXml)
    .join("");

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${body}` +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
    "</w:body></w:document>";

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    "</Types>";

  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    "</Relationships>";

  const documentRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    "</Relationships>";

  const styles =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    headingStyleXml(1, 32, 0) +
    headingStyleXml(2, 28, 1) +
    headingStyleXml(3, 24, 2) +
    "</w:styles>";

  const zip = new JSZip();
  zip.file("[Content_Types].xml", contentTypes);
  zip.folder("_rels")!.file(".rels", rels);
  const word = zip.folder("word")!;
  word.file("document.xml", documentXml);
  word.file("styles.xml", styles);
  word.folder("_rels")!.file("document.xml.rels", documentRels);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

registerTool({
  name: "doc_transform",
  description:
    "把改写/翻译/汇总后的文本写成工作区文档。先用 doc_read 读取原文，完成改写后把结果作为 content 传入；filename 需带 .md / .txt / .docx 等扩展名，扩展名决定输出格式（Word 支持 # 标题与 - 列表）。",
  schema: DocTransformSchema,
  risk: "medium",
  run: async (rawArgs, ctx) => {
    const { filename, content } = DocTransformSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, filename);
    const ext = extname(filename).toLowerCase();
    const textFormat = TEXT_FORMATS[ext];

    if (!textFormat && ext !== ".docx") {
      throw new Error(`暂不支持生成 ${ext || "无扩展名"} 文件（支持 .md / .txt / .docx）`);
    }

    await mkdir(dirname(target), { recursive: true });

    if (ext === ".docx") {
      const buf = await buildDocx(content);
      await writeFile(target, buf);
      return { ok: true, path: target, format: "docx", bytes: buf.length };
    }

    await writeFile(target, content, "utf8");
    return { ok: true, path: target, format: textFormat, bytes: Buffer.byteLength(content) };
  },
});
