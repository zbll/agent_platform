import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import {
  AlignmentType,
  Document,
  HeadingLevel,
  LevelFormat,
  LineRuleType,
  Packer,
  PageBreak,
  Paragraph,
  TextRun,
} from "docx";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

// 内置工具 `doc_transform`：把改写/翻译/汇总后的内容写成工作区文档。
//
// - Word 推荐用结构化输入（title/byline/blocks）：按中文办公文档排版，
//   标题黑体 22pt 居中、正文宋体 12pt、1.5 倍行距、首行缩进 2 字符、两端对齐；
// - 也兼容 `content`（Markdown 文本）：首个 `#` 标题会提升为文档标题；
// - 文本格式（.md/.txt/.csv/.json/.log）写 UTF-8 文本；
// - medium 风险（写文件有副作用）→ 走审批；
// - 路径经 `resolveInWorkspace` 白名单校验，父目录自动创建。

const MAX_CONTENT = 2_000_000;
const MAX_BLOCKS = 500;

const BODY_FONT = "宋体";
const HEADING_FONT = "黑体";
const NOTE_FONT = "楷体";
const BODY_SIZE = 24; // 12pt（docx 用半磅）
const NOTE_SIZE = 21; // 10.5pt
const TITLE_SIZE = 44; // 22pt
const LINE_15 = 360;
const LINE_125 = 300;
const FIRST_LINE_INDENT = 480;

const HeadingBlockSchema = z.object({
  type: z.literal("heading"),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text: z.string().min(1),
});
const ParagraphBlockSchema = z.object({
  type: z.literal("paragraph"),
  text: z.string().min(1),
});
const BulletsBlockSchema = z.object({
  type: z.literal("bullets"),
  items: z.array(z.string().min(1)).min(1),
});
const NumberedBlockSchema = z.object({
  type: z.literal("numbered"),
  items: z.array(z.string().min(1)).min(1),
});
const QuoteBlockSchema = z.object({
  type: z.literal("quote"),
  text: z.string().min(1),
});
const NoteBlockSchema = z.object({
  /** 策划/来源/注脚等，楷体 10.5pt。 */
  type: z.literal("note"),
  text: z.string().min(1),
});
const PageBreakBlockSchema = z.object({ type: z.literal("pageBreak") });

const BlockSchema = z.discriminatedUnion("type", [
  HeadingBlockSchema,
  ParagraphBlockSchema,
  BulletsBlockSchema,
  NumberedBlockSchema,
  QuoteBlockSchema,
  NoteBlockSchema,
  PageBreakBlockSchema,
]);

const DocTransformSchema = z
  .object({
    /** 输出文件（相对工作区根），扩展名决定格式。 */
    filename: z.string().min(1).max(300),
    /** 文档标题（Word：黑体 22pt 居中，Heading1）。 */
    title: z.string().min(1).max(300).optional(),
    subtitle: z.string().min(1).max(300).optional(),
    /** 署名行（Word：楷体 10.5pt 居中）。 */
    byline: z.string().min(1).max(300).optional(),
    /** 结构化正文；与 content 至少提供一个。 */
    blocks: z.array(BlockSchema).min(1).max(MAX_BLOCKS).optional(),
    /** 简化输入：Markdown/纯文本；与 blocks 至少提供一个。 */
    content: z.string().min(1).max(MAX_CONTENT).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.content && !value.blocks?.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "content 或 blocks 至少提供一个",
        path: ["content"],
      });
    }
  });

type DocTransformInput = z.infer<typeof DocTransformSchema>;
type Block = z.infer<typeof BlockSchema>;

type TextFormat = "markdown" | "text" | "csv" | "json" | "log";

const TEXT_FORMATS: Record<string, TextFormat> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".csv": "csv",
  ".json": "json",
  ".log": "log",
};

function fontFor(name: string) {
  return { ascii: name, hAnsi: name, eastAsia: name };
}

/**
 * Markdown/纯文本 → 结构化块。
 *
 * @param content 简化输入。
 * @returns 正文块；连续列表项合并成一个块。
 */
function contentToBlocks(content: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of content.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2],
      });
      continue;
    }

    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      const last = blocks[blocks.length - 1];
      if (last?.type === "bullets") last.items.push(bullet[1]);
      else blocks.push({ type: "bullets", items: [bullet[1]] });
      continue;
    }

    const numbered = line.match(/^\d+[.)]\s+(.+)$/);
    if (numbered) {
      const last = blocks[blocks.length - 1];
      if (last?.type === "numbered") last.items.push(numbered[1]);
      else blocks.push({ type: "numbered", items: [numbered[1]] });
      continue;
    }

    if (line.startsWith("> ")) {
      blocks.push({ type: "quote", text: line.slice(2) });
      continue;
    }

    blocks.push({ type: "paragraph", text: line });
  }
  return blocks;
}

/**
 * 合并 title/byline 与正文块；content 模式把首个 H1 提升为文档标题。
 *
 * @param input 已校验的工具入参。
 * @returns 文档标题、署名与正文块。
 */
function resolveDocument(input: DocTransformInput): {
  title?: string;
  subtitle?: string;
  byline?: string;
  blocks: Block[];
} {
  if (input.blocks?.length) {
    return {
      title: input.title,
      subtitle: input.subtitle,
      byline: input.byline,
      blocks: input.blocks,
    };
  }

  const blocks = contentToBlocks(input.content ?? "");
  let title = input.title;
  if (!title && !input.byline) {
    const first = blocks[0];
    if (first?.type === "heading" && first.level === 1) {
      title = first.text;
      blocks.shift();
    }
  }
  return { title, subtitle: input.subtitle, byline: input.byline, blocks };
}

function titleParagraph(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    alignment: AlignmentType.CENTER,
    spacing: { before: 240, after: 120 },
    children: [
      new TextRun({ text, bold: true, font: fontFor(HEADING_FONT), size: TITLE_SIZE }),
    ],
  });
}

function subtitleParagraph(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 120 },
    children: [new TextRun({ text, font: fontFor(NOTE_FONT), size: 28 })],
  });
}

function bylineParagraph(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 240 },
    children: [new TextRun({ text, font: fontFor(NOTE_FONT), size: NOTE_SIZE })],
  });
}

function headingParagraph(level: 1 | 2 | 3, text: string): Paragraph {
  const heading = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][
    level - 1
  ];
  const size = [32, 28, 24][level - 1];
  return new Paragraph({
    heading,
    spacing: { before: 240, after: 120 },
    children: [
      new TextRun({ text, bold: true, font: fontFor(HEADING_FONT), size }),
    ],
  });
}

function bodyParagraph(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: LINE_15, lineRule: LineRuleType.AUTO, after: 160 },
    indent: { firstLine: FIRST_LINE_INDENT },
    children: [new TextRun({ text, font: fontFor(BODY_FONT), size: BODY_SIZE })],
  });
}

function bulletParagraph(text: string): Paragraph {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { line: LINE_15, lineRule: LineRuleType.AUTO, after: 80 },
    children: [new TextRun({ text, font: fontFor(BODY_FONT), size: BODY_SIZE })],
  });
}

function numberedParagraph(text: string): Paragraph {
  return new Paragraph({
    numbering: { reference: "doc-numbered", level: 0 },
    spacing: { line: LINE_15, lineRule: LineRuleType.AUTO, after: 80 },
    children: [new TextRun({ text, font: fontFor(BODY_FONT), size: BODY_SIZE })],
  });
}

function quoteParagraph(text: string): Paragraph {
  return new Paragraph({
    indent: { left: FIRST_LINE_INDENT },
    spacing: { line: LINE_15, lineRule: LineRuleType.AUTO, after: 160 },
    children: [new TextRun({ text, font: fontFor(NOTE_FONT), size: BODY_SIZE })],
  });
}

function noteParagraph(text: string): Paragraph {
  return new Paragraph({
    indent: { firstLine: FIRST_LINE_INDENT },
    spacing: { line: LINE_125, lineRule: LineRuleType.AUTO, after: 0 },
    children: [new TextRun({ text, font: fontFor(NOTE_FONT), size: NOTE_SIZE })],
  });
}

function pageBreakParagraph(): Paragraph {
  return new Paragraph({ children: [new PageBreak()] });
}

/**
 * 生成排版后的 Word 文档。
 *
 * @param input 已校验的工具入参。
 * @returns docx 文件的 Buffer。
 */
async function buildDocx(input: DocTransformInput): Promise<Buffer> {
  const doc = resolveDocument(input);
  const children: Paragraph[] = [];
  if (doc.title) children.push(titleParagraph(doc.title));
  if (doc.subtitle) children.push(subtitleParagraph(doc.subtitle));
  if (doc.byline) children.push(bylineParagraph(doc.byline));

  for (const block of doc.blocks) {
    switch (block.type) {
      case "heading":
        children.push(headingParagraph(block.level, block.text));
        break;
      case "paragraph":
        children.push(bodyParagraph(block.text));
        break;
      case "bullets":
        for (const item of block.items) children.push(bulletParagraph(item));
        break;
      case "numbered":
        for (const item of block.items) children.push(numberedParagraph(item));
        break;
      case "quote":
        children.push(quoteParagraph(block.text));
        break;
      case "note":
        children.push(noteParagraph(block.text));
        break;
      case "pageBreak":
        children.push(pageBreakParagraph());
        break;
    }
  }

  const document = new Document({
    styles: {
      default: {
        document: {
          run: { font: fontFor(BODY_FONT), size: BODY_SIZE },
          paragraph: { spacing: { line: LINE_15, lineRule: LineRuleType.AUTO, after: 160 } },
        },
      },
      paragraphStyles: [
        {
          id: "Normal",
          name: "Normal",
          quickFormat: true,
          run: { font: fontFor(BODY_FONT), size: BODY_SIZE },
        },
        {
          id: "Heading1",
          name: "Heading 1",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: { font: fontFor(HEADING_FONT), size: 32, bold: true },
          paragraph: { spacing: { before: 240, after: 120 }, outlineLevel: 0 },
        },
        {
          id: "Heading2",
          name: "Heading 2",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: { font: fontFor(HEADING_FONT), size: 28, bold: true },
          paragraph: { spacing: { before: 240, after: 120 }, outlineLevel: 1 },
        },
        {
          id: "Heading3",
          name: "Heading 3",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: { font: fontFor(HEADING_FONT), size: 24, bold: true },
          paragraph: { spacing: { before: 240, after: 120 }, outlineLevel: 2 },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: "doc-numbered",
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: "%1.",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 720, hanging: 360 } } },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: {
              top: 1417,
              right: 1587,
              bottom: 1417,
              left: 1587,
              header: 708,
              footer: 708,
            },
          },
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(document);
}

/**
 * 结构化内容 → Markdown/纯文本（文本格式输出用）。
 *
 * @param input 已校验的工具入参。
 * @param markdown 是否保留 Markdown 标记。
 * @returns 文本内容。
 */
function blocksToText(input: DocTransformInput, markdown: boolean): string {
  const doc = resolveDocument(input);
  const lines: string[] = [];
  if (doc.title) lines.push(markdown ? `# ${doc.title}` : doc.title);
  if (doc.subtitle) lines.push(doc.subtitle);
  if (doc.byline) lines.push(doc.byline);
  if (lines.length) lines.push("");

  for (const block of doc.blocks) {
    switch (block.type) {
      case "heading":
        lines.push(markdown ? `${"#".repeat(block.level)} ${block.text}` : block.text);
        break;
      case "paragraph":
      case "note":
        lines.push(block.text);
        break;
      case "bullets":
        for (const item of block.items) lines.push(`${markdown ? "-" : "•"} ${item}`);
        break;
      case "numbered":
        block.items.forEach((item, index) => {
          lines.push(`${index + 1}. ${item}`);
        });
        break;
      case "quote":
        lines.push(markdown ? `> ${block.text}` : block.text);
        break;
      case "pageBreak":
        if (markdown) lines.push("---");
        break;
    }
    lines.push("");
  }
  return `${lines.join("\n").trim()}\n`;
}

registerTool({
  name: "doc_transform",
  description:
    "把文档写成工作区文件。Word 推荐结构化输入：filename=.docx，title=文档标题（黑体22pt居中，Heading1），byline=署名（楷体10.5pt居中），blocks=[...]；正文默认宋体12pt、1.5倍行距、首行缩进2字符、两端对齐。blocks 支持 heading(level 1-3)、paragraph、bullets、numbered、quote、note（策划/来源/注脚，楷体10.5pt）、pageBreak。也兼容 content（Markdown 文本）；.md/.txt 等文本格式请用 content。",
  schema: DocTransformSchema,
  risk: "medium",
  run: async (rawArgs, ctx) => {
    const input = DocTransformSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, input.filename);
    const ext = extname(input.filename).toLowerCase();
    const textFormat = TEXT_FORMATS[ext];
    const isDocx = ext === ".docx";

    if (!isDocx && !textFormat) {
      throw new Error(`暂不支持生成 ${ext || "无扩展名"} 文件（支持 .md / .txt / .docx）`);
    }

    await mkdir(dirname(target), { recursive: true });

    if (isDocx) {
      const buf = await buildDocx(input);
      await writeFile(target, buf);
      return { ok: true, path: target, format: "docx", bytes: buf.length };
    }

    const text = input.content ?? blocksToText(input, textFormat === "markdown");
    await writeFile(target, text, "utf8");
    return {
      ok: true,
      path: target,
      format: textFormat ?? "text",
      bytes: Buffer.byteLength(text),
    };
  },
});
