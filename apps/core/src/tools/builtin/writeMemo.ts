import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

/**
 * 内置工具 `write_memo`：把一段备忘录写进工作区文件。
 *
 * - **medium 风险**（写文件有副作用）→ 触发审批节点，此工具专门用来
 *   演示「触工具 → 审批 → 执行/拒绝」的完整闭环（也是 mock 模型默认触发的工具）；
 * - 路径经 `resolveInWorkspace` 白名单校验，`../` 逃逸会被拒绝；
 * - 父目录不存在时自动递归创建。
 */

/** 参数 schema：文件名（相对工作区根）+ 文件内容。 */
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