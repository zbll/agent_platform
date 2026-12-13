import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  LineRuleType,
  PageBreak,
  PageNumber,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from "docx";
import { imageSize } from "image-size";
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
const TableBlockSchema = z.object({
  type: z.literal("table"),
  caption: z.string().min(1).max(300).optional(),
  /** 表头；不传则所有行都按数据行处理。 */
  headers: z.array(z.string()).optional(),
  rows: z.array(z.array(z.string())).min(1),
});
const ImageBlockSchema = z.object({
  type: z.literal("image"),
  /** 工作区内的图片路径。 */
  path: z.string().min(1).max(500),
  /** 显示宽度（厘米），缺省 14cm；高度按原图比例。 */
  width: z.number().positive().max(30).optional(),
  caption: z.string().min(1).max(300).optional(),
});

const BlockSchema = z.discriminatedUnion("type", [
  HeadingBlockSchema,
  ParagraphBlockSchema,
  BulletsBlockSchema,
  NumberedBlockSchema,
  QuoteBlockSchema,
  NoteBlockSchema,
  PageBreakBlockSchema,
  TableBlockSchema,
  ImageBlockSchema,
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
    /** 页眉文字（Word / PDF）。 */
    header: z.string().min(1).max(300).optional(),
    /** 页脚文字（Word / PDF）。 */
    footer: z.string().min(1).max(300).optional(),
    /** 页脚追加“第 X 页 / 共 Y 页”。 */
    pageNumbers: z.boolean().optional(),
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
  header?: string;
  footer?: string;
  pageNumbers?: boolean;
  blocks: Block[];
} {
  const meta = {
    header: input.header,
    footer: input.footer,
    pageNumbers: input.pageNumbers,
  };
  if (input.blocks?.length) {
    return {
      title: input.title,
      subtitle: input.subtitle,
      byline: input.byline,
      ...meta,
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
  return { title, subtitle: input.subtitle, byline: input.byline, ...meta, blocks };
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

function captionParagraph(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 160 },
    children: [new TextRun({ text, font: fontFor(NOTE_FONT), size: NOTE_SIZE })],
  });
}

const IMAGE_TYPES: Record<string, "png" | "jpg" | "gif" | "bmp"> = {
  ".png": "png",
  ".jpg": "jpg",
  ".jpeg": "jpg",
  ".gif": "gif",
  ".bmp": "bmp",
};

/**
 * 工作区图片 → Word 图片段落 + 可选图注。
 *
 * @param workspace 会话工作区。
 * @param block 图片块。
 * @returns 图片段落与图注。
 * @throws 路径越界、格式不支持或无法读取尺寸时抛错。
 */
async function imageParagraphs(
  workspace: string | undefined,
  block: z.infer<typeof ImageBlockSchema>,
): Promise<Paragraph[]> {
  const ext = extname(block.path).toLowerCase();
  const type = IMAGE_TYPES[ext];
  if (!type) {
    throw new Error(`图片格式不支持: ${ext || "无扩展名"}（支持 png/jpg/jpeg/gif/bmp）`);
  }
  const target = resolveInWorkspace(workspace, block.path);
  const data = await readFile(target);
  const size = imageSize(data);
  if (!size.width || !size.height) throw new Error(`无法读取图片尺寸: ${block.path}`);

  const maxWidthCm = 16.5;
  const maxHeightCm = 20;
  let widthCm = Math.min(block.width ?? 14, maxWidthCm);
  let heightCm = widthCm * (size.height / size.width);
  if (heightCm > maxHeightCm) {
    widthCm *= maxHeightCm / heightCm;
    heightCm = maxHeightCm;
  }
  const toPx = (cm: number) => Math.round(cm * 37.795);

  const paragraphs: Paragraph[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 80 },
      children: [
        new ImageRun({
          data,
          type,
          transformation: { width: toPx(widthCm), height: toPx(heightCm) },
        }),
      ],
    }),
  ];
  if (block.caption) paragraphs.push(captionParagraph(block.caption));
  return paragraphs;
}

function tableCell(text: string, header: boolean): TableCell {
  return new TableCell({
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    shading: header ? { fill: "F2F2F2" } : undefined,
    children: [
      new Paragraph({
        spacing: { after: 0 },
        children: [
          new TextRun({
            text,
            font: fontFor(BODY_FONT),
            size: 21,
            bold: header,
          }),
        ],
      }),
    ],
  });
}

const TABLE_BORDERS = {
  top: { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" },
  left: { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" },
  right: { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" },
  insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" },
};

/**
 * 表格块 → 可选图注 + Word 表格。
 *
 * @param block 表格块。
 * @returns 表格与图注。
 */
function tableBlock(block: z.infer<typeof TableBlockSchema>): (Paragraph | Table)[] {
  const columnCount = Math.max(
    block.headers?.length ?? 0,
    ...block.rows.map((row) => row.length),
    1,
  );
  const normalize = (cells: string[]): string[] =>
    Array.from({ length: columnCount }, (_, index) => cells[index] ?? "");

  const rows: TableRow[] = [];
  if (block.headers) {
    rows.push(
      new TableRow({
        tableHeader: true,
        children: normalize(block.headers).map((cell) => tableCell(cell, true)),
      }),
    );
  }
  for (const row of block.rows) {
    rows.push(new TableRow({ children: normalize(row).map((cell) => tableCell(cell, false)) }));
  }

  const table = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: TABLE_BORDERS,
    rows,
  });
  return block.caption ? [captionParagraph(block.caption), table] : [table];
}

function headerParagraph(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ text, font: fontFor(BODY_FONT), size: 18, color: "666666" })],
  });
}

function footerParagraph(text?: string, pageNumbers?: boolean): Paragraph | undefined {
  if (!text && !pageNumbers) return undefined;
  const children: TextRun[] = [];
  const small = { font: fontFor(BODY_FONT), size: 18, color: "666666" };
  if (text) children.push(new TextRun({ text, ...small }));
  if (text && pageNumbers) children.push(new TextRun({ text: "　", ...small }));
  if (pageNumbers) {
    children.push(
      new TextRun({
        children: ["第 ", PageNumber.CURRENT, " 页 / 共 ", PageNumber.TOTAL_PAGES, " 页"],
        ...small,
      }),
    );
  }
  return new Paragraph({ alignment: AlignmentType.CENTER, children });
}

/**
 * 生成排版后的 Word 文档。
 *
 * @param input 已校验的工具入参。
 * @param workspace 会话工作区（读取图片）。
 * @returns docx 文件的 Buffer。
 */
async function buildDocx(
  input: DocTransformInput,
  workspace: string | undefined,
): Promise<Buffer> {
  const doc = resolveDocument(input);
  const children: (Paragraph | Table)[] = [];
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
      case "table":
        children.push(...tableBlock(block));
        break;
      case "image":
        children.push(...(await imageParagraphs(workspace, block)));
        break;
    }
  }

  const header = doc.header
    ? new Header({ children: [headerParagraph(doc.header)] })
    : undefined;
  const footerText = footerParagraph(doc.footer, doc.pageNumbers);
  const footer = footerText ? new Footer({ children: [footerText] }) : undefined;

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
        ...(header ? { headers: { default: header } } : {}),
        ...(footer ? { footers: { default: footer } } : {}),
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
      case "table": {
        const columnCount = Math.max(
          block.headers?.length ?? 0,
          ...block.rows.map((row) => row.length),
          1,
        );
        const rowText = (cells: string[]): string =>
          Array.from({ length: columnCount }, (_, index) => cells[index] ?? "").join(
            markdown ? " | " : "\t",
          );
        if (markdown) {
          lines.push(`| ${rowText(block.headers ?? [])} |`);
          lines.push(`| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`);
          for (const row of block.rows) lines.push(`| ${rowText(row)} |`);
        } else {
          if (block.headers) lines.push(rowText(block.headers));
          for (const row of block.rows) lines.push(rowText(row));
        }
        if (block.caption) lines.push(block.caption);
        break;
      }
      case "image":
        lines.push(markdown ? `![${block.caption ?? ""}](${block.path})` : `[图片] ${block.path}`);
        if (block.caption) lines.push(block.caption);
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
    "把文档写成工作区文件。Word 推荐结构化输入：filename=.docx，title=文档标题（黑体22pt居中，Heading1），byline=署名（楷体10.5pt居中），blocks=[...]；正文默认宋体12pt、1.5倍行距、首行缩进2字符、两端对齐。blocks 支持 heading(level 1-3)、paragraph、bullets、numbered、quote、note（策划/来源/注脚，楷体10.5pt）、pageBreak、table（headers/rows，可选 caption）、image（工作区内路径，可选 width 厘米与 caption）。可用 header/footer 添加页眉页脚，pageNumbers=true 在页脚显示“第 X 页 / 共 Y 页”。也兼容 content（Markdown 文本）；.md/.txt 等文本格式请用 content。",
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
      const buf = await buildDocx(input, ctx.workspace);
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
