import { readFile } from "node:fs/promises";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

/**
 * 内置工具 `file_read`：读取工作区内文本文件内容。
 *
 * medium 风险，走审批。用途：给模型提供工作区内已有文件的上下文（名单用 file_list 拿）。
 * 默认最多 100KB，超出按前缀截断并标记 `truncated`，避免把超大文件塞进上下文。
 */

const DEFAULT_MAX_BYTES = 100_000;

const FileReadSchema = z.object({
  path: z.string().min(1),
  maxBytes: z.number().int().min(1).max(1_000_000).default(DEFAULT_MAX_BYTES),
});

registerTool({
  name: "file_read",
  description: "读取工作区内文本文件的内容（纯文本，按 UTF-8 解码；默认最多 100KB，超出截断并标记 truncated）。",
  schema: FileReadSchema,
  risk: "medium",
  run: async (rawArgs, ctx) => {
    const { path, maxBytes } = FileReadSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, path);
    const buf = await readFile(target);
    const truncated = buf.length > maxBytes;
    const content = buf.subarray(0, maxBytes).toString("utf8");
    return { ok: true, path: target, bytes: buf.length, truncated, content };
  },
});