import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";
import { unifiedDiff } from "../diff";

// 内置工具 `file_edit`：把工作区文本文件中的 old_string 精准替换为 new_string。
//
// - medium 风险 → 审批；审批前 `preview` 钩子读原文件算出 unified diff 给用户看；
// - `replace_all=false` 时要求 old_string 在文件中**唯一出现**，否则报错（避免误改）；
// - 保留原文件的换行风格（CRLF/LF）：匹配前把 old/new 的 `\n` 统一为原文件风格；
// - 结果返回纯文本：首行「已修改 <path>」+ unified diff 原文，ToolCard 据此渲染 diff。

const FileEditSchema = z.object({
  path: z.string().min(1),
  old_string: z.string().min(1),
  new_string: z.string(),
  replace_all: z.boolean().default(false),
});

/** 把文本里的 `\n` 转为指定换行风格（统一输入的可能 `\r\n`）。 */
function withNewline(text: string, newline: string): string {
  const lf = text.replace(/\r\n/g, "\n");
  return newline === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
}

/** 校验并计算替换后的文本（preview 与 run 共用）。 */
async function planEdit(
  args: z.infer<typeof FileEditSchema>,
  workspace?: string,
): Promise<{ target: string; before: string; after: string; count: number }> {
  const target = resolveInWorkspace(workspace, args.path);
  const before = await readFile(target, "utf8");
  if (before.includes("\0")) throw new Error("不支持编辑二进制文件");
  const newline = before.includes("\r\n") ? "\r\n" : "\n";
  const oldStr = withNewline(args.old_string, newline);
  const newStr = withNewline(args.new_string, newline);
  const count = before.split(oldStr).length - 1;
  if (count === 0) throw new Error(`未找到要替换的内容: ${args.path}`);
  if (!args.replace_all && count > 1) {
    throw new Error(
      `old_string 在 ${args.path} 中出现 ${count} 次，需提供更多上下文使其唯一，或设置 replace_all=true`,
    );
  }
  const after = args.replace_all ? before.split(oldStr).join(newStr) : before.replace(oldStr, newStr);
  return { target, before, after, count };
}

registerTool({
  name: "file_edit",
  description:
    "编辑工作区内的文本文件：把 old_string 精准替换为 new_string。默认要求 old_string 唯一出现（否则报错）；replace_all=true 替换全部。返回修改后的 unified diff。",
  schema: FileEditSchema,
  risk: "medium",
  preview: async (rawArgs, ctx) => {
    try {
      const args = FileEditSchema.parse(rawArgs);
      const { before, after } = await planEdit(args, ctx.workspace);
      const { diff } = unifiedDiff(before, after, args.path);
      return diff ? { diff } : undefined;
    } catch {
      return undefined;
    }
  },
  run: async (rawArgs, ctx) => {
    const args = FileEditSchema.parse(rawArgs);
    const { target, before, after, count } = await planEdit(args, ctx.workspace);
    await writeFile(target, after, "utf8");
    const { diff, additions, deletions } = unifiedDiff(before, after, args.path);
    return `已修改 ${args.path}（${count} 处，+${additions} -${deletions}）\n${diff}`;
  },
});
