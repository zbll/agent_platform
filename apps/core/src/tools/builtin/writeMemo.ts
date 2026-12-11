import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

/**
 * 把一段备忘录写进工作区。medium 风险：写文件，需用户审批。
 * 骨架里用它来演示「触工具 → 审批 → 执行/拒绝」的完整闭环。
 */
const WriteMemoSchema = z.object({
  filename: z.string().min(1),
  content: z.string(),
});

registerTool({
  name: "write_memo",
  description: "把一段内容写入工作区内的指定文件。文件名相对工作区根目录。",
  schema: WriteMemoSchema,
  risk: "medium",
  run: async (rawArgs, ctx) => {
    const { filename, content } = WriteMemoSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, filename);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    return { ok: true, path: target, bytes: Buffer.byteLength(content) };
  },
});